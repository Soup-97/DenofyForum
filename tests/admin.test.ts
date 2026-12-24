import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Browser, listen } from "./browser.ts";

Object.assign(process.env, { FORUM_DB: ":memory:", FORUM_FILES: mkdtempSync(join(tmpdir(), "denofy-admin-")) });
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const F = await import("../src/forum.ts");
const { Access } = await import("../src/access.ts");
const { menu, pageAt, addAdminPage, areasAt } = await import("../src/admin-menu.ts");
const { inLanguage } = await import("../src/i18n.ts");
const { isLastAdmin } = await import("../src/privacy.ts");
const { publish, schedule } = await import("../src/drafts.ts");
const { signups } = await import("../src/auth.ts");
const { saveSettings, settings } = await import("../src/settings.ts");
const { createKey, SCOPES } = await import("../src/keys.ts");
const { explain } = await import("../src/explain.ts");

const PW = "a-long-test-password";
const boss = new Browser(), anna = new Browser(), ben = new Browser(), lim = new Browser(), guest = new Browser();
const uid = (n: string): number => db.value("SELECT id FROM users WHERE username = ?", n);
const user = (n: string) => db.get("SELECT * FROM users WHERE username = ?", n)!;
const access = (n: string) => new Access(user(n));
const group = (n: string): number => db.value("SELECT id FROM groups WHERE name = ?", n);
const setGroup = (n: string, g: number) => db.run("UPDATE users SET group_id = ? WHERE id = ?", g, uid(n));
const topic = (id: number) => db.get("SELECT * FROM topics WHERE id = ?", id)!;
let open = 0, team = 0, looks = 0, people = 0;

before(async () => {
  await listen(server);
  const first = await boss.post("/setup", { username: "Boss", email: "boss@mail.example", password: PW });
  assert.equal(first.location, "/admin/start");
  for (const [n, b] of [["Anna", anna], ["Ben", ben], ["Lim", lim], ["Second", new Browser()]] as const) { await b.post("/register", { username: n, email: `${n}@mail.example`, password: PW }); ["127.0.0.1", "::ffff:127.0.0.1", "::1"].forEach((k) => signups.clear(k)); }
  await boss.post("/admin/forums/new", { type: "forum", title: "Open", voting: "on", ...Object.fromEntries(["1-view", "2-view", "2-topic", "2-reply", "3-view", "3-topic", "3-reply", "3-moderate"].map((x) => [`r-${x}`, "on"])) });
  await boss.post("/admin/forums/new", { type: "forum", title: "Team room", ...Object.fromEntries(["3-view", "3-topic", "3-reply"].map((x) => [`r-${x}`, "on"])) });
  [open, team] = db.all("SELECT id FROM nodes ORDER BY id").map((n) => n.id);
  await boss.post("/admin/groups", { name: "Designers" }); looks = group("Designers");
  await boss.post("/admin/groups", { name: "Hosts" }); people = group("Hosts");
  assert.equal((await boss.post(`/admin/groups/${looks}/rights`, { areas: "1", area: "looks" })).status, 303);
  assert.equal((await boss.post(`/admin/groups/${people}/rights`, { areas: "1", area: "members" })).status, 303);
});
after(() => { server.close(); server.closeAllConnections(); });

/* ---------- Asking for the password ---------- */

test("The administration asks for the password, and what was sent isn't lost", async () => {
  const b = new Browser(); b.confirms = false;
  await b.post("/login", { name: "Boss", password: PW });
  const r = await b.get("/admin/groups?x=1");
  assert.deepEqual([r.status, r.location], [303, `/admin/confirm?next=${encodeURIComponent("/admin/groups?x=1")}`]);
  assert.match((await b.get(r.location)).text, /name="current"/);
  assert.equal((await b.post("/admin/confirm", { next: "/admin/groups", current: "wrong password" })).status, 422);
  assert.equal((await b.get("/admin")).status, 303, "still closed");
  // A form that came too late
  const late = await b.post("/admin/labels", { name: "Späte <b>Idee</b>", color: "2" });
  assert.equal(late.status, 403);
  assert.equal(db.get("SELECT 1 FROM labels WHERE name LIKE 'Sp%'"), undefined);
  const body = /name="body" value="([^"]*)"/.exec(late.text)![1].replaceAll("&amp;", "&"), to = /name="to" value="([^"]*)"/.exec(late.text)![1];
  const again = await b.post("/admin/confirm", { next: "/admin", to, body, current: PW });
  assert.match(again.text, /action="\/admin\/labels"/); assert.match(again.text, /value="Späte &lt;b&gt;Idee&lt;\/b&gt;"/);
  assert.equal((await b.post("/admin/labels", { name: "Späte Idee", color: "2" })).status, 303);
  assert.equal((await b.get("/admin/confirm?next=//evil.example")).location, "/admin");
  assert.equal((await b.send("POST", "/admin/confirm", { current: PW }, { origin: "https://evil.example" })).status, 403);
});
test("It stays open with activity and closes without", async () => {
  const b = new Browser(); b.confirms = false;
  await b.post("/login", { name: "Boss", password: PW }); await b.post("/admin/confirm", { current: PW });
  const row: number = db.value("SELECT MAX(rowid) FROM sessions"), at = (min: number) => db.run("UPDATE sessions SET admin_at = ? WHERE rowid = ?", Date.now() - min * 60_000, row);
  at(50); assert.equal((await b.get("/admin")).status, 200);
  assert.ok(db.value("SELECT admin_at FROM sessions WHERE rowid = ?", row) > Date.now() - 60_000, "renewed");
  at(61); assert.equal((await b.get("/admin")).status, 303);
  assert.equal((await b.send("POST", "/admin/style/logo", Buffer.from("x"), { accept: "application/json" })).status, 403);
  assert.equal((await b.get("/")).status, 200, "the forum itself doesn't ask");
});
test("Who has no password logs in again, and members don't even see the question", async () => {
  const b = new Browser(); b.confirms = false;
  await b.post("/login", { name: "Boss", password: PW });
  db.run("UPDATE users SET no_password = 1 WHERE id = 1");
  assert.equal((await b.get("/admin")).status, 200, "a fresh login is enough");
  const row: number = db.value("SELECT MAX(rowid) FROM sessions");
  db.run("UPDATE sessions SET admin_at = NULL, created_at = ? WHERE rowid = ?", Date.now() - 3600_000, row);
  assert.match((await b.get((await b.get("/admin/groups")).location)).text, /action="\/admin\/confirm\/again"/);
  assert.equal((await b.post("/admin/confirm", {})).status, 422);
  assert.match((await b.post("/admin/labels", { name: "Lost" })).text, /wasn't saved/);
  const out = await b.post("/admin/confirm/again", { next: "/admin/groups" });
  assert.equal(out.location, `/login?next=${encodeURIComponent("/admin/groups")}`);
  assert.equal(db.get("SELECT 1 FROM sessions WHERE rowid = ?", row), undefined);
  db.run("UPDATE users SET no_password = 0 WHERE id = 1");
  assert.equal((await anna.get("/admin/confirm")).status, 403);
  assert.equal((await anna.get("/admin")).status, 403);
  assert.match((await guest.get("/admin")).location, /^\/login/);
});

test("With two-factor login, the password alone doesn't open it", async () => {
  const { base32, codeAt, stepAt } = await import("../src/totp.ts"), key = base32(Buffer.from("a secret of twenty b")), b = new Browser(); b.confirms = false;
  await b.post("/login", { name: "Boss", password: PW });
  db.run("UPDATE users SET totp_at = 1, totp_step = 0, totp_secret = ? WHERE id = 1", key);
  assert.equal((await b.post("/admin/confirm", { current: PW })).status, 422);
  assert.equal((await b.post("/admin/confirm", { current: PW, code: "000000" })).status, 422);
  assert.equal((await b.get("/admin")).status, 303);
  assert.equal((await b.post("/admin/confirm", { current: PW, code: codeAt(key, stepAt(Date.now())) })).status, 303);
  assert.equal((await b.get("/admin")).status, 200);
  db.run("UPDATE users SET totp_at = NULL, totp_secret = NULL WHERE id = 1");
});

/* ---------- Menu and search ---------- */

test("Every page of the administration has its place in the menu", async () => {
  const page = await boss.get("/admin/themes");
  for (const g of menu()) for (const p of g.pages) { assert.ok(page.text.includes(`href="${p.href}"`), p.href); assert.equal((await boss.get(p.href)).status, 200, p.href); }
  assert.equal(pageAt("/admin/forums/7/fields")!.page.href, "/admin/forums");
  assert.equal(pageAt("/admin/permissions/copy")!.page.href, "/admin/permissions/copy");
  assert.equal(pageAt("/admin/formsomething"), undefined);
  assert.deepEqual(areasAt("/admin/unknown"), ["full"]);
  const undo = addAdminPage("/admin/shop", "My shop");
  assert.match((await boss.get("/admin")).text, /href="\/admin\/shop">My shop/); undo();
  assert.doesNotMatch((await boss.get("/admin")).text, /My shop/);
});
test("The search finds fields by label, hint and answer, and leads to them", async () => {
  const find = async (q: string, b = boss) => [...(await b.get(`/admin/search?q=${encodeURIComponent(q)}`)).text.matchAll(/<h2 class="h3"><a href="([^"]+)">([^<]*)/g)].map((m) => [m[1], m[2]]);
  assert.ok((await find("menu entries")).some(([h]) => h === "/admin/home#f-menuLinks"));
  assert.ok((await find("stopforumspam")).some(([h]) => h === "/admin/settings#f-spamDb"));
  assert.ok((await find("User-Agent")).some(([h]) => h === "/admin/settings#f-blockedAgents"), "in the hint");
  assert.ok((await find("permissions of")).some(([h]) => h === "/admin/groups/2/rights"));
  assert.ok((await find("two-factor")).some(([h]) => h === "/admin/members"), "a column of a table");
  assert.ok((await find("two hours nonsense")).length === 0);
  assert.ok((await find("MB per file")).some(([h]) => h.startsWith("/admin/groups/2/limits#")));
  for (const q of ["vote for topics", "MB per file", "upload", "permission"]) for (const [href] of await find(q)) {
    const [path, id] = href.replaceAll("&amp;", "&").split("#");
    if (id) assert.ok((await boss.get(path)).text.includes(` id="${id}"`), `${href} exists`);
  }
  await boss.post("/account/language", { language: "de" });
  db.run("UPDATE users SET language = 'de' WHERE id = 1");
  assert.ok((await find("registrierung")).some(([h]) => h === "/admin/settings#f-registration"), "in the language of the reader");
  db.run("UPDATE users SET language = '' WHERE id = 1");
  assert.match((await boss.get("/admin/search?q=%3Cscript%3Ealert(1)")).text, /&lt;script&gt;alert/);
  assert.equal((await anna.get("/admin/search?q=menu")).status, 403);
});

/* ---------- First steps ---------- */

test("The guide after the setup", async () => {
  assert.equal(settings().guide, "open");
  assert.match((await boss.get("/admin")).text, /Continue with the first steps/);
  assert.equal((await boss.post("/admin/start/name", { name: "", tagline: "x" })).status, 422);
  assert.equal((await boss.post("/admin/start/name", { name: "Holz", tagline: "All about wood" })).location, "/admin/start?step=mail");
  assert.deepEqual([settings().name, settings().tagline], ["Holz", "All about wood"]);
  assert.equal((await boss.get("/admin/start?step=mail")).status, 200);
  assert.equal((await boss.post("/admin/start/forums", { set: "help" })).status, 422);
  const before: number = db.value("SELECT COUNT(*) FROM nodes");
  const r = await boss.post("/admin/start/forums", { set: "help", on: "0-0", "title-0-0": "What's new <b>" });
  assert.equal(r.location, "/admin/start?step=people");
  assert.equal(db.value("SELECT COUNT(*) FROM nodes"), before + 2);
  const n = db.get("SELECT * FROM nodes ORDER BY id DESC LIMIT 1")!;
  assert.equal(n.title, "What's new <b>");
  assert.deepEqual([access("Anna").can("topic", n.id), access("Anna").can("reply", n.id), new Access(null).can("view", n.id), new Access(null).can("reply", n.id)], [false, true, true, false]);
  await boss.post("/admin/start/people", { registration: "1", invites: "staff", approval: "0" });
  assert.equal(settings().guide, "done");
  assert.doesNotMatch((await boss.get("/admin")).text, /Continue with the first steps/);
  assert.equal((await boss.get("/admin/start")).status, 200, "still there");
  db.run("DELETE FROM nodes WHERE id > ?", team);
});

/* ---------- Limited administrators ---------- */

test("Limited administrators only get into their areas", async () => {
  setGroup("Lim", looks);
  assert.equal((await lim.get("/admin")).location, "/admin/home");
  const page = (await lim.get("/admin/home")).text;
  assert.match(page, /href="\/admin\/style"/); assert.doesNotMatch(page, /href="\/admin\/(members|system|forums)"/);
  for (const p of ["/admin/members", "/admin/groups", "/admin/system", "/admin/extensions", "/admin/webhooks", "/admin/logins", "/admin/forums", "/admin/rules", "/admin/stats", "/admin/labels", "/admin/start", "/admin/permissions", `/admin/groups/${looks}/rights`]) assert.equal((await lim.get(p)).status, 403, p);
  for (const p of ["/admin", "/admin/test-mail", "/admin/start/forums", "/admin/members/2/group", "/admin/members/1/link", "/admin/system/backup", "/admin/system/maintenance", "/admin/extensions/x", "/admin/groups", `/admin/groups/${looks}/rights`, "/admin/permissions/copy", "/admin/ranks", "/admin/logins/services", "/admin/webhooks", "/admin/forums/new", "/admin/warnings/type"]) assert.equal((await lim.post(p, { group: "4", area: "members", areas: "1" })).status, 403, p);
  assert.equal((await lim.post("/admin/home", { tagline: "By Lim" })).status, 303);
  assert.doesNotMatch((await lim.get("/admin/search?q=registration")).text, /f-registration/);
  const key = createKey(uid("Lim"), "x", Object.keys(SCOPES), 30);
  assert.equal(new Access(user("Lim"), new Set(Object.keys(SCOPES))).areas.size, 0); assert.ok(key);
  // Protected like the team, although not part of it
  setGroup("Ben", 3);
  assert.equal((await ben.post(`/member/${uid("Lim")}/ban`, { reason: "x" })).status, 403);
  setGroup("Ben", 2);
});
test("Every route of the administration refuses members and other areas", async () => {
  setGroup("Lim", looks);
  const { readFileSync, readdirSync } = await import("node:fs");
  let n = 0;
  for (const f of readdirSync("src/routes")) for (const m of readFileSync(`src/routes/${f}`, "utf8").matchAll(/\b(get|post)\("(\/admin[^"]*)"/g)) {
    const path = m[2].replace(":id", "1").replace(/:\w+/g, "x"), who = areasAt(path);
    n++;
    assert.equal((await anna.send(m[1].toUpperCase(), path, m[1] === "post" ? {} : undefined)).status, 403, `${m[1]} ${path} for members`);
    assert.ok([303, 401].includes((await guest.send(m[1].toUpperCase(), path, m[1] === "post" ? {} : undefined)).status), `${path} for guests`);
    if (!who.includes("looks")) assert.equal((await lim.send(m[1].toUpperCase(), path, m[1] === "post" ? {} : undefined)).status, path === "/admin" && m[1] === "get" ? 303 : 403, `${m[1]} ${path} for other areas`);
  }
  assert.ok(n > 80, String(n));
});
test("Nobody raises rights beyond their own, and full administrators are out of reach", async () => {
  setGroup("Lim", people); setGroup("Second", 4);
  const b = uid("Ben"), refused = async (path: string, body: Record<string, string>, what: string) => assert.equal((await lim.post(path, body)).status, 403, what);
  await refused(`/admin/members/${b}/group`, { group: "4" }, "make an administrator");
  await refused(`/admin/members/${b}/group`, { group: "3" }, "make a moderator");
  await refused(`/admin/members/${b}/group`, { group: String(looks) }, "give another area");
  await refused(`/admin/members/${uid("Lim")}/group`, { group: "2" }, "own group");
  for (const n of ["Boss", "Second"]) { await refused(`/admin/members/${uid(n)}/group`, { group: "2" }, n); await refused(`/admin/members/${uid(n)}/link`, {}, n); await refused(`/admin/members/${uid(n)}/2fa`, {}, n); }
  for (const n of ["Boss", "Second"]) await refused(`/admin/members/${uid(n)}/name`, { username: "Taken-over" }, n);
  assert.equal((await lim.get(`/admin/members/${uid("Boss")}/name`)).status, 403);
  await refused("/admin/groups", { name: "Sneaky", staff: "on" }, "a team group");
  await refused(`/admin/groups/${people}/rights`, { areas: "1", area: "forums" }, "more areas for the own group");
  await refused(`/admin/groups/${people}/limits`, { file: "400", quota: "900000" }, "more space");
  await refused("/admin/groups/3/limits", { file: "1", quota: "1" }, "moderators");
  // A group that sees more than Lim does
  await boss.post("/admin/groups", { name: "Insiders" }); const inside = group("Insiders");
  db.run("UPDATE permissions SET view = 1 WHERE group_id = ? AND node_id = ?", inside, team);
  await refused(`/admin/groups/${inside}/members`, { name: "Lim", action: "add" }, "a hidden forum");
  await refused(`/admin/groups/${inside}`, { name: "Insiders", joining: "open" }, "opening it for everyone");
  await refused(`/admin/members/${b}/group`, { group: String(inside) }, "as a main group");
  await boss.post(`/admin/groups/${inside}/members`, { name: "Ben", action: "add" });
  await refused(`/admin/members/${b}/link`, {}, "taking over an account that sees more");
  await boss.post(`/admin/groups/${inside}/members`, { name: "Ben", action: "remove" });
  // Finer rights
  db.run("INSERT INTO fine_rights (group_id, name, value) VALUES (?, 'poll', 0)", people);
  await refused("/admin/groups/2/rights", { poll: "1" }, "polls for members");
  assert.equal((await lim.post("/admin/groups/2/rights", { poll: "0" })).status, 303, "less is fine");
  assert.equal((await boss.post("/admin/groups/2/rights", { poll: "" })).status, 303);
  db.run("DELETE FROM fine_rights");
  // What they are there for
  assert.equal((await lim.post(`/admin/members/${b}/link`)).status, 200);
  assert.equal((await lim.post(`/admin/members/${b}/group`, { group: String(people) })).status, 303, "the same rights");
  assert.equal((await boss.post(`/admin/members/${b}/group`, { group: "2" })).status, 303);
  const list = (await lim.get("/admin/members")).text;
  assert.doesNotMatch(list, new RegExp(`action="/admin/members/${uid("Second")}/`));
  assert.doesNotMatch((await lim.get(`/admin/members/${uid("Second")}`)).text, new RegExp(`action="/admin/members/${uid("Second")}/`), "to look at, not to change");
  assert.doesNotMatch((await lim.get(`/admin/members/${b}`)).text, /<option value="4"/); assert.match((await lim.get(`/admin/members/${b}`)).text, new RegExp(`action="/admin/members/${b}/group"`));
  setGroup("Second", 2);
});
test("Administrators of forums can't open what they can't see", async () => {
  await boss.post(`/admin/groups/${people}/rights`, { areas: "1", area: "forums" });
  db.run("UPDATE permissions SET view = 0 WHERE group_id = ? AND node_id = ?", people, team);
  setGroup("Lim", people);
  assert.doesNotMatch((await lim.get("/admin/forums")).text, /Team room/);
  assert.doesNotMatch((await lim.get("/admin/permissions/copy")).text, /Team room/);
  for (const p of ["", "/rights", "/fields", "/delete"]) assert.equal((await lim.send(p === "/delete" ? "POST" : "GET", `/admin/forums/${team}${p}`, p === "/delete" ? {} : undefined)).status, 404, p);
  assert.equal((await lim.post(`/admin/forums/${team}`, { title: "Mine", [`r-${people}-view`]: "on" })).status, 404);
  const keep = Object.fromEntries(["1-view", "2-view", "2-topic", "2-reply", "3-view", "3-topic", "3-reply", "3-moderate"].map((x) => [`r-${x}`, "on"]));
  await lim.post(`/admin/forums/${open}`, { title: "Open", voting: "on", ...keep, [`r-${people}-view`]: "on", [`r-${people}-reply`]: "on", [`r-${people}-topic`]: "on", [`r-${people}-moderate`]: "on", "r-2-moderate": "on" });
  const mod = (g: number) => db.value("SELECT moderate FROM permissions WHERE node_id = ? AND group_id = ?", open, g);
  assert.deepEqual([mod(people), mod(2), mod(3)], [0, 0, 1], "can't be switched on, but what was there stays");
  assert.equal((await lim.post("/admin/permissions/copy", { from: String(open), to: String(team) })).status, 422);
  assert.match((await lim.get(`/admin/permissions?name=Ben&forum=${team}&right=view`)).text, /Choose a forum/);
  await lim.post("/admin/forums/new", { type: "forum", title: "By Lim", "r-2-view": "on", "r-2-moderate": "on" });
  const n = db.get("SELECT * FROM nodes WHERE title = 'By Lim'")!;
  assert.deepEqual(Object.values(db.get("SELECT view, moderate FROM permissions WHERE node_id = ? AND group_id = 2", n.id)!), [1, 0]);
  db.run("DELETE FROM nodes WHERE id = ?", n.id);
  await boss.post(`/admin/groups/${people}/rights`, { areas: "1", area: "members" });
});
test("One full administrator always remains", async () => {
  assert.equal(isLastAdmin(user("Boss")), true);
  setGroup("Second", 4);
  assert.equal(isLastAdmin(user("Boss")), false);
  db.run("UPDATE users SET banned_at = 1 WHERE username = 'Second'");
  assert.equal(isLastAdmin(user("Boss")), true, "a banned one can't help");
  db.run("UPDATE users SET banned_at = NULL WHERE username = 'Second'"); setGroup("Second", looks);
  assert.equal(isLastAdmin(user("Boss")), true, "limited ones don't count");
  assert.equal((await boss.post("/admin/members/1/group", { group: "2" })).status, 403);
  assert.equal((await boss.post("/admin/groups/4/rights", { areas: "1" })).status, 404);
  setGroup("Second", 2);
  await boss.post("/admin/groups", { name: "Club" });
  db.run("UPDATE groups SET joining = 'open' WHERE name = 'Club'");
  assert.equal((await boss.post(`/admin/groups/${group("Club")}/rights`, { areas: "1", area: "members" })).status, 422, "nobody becomes an administrator by joining");
  db.run("UPDATE groups SET areas = 'members' WHERE name = 'Club'");
  assert.equal((await anna.post(`/groups/${group("Club")}/join`)).status, 404);
  db.run("INSERT INTO user_groups VALUES (?, ?, 0, 1)", uid("Anna"), group("Club"));
  assert.equal(access("Anna").areas.size, 0, "not even if it says so in the database");
  await boss.post(`/admin/groups/${group("Club")}/delete`);
});
test("Two-factor login counts for limited administrators, too", async () => {
  setGroup("Lim", looks); saveSettings({ staff2fa: "1" });
  assert.equal((await lim.get("/admin/home")).location, "/account/security");
  saveSettings({ staff2fa: "0" });
  assert.equal((await lim.get("/admin/home")).status, 200);
  setGroup("Lim", 2);
});

/* ---------- Finer rights ---------- */

const only = (rights: Record<string, number>, node: number | null = null, g = 2) => { db.run("DELETE FROM fine_rights"); for (const [k, v] of Object.entries(rights)) db.run("INSERT INTO fine_rights VALUES (?, ?, ?, ?)", g, node, k, v); };
test("Finer rights hold in the pages, the API and wherever else something is written", async () => {
  const t = F.createTopic(open, uid("Ben"), "Shelves", "How do you build them?", { poll: { question: "Which?", options: ["Oak", "Pine"], multi: false, days: 0 } }), first = topic(t).first_post_id;
  const mine = F.createReply(topic(t), uid("Anna"), "Mine", false), option = String(db.value("SELECT MIN(id) FROM poll_options WHERE topic_id = ?", t));
  const token = createKey(uid("Anna"), "Test", Object.keys(SCOPES), 30), json = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const call = (method: string, path: string, body: object = {}) => guest.send(method, `/api/v1${path}`, Buffer.from(JSON.stringify(body)), json);
  const up = (name: string) => anna.send("POST", `/files?name=${name}`, Buffer.from("a,b"), { accept: "application/json", "content-type": "application/octet-stream" });
  const file = JSON.parse((await up("list.csv")).text).markdown as string;
  only({ edit: 0, delete: 0, attach: 0, poll: 0, vote: 0, react: 0, message: 0 });
  assert.equal((await anna.get(`/post/${mine}/edit`)).status, 403);
  assert.equal((await anna.post(`/post/${mine}/edit`, { body: "New" })).status, 403);
  assert.equal((await call("PATCH", `/posts/${mine}`, { text: "New" })).status, 403);
  assert.equal((await anna.post(`/post/${mine}/delete`)).status, 403);
  assert.equal((await call("DELETE", `/posts/${mine}`)).status, 403);
  assert.equal((await up("b.csv")).status, 422);
  assert.equal((await anna.post(`/topic/${t}/reply`, { body: `Look ${file}` })).status, 422);
  assert.equal((await call("POST", `/topics/${t}/posts`, { text: `Look ${file}` })).status, 422);
  assert.equal((await call("POST", "/topics", { forum: open, title: "With a file", text: `Look ${file}` })).status, 422);
  assert.equal((await anna.post("/new-topic", { forum: String(open), title: "With a poll", body: "Hello there", question: "Yes?", options: "a\nb" })).status, 422);
  assert.equal((await anna.post(`/topic/${t}/vote`, { option })).status, 403);
  assert.equal((await anna.post(`/topic/${t}/support`, { on: "1" })).status, 403);
  assert.equal((await anna.post(`/post/${first}/react`, { type: "thanks" })).status, 403);
  assert.equal((await call("PUT", `/posts/${first}/reaction`, { type: "thanks" })).status, 403);
  assert.equal((await anna.get("/messages/new")).status, 403);
  assert.equal((await anna.post("/messages/new", { to: "Ben", title: "Hello", body: "Hi Ben" })).status, 403);
  const page = (await anna.get(`/topic/${t}`)).text;
  assert.doesNotMatch(page, new RegExp(`/post/${mine}/(edit|delete)"|/topic/${t}/(vote|support)"|/post/${first}/react"|data-upload`));
  assert.doesNotMatch((await anna.get(`/new-topic?forum=${open}`)).text, /Add a poll/);
  assert.doesNotMatch((await anna.get(`/member/${uid("Ben")}`)).text, /messages\/new/);
  // Answering and the rest still work
  const chat = F.startConversation(uid("Ben"), [uid("Anna")], "Hello", "Hi Anna");
  assert.equal((await anna.post(`/messages/${chat}`, { body: "Hi Ben" })).status, 303);
  assert.equal((await anna.post(`/messages/${chat}`, { body: file })).status, 422);
  assert.equal((await anna.post(`/topic/${t}/reply`, { body: "Without a file" })).status, 303);
  // A reaction from before can be taken back, but not changed
  F.react(db.get("SELECT * FROM posts WHERE id = ?", first)!, uid("Anna"), "thanks");
  assert.equal((await anna.post(`/post/${first}/react`, { type: "helpful" })).status, 403);
  assert.equal((await anna.post(`/post/${first}/react`, { type: "thanks" })).status, 303);
  assert.equal(db.value("SELECT COUNT(*) FROM reactions WHERE user_id = ?", uid("Anna")), 0);
  // Without any setting it is as it always was
  only({});
  assert.equal((await anna.post(`/topic/${t}/vote`, { option })).status, 303);
  assert.equal((await call("PUT", `/posts/${first}/reaction`, { type: "thanks" })).status, 200);
  assert.equal((await call("PATCH", `/posts/${mine}`, { text: `Now with ${file}` })).status, 200);
  only({ attach: 0 });
  assert.equal((await call("PATCH", `/posts/${mine}`, { text: `Still with ${file}` })).status, 200, "a file that is there already stays");
  only({ edit: 1, delete: 0 });
  assert.equal((await call("DELETE", `/posts/${mine}`)).status, 403);
  only({});
});
test("A forum, further groups and the time for changes", async () => {
  const t = topic(F.createTopic(open, uid("Ben"), "Second one", "Something")), p = F.createReply(t, uid("Anna"), "Mine", false), edit = async () => (await anna.get(`/post/${p}/edit`)).status;
  only({ react: 0 }, open);
  assert.deepEqual([access("Anna").fine("react", open), access("Anna").fine("react", team), access("Anna").fine("react")], [false, true, true]);
  // Further groups only add what they say
  await boss.post("/admin/groups", { name: "Friends" }); const g = group("Friends"); db.run("DELETE FROM fine_rights WHERE group_id = ?", g);
  db.run("INSERT INTO user_groups VALUES (?, ?, 0, 1)", uid("Anna"), g);
  assert.equal(access("Anna").fine("react", open), false, "nothing set in the further group");
  db.run("INSERT INTO fine_rights VALUES (?, NULL, 'react', 1)", g);
  assert.equal(access("Anna").fine("react", open), true);
  only({ minutes: 60 });
  db.run("UPDATE posts SET created_at = ? WHERE id = ?", Date.now() - 30 * 60_000, p); assert.equal(await edit(), 200);
  db.run("UPDATE posts SET created_at = ? WHERE id = ?", Date.now() - 90 * 60_000, p); assert.equal(await edit(), 403);
  db.run("INSERT INTO fine_rights VALUES (?, ?, 'minutes', 0)", 2, open); assert.equal(await edit(), 200, "always in this forum");
  only({}); saveSettings({ editMinutes: "15" }); assert.equal(await edit(), 403, "the setting for everybody");
  db.run("INSERT INTO fine_rights VALUES (?, NULL, 'minutes', 0)", g); assert.equal(await edit(), 200, "the best of all groups");
  saveSettings({ editMinutes: "0" }); only({});
  await boss.post(`/admin/groups/${g}/members`, { name: "Anna", action: "remove" });
});
test("Scheduled topics follow the rights at the time they appear", () => {
  only({}); setGroup("Ben", 3);
  schedule(uid("Ben"), open, "Later", "Text", { labelIds: [], poll: { question: "Q", options: ["a", "b"], multi: false, days: 0 } }, 1);
  only({ poll: 0 }, null, 3);
  assert.equal(publish(db.get("SELECT * FROM scheduled WHERE title = 'Later'")!), 0);
  assert.match(db.value("SELECT error FROM scheduled WHERE title = 'Later'"), /no longer allowed/);
  only({}); assert.ok(publish(db.get("SELECT * FROM scheduled WHERE title = 'Later'")!)); setGroup("Ben", 2);
});
test("Finer rights are set on the pages", async () => {
  await boss.post("/admin/groups/2/rights", { react: "0", minutes: "15" });
  await boss.post(`/admin/forums/${open}/rights`, { "2-react": "1", "3-poll": "0" });
  assert.deepEqual(db.all("SELECT group_id, node_id, name, value FROM fine_rights ORDER BY name, node_id").map((r) => Object.values(r).join()), ["2,,minutes,15", `3,${open},poll,0`, "2,,react,0", `2,${open},react,1`]);
  assert.match((await boss.get(`/admin/forums/${open}/rights`)).text, /1 setting of its own/);
  await boss.post("/admin/groups/2/rights", { react: "", minutes: "" }); await boss.post(`/admin/forums/${open}/rights`, { "2-react": "", "3-poll": "" });
  assert.equal(db.value("SELECT COUNT(*) FROM fine_rights"), 0);
  assert.equal((await boss.post("/admin/groups/1/rights", { react: "1" })).status, 404);
  assert.ok(db.value("SELECT COUNT(*) FROM mod_log WHERE action LIKE 'Permissions%'") >= 4);
  // New groups start like the one they are made from
  only({ poll: 0 }); await boss.post("/admin/groups", { name: "Fresh" });
  assert.equal(db.value("SELECT value FROM fine_rights WHERE group_id = ? AND name = 'poll'", group("Fresh")), 0); only({});
});

/* ---------- Copying and explaining ---------- */

test("Copying permissions shows first what changes", async () => {
  only({ poll: 0 }, open);
  const see = await boss.get(`/admin/permissions/copy?from=${open}&to=${team}`), rights = () => JSON.stringify([db.all("SELECT * FROM permissions WHERE node_id = ? ORDER BY group_id", team).map((r) => ({ ...r, node_id: 0 })), db.all("SELECT * FROM fine_rights WHERE node_id = ?", team).map((r) => r.name)]);
  const before = rights();
  assert.match(see.text, /What will change/); assert.match(see.text, /<td>Guests<\/td><td>Read<\/td><td>No<\/td><td><b>Yes/); assert.match(see.text, /<td>Create polls<\/td>/);
  assert.equal(rights(), before, "nothing happened yet");
  assert.equal((await boss.post("/admin/permissions/copy", { from: String(open), to: String(open) })).status, 422);
  assert.equal((await boss.post("/admin/permissions/copy", { from: String(open), to: String(team) })).status, 303);
  assert.deepEqual(db.all("SELECT group_id, view, topic, reply, moderate FROM permissions WHERE node_id = ? ORDER BY group_id", team), db.all("SELECT group_id, view, topic, reply, moderate FROM permissions WHERE node_id = ? ORDER BY group_id", open));
  assert.match((await boss.get(`/admin/permissions/copy?from=${open}&to=${team}`)).text, /the same already/);
  only({}); db.run("UPDATE permissions SET view = 0, topic = 0, reply = 0 WHERE node_id = ? AND group_id <> 3", team);
});
test("The explanation always agrees with what really happens", async () => {
  const text = (n: string | null, node: number, r: any) => { const e = inLanguage("en", () => explain(n ? user(n) : null, node, r)); return { yes: e.yes, why: e.why.map((w) => w.text.s.replace(/<[^>]+>/g, "")).join(" ") }; };
  for (const setup of [() => only({}), () => only({ edit: 0, react: 0, vote: 0 }), () => { only({ poll: 0 }, open); saveSettings({ rulesSince: String(Date.now()) }); }, () => { saveSettings({ rulesSince: "0" }); setGroup("Ben", 3); }]) {
    setup();
    for (const n of ["Boss", "Anna", "Ben"]) for (const node of [open, team]) for (const r of ["view", "topic", "reply", "moderate"] as const) assert.equal(text(n, node, r).yes, access(n).can(r, node), `${n} ${node} ${r}`);
  }
  setGroup("Ben", 2); only({ react: 0 }, open);
  assert.match(text("Anna", open, "react").why, /Main group “Members”: not allowed in this forum/);
  assert.match(text("Anna", team, "view").why, /not allowed/);
  assert.match(text(null, open, "reply").why, /only read/);
  db.run("UPDATE users SET banned_at = 1 WHERE username = 'Ben'");
  assert.deepEqual([text("Ben", open, "reply").yes, text("Ben", open, "view").yes, text("Ben", team, "view").yes], [false, true, false]);
  assert.match(text("Ben", open, "reply").why, /banned/); db.run("UPDATE users SET banned_at = NULL WHERE username = 'Ben'");
  saveSettings({ approval: "10" }); assert.match(text("Anna", open, "reply").why, /wait for a moderator/); saveSettings({ approval: "0" });
  only({ minutes: 60 }); assert.match(text("Anna", open, "edit").why, /Only for 1 hour/); only({});
  const page = await boss.get(`/admin/permissions?name=anna&forum=${open}&right=topic`);
  assert.match(page.text, /<h2[^>]*>Yes<\/h2>/); assert.match((await boss.get(`/admin/permissions?name=Nobody&forum=${open}&right=topic`)).text, /No member named Nobody/);
});

test("Without the right to start messages, neither profile nor card offers it", async () => {
  const offers = async (path: string) => /\/messages\/new\?to=/.test((await ben.get(path)).text), at = uid("Boss"), g = user("Ben").group_id;
  assert.deepEqual([await offers(`/member/${at}`), await offers(`/member/${at}/card`)], [true, true]);
  db.run("INSERT INTO fine_rights (group_id, node_id, name, value) VALUES (?, NULL, 'message', 0)", g);
  assert.deepEqual([await offers(`/member/${at}`), await offers(`/member/${at}/card`)], [false, false]);
  db.run("DELETE FROM fine_rights WHERE group_id = ? AND name = 'message' AND node_id IS NULL", g);
});

test("Managing: the list of members filters, a member has a page, forums move in their rows", async () => {
  const list = async (query: string) => [...(await boss.get(`/admin/members?${query}`)).text.matchAll(/href="\/admin\/members\/\d+"><b>([^<]+)</g)].map((m) => m[1]);
  assert.ok((await list("")).includes("Anna")); assert.deepEqual(await list("name=ann"), ["Anna"]);
  assert.ok((await list("state=team")).includes("Boss")); assert.ok(!(await list("state=team")).includes("Anna")); assert.deepEqual(await list("state=banned"), []);
  assert.ok((await list("sort=name&state=nonsense&group=x")).length > 1, "unknown choices are ignored");
  assert.equal((await anna.get(`/admin/members/${uid("Anna")}`)).status, 403); assert.equal((await anna.post("/admin/members/new", { username: "Sneak", email: "sneak@mail.example", password: PW })).status, 403);
  assert.equal((await boss.post("/admin/members/new", { username: "x", email: "new@mail.example", password: PW })).status, 422);
  const made = await boss.post("/admin/members/new", { username: "Newcomer", email: "new@mail.example", password: PW });
  assert.equal(made.location, `/admin/members/${uid("Newcomer")}`); assert.equal(user("Newcomer").group_id, 2);
  const sheet = (await boss.get(made.location)).text;
  assert.match(sheet, /new@mail\.example/); assert.match(sheet, new RegExp(`action="/admin/members/${uid("Newcomer")}/group"`)); assert.match(sheet, new RegExp(`action="/member/${uid("Newcomer")}/ban"`));
  assert.doesNotMatch((await boss.get(`/admin/members/${uid("Boss")}`)).text, /\/group"|\/ban"/, "not for oneself");
  assert.equal((await boss.post(`/admin/members/${uid("Newcomer")}/group`, { group: "2", back: "1" })).location, `/admin/members/${uid("Newcomer")}`);
  assert.equal((await boss.get("/admin/members/99999")).status, 404);
  const a: number = db.run("INSERT INTO nodes (type, title, position) VALUES ('category', 'Move A', 900)").id, b: number = db.run("INSERT INTO nodes (type, title, position) VALUES ('category', 'Move B', 900)").id;
  const order = () => db.all("SELECT id FROM nodes WHERE parent_id IS NULL ORDER BY position, id").map((n) => n.id as number).filter((id) => id === a || id === b);
  assert.deepEqual(order(), [a, b]); assert.equal((await anna.post(`/admin/forums/${b}/move`, { to: "up" })).status, 403);
  await boss.post(`/admin/forums/${b}/move`, { to: "up" }); assert.deepEqual(order(), [b, a]);
  await boss.post(`/admin/forums/${b}/move`, { to: "up" }); await boss.post(`/admin/forums/${b}/move`, { to: "down" }); await boss.post(`/admin/forums/${a}/move`, { to: "down" }); assert.deepEqual(order(), [b, a], "the end stays the end");
  db.run("DELETE FROM nodes WHERE id IN (?, ?)", a, b);
});

test("Managing: several members at once, address and deleting, groups, logs, a place for a forum", async () => {
  for (const n of ["Bulk1", "Bulk2"]) await new Browser().post("/register", { username: n, email: `${n}@mail.example`, password: PW });
  const one = uid("Bulk1"), two = uid("Bulk2"), bulk = (who: InstanceType<typeof Browser>, what: string, members: number[], reason = "") => who.post("/admin/members/bulk", Buffer.from(`do=${what}&reason=${encodeURIComponent(reason)}${members.map((m) => `&member=${m}`).join("")}`) as any, { "content-type": "application/x-www-form-urlencoded" });
  assert.equal((await bulk(anna, "ban", [one], "Spam")).status, 403);
  assert.equal((await bulk(boss, "ban", [one, two])).status, 422, "a ban needs a reason"); assert.equal(user("Bulk1").banned_at, null);
  assert.equal((await bulk(boss, "ban", [one, two, uid("Boss"), 99999], "Spam")).status, 303); assert.ok(user("Bulk1").banned_at && user("Bulk2").banned_at); assert.equal(user("Boss").banned_at, null, "never oneself");
  await bulk(boss, "unban", [one, two]); assert.equal(user("Bulk1").banned_at, null);
  await bulk(boss, "group-3", [one, two]); assert.deepEqual([user("Bulk1").group_id, user("Bulk2").group_id], [3, 3]);
  assert.equal((await bulk(boss, "ban", [one], "No")).status, 303); assert.equal(user("Bulk1").banned_at, null, "the team isn't banned in passing");
  await bulk(boss, "group-2", [one, two]); assert.equal((await bulk(boss, "group-1", [one])).status, 404, "nobody becomes a guest"); assert.equal((await bulk(boss, "nonsense", [one])).status, 404);
  assert.equal((await boss.post(`/admin/members/${one}/email`, { email: "Bulk2@mail.example" })).status, 422, "taken");
  assert.equal((await anna.post(`/admin/members/${one}/email`, { email: "mine@mail.example" })).status, 403);
  assert.equal((await boss.post(`/admin/members/${one}/email`, { email: "Moved@mail.example", sure: "on" })).status, 303); assert.equal(user("Bulk1").email, "moved@mail.example");
  assert.equal((await anna.post(`/admin/members/${two}/delete`)).status, 403); assert.equal((await boss.post(`/admin/members/${uid("Boss")}/delete`)).status, 403, "not oneself");
  assert.equal((await boss.post(`/admin/members/${two}/delete`)).status, 303); assert.ok(db.get("SELECT deleted_at FROM users WHERE id = ?", two)!.deleted_at); assert.equal((await boss.get(`/admin/members/${two}`)).status, 404);
  assert.match((await boss.get("/admin/groups")).text, /href="\/admin\/groups\/2\/limits"/); assert.equal((await boss.get("/admin/groups/2/limits")).status, 200); assert.equal((await boss.get("/admin/groups/1/limits")).status, 404); assert.equal((await anna.get("/admin/groups/2/limits")).status, 403);
  assert.match((await boss.get("/admin/log")).text, /Account deleted/); assert.doesNotMatch((await boss.get("/admin/log?q=nothing-like-this")).text, /Account deleted/);
  for (const part of ["mail", "errors"]) assert.equal((await boss.get(`/admin/log?part=${part}`)).status, 200); assert.equal((await anna.get("/admin/log")).status, 403);
  const ids = ["A", "B", "C"].map((t) => db.run("INSERT INTO nodes (type, title, position) VALUES ('category', ?, 950)", `Place ${t}`).id), order = () => db.all("SELECT id FROM nodes WHERE parent_id IS NULL ORDER BY position, id").map((n) => n.id as number).filter((id) => ids.includes(id));
  const first = db.all("SELECT id FROM nodes WHERE parent_id IS NULL ORDER BY position, id").findIndex((n) => n.id === ids[0]);
  await boss.post(`/admin/forums/${ids[2]}/move`, { place: String(first) }); assert.deepEqual(order(), [ids[2], ids[0], ids[1]]);
  await boss.post(`/admin/forums/${ids[2]}/move`, { place: "9999" }); assert.deepEqual(order(), [ids[0], ids[1], ids[2]], "past the end is the end");
  db.run(`DELETE FROM nodes WHERE id IN (${ids.join(",")})`);
});

test("Every group of the menu has a symbol that exists", async () => {
  for (const path of ["/admin", "/admin/settings"]) assert.doesNotMatch((await boss.get(path)).text, /undefined/);
});
