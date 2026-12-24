/**
 * What other programs and extensions rely on. contract.json holds what was promised: it may grow, but nothing in it may go or change.
 * After adding something: UPDATE_CONTRACT=1 node --test tests/contract.test.ts
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Browser, listen } from "./browser.ts";

const folder = mkdtempSync(join(tmpdir(), "denofy-contract-")), FILE = join(import.meta.dirname, "contract.json");
Object.assign(process.env, { FORUM_DB: ":memory:", FORUM_EXTENSIONS: folder });
mkdirSync(join(folder, "look"));
writeFileSync(join(folder, "look/extension.json"), '{ "denofy": 1, "name": "Look" }');
writeFileSync(join(folder, "look/index.ts"), "export default { setup(api) { globalThis.seenApi = Object.keys(api); } };");
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const F = await import("../src/forum.ts");
const E = await import("../src/extension.ts");
const { calls, API_VERSION } = await import("../src/routes/api.ts");
const { EVENTS } = await import("../src/webhooks.ts");
const { THEME_FORMAT } = await import("../src/themes.ts");
const { createKey, SCOPES } = await import("../src/keys.ts");

/** What extensions may import from src/extension.ts. The rest there belongs to the forum. */
const PUBLIC = ["API", "HttpError", "avatar", "editor", "field", "html", "icon", "problem", "raw", "render", "select", "tr", "userLink", "when"];
type Tree = { [k: string]: Tree | string };
const PW = "a-long-test-password", boss = new Browser();
let now: Tree;

/** Types instead of values: {"id": "number", …}. Lists are described by their first item. */
const shape = (x: unknown): Tree | string => x === null ? "nothing" : Array.isArray(x) ? (x.length ? { "[]": shape(x[0]) } : "empty list") : typeof x === "object" ? Object.fromEntries(Object.entries(x as object).map(([k, v]) => [k, shape(v)])) : typeof x;
const names = (list: Iterable<string>): Tree => Object.fromEntries([...list].sort().map((x) => [x, "there"]));
/** Names inside an interface of the source: types leave no trace while running. */
const inInterface = (name: string) => names([...readFileSync(join(import.meta.dirname, "../src/hooks.ts"), "utf8").split(`export interface ${name} {`)[1].split("\n}")[0].matchAll(/"([a-z]+\.[a-z]+|[a-z]+)":/g)].map((m) => m[1]));

before(async () => {
  await listen(server);
  await boss.post("/setup", { username: "Boss", email: "boss@mail.example", password: PW });
  await new Browser().post("/register", { username: "Anna", email: "anna@mail.example", password: PW });
  const forum = db.run("INSERT INTO nodes (type, title, questions) VALUES ('forum', 'Help', 'Which device?')").id;
  for (const g of [1, 2, 4]) db.run("INSERT INTO permissions (node_id, group_id, view, topic, reply, moderate) VALUES (?, ?, 1, 1, 1, 1)", forum, g);
  const label = db.run("INSERT INTO labels (name, color) VALUES ('Guide', 1)").id;
  const topic = F.createTopic(forum, 1, "A first topic", "Something about hammers", { labelIds: [label] }), t = db.get("SELECT * FROM topics WHERE id = ?", topic)!;
  const post = F.createReply(t, 2, "@Boss an answer", false), p = db.get("SELECT * FROM posts WHERE id = ?", post)!;
  F.react(p, 1, "like"); F.setSolution(db.get("SELECT * FROM topics WHERE id = ?", topic)!, p, 1);
  await boss.post("/messages/new", { to: "Anna", title: "Hello", body: "Hi Anna" });
  const token = createKey(1, "Test", Object.keys(SCOPES), 30);
  const answers: Tree = {}, id: Record<string, number> = { forums: forum, members: 1, topics: topic, posts: post, messages: 1 };
  for (const c of calls.filter((c) => c.method === "GET")) {
    const path = c.path.replace(":id", String(id[c.path.split("/")[1]])) + (c.path === "/search" ? "?q=hammers" : "");
    const r = await boss.send("GET", `/api/v1${path}`, undefined, { authorization: `Bearer ${token}` });
    assert.equal(r.status, 200, `${path}: ${r.text}`);
    answers[c.path || "/"] = shape(JSON.parse(r.text));
  }
  await E.setEnabled("look", true);
  now = {
    versions: { api: API_VERSION, extensions: String(E.API), themes: String(THEME_FORMAT) },
    calls: Object.fromEntries(calls.map((c) => [`${c.method} ${c.path || "/"}`, {
      scope: c.scope ?? "", query: Object.fromEntries(Object.entries(c.query ?? {}).map(([k, v]) => [k, v[0]])),
      body: Object.fromEntries(Object.entries(c.body ?? {}).map(([k, v]) => [k, v[0] + (v[2] ? ", required" : "")])),
    }])),
    answers, scopes: names(Object.keys(SCOPES)), webhooks: names(Object.keys(EVENTS)),
    extensions: { api: names((globalThis as any).seenApi), exports: names(PUBLIC.filter((x) => x in E)), events: inInterface("Events"), places: inInterface("Slots") },
  };
  if (process.env.UPDATE_CONTRACT) { writeFileSync(FILE, JSON.stringify(now, null, 1) + "\n"); }
});
after(() => server.close());

/** All lines like "answers./topics/:id.title: string". */
const flat = (t: Tree | string, at = ""): string[] => typeof t === "string" ? [`${at}: ${t}`] : Object.entries(t).flatMap(([k, v]) => flat(v, at ? `${at} › ${k}` : k));

test("Nothing that was promised is missing or different", () => {
  const have = new Set(flat(now));
  assert.deepEqual(flat(JSON.parse(readFileSync(FILE, "utf8"))).filter((x) => !have.has(x)), [], "Bring it back, or raise the version of this interface");
});
test("New things are written down as a promise, and calls don't ask for more than before", () => {
  const promised = new Set(flat(JSON.parse(readFileSync(FILE, "utf8"))));
  assert.deepEqual(flat(now).filter((x) => !promised.has(x)), [], "Run with UPDATE_CONTRACT=1 and look at the difference. New fields of existing calls must not be required");
});
test("The manual for extensions names everything they can use", () => {
  const text = readFileSync(join(import.meta.dirname, "../docs/EXTENSIONS.md"), "utf8"), e = now.extensions as Record<string, Tree>;
  for (const k of ["api", "exports", "events", "places"]) for (const name of Object.keys(e[k])) assert.ok(new RegExp(`\`${name.replace(".", "\\.")}[\`(]`).test(text), `${name} is missing in docs/EXTENSIONS.md`);
});
