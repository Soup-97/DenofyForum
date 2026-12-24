import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { Browser, listen } from "./browser.ts";

process.env.FORUM_DB = ":memory:";
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const F = await import("../src/forum.ts");
const { Access } = await import("../src/access.ts");

const PW = "a-long-test-password", guest = new Browser(), admin = new Browser(), anna = new Browser();
const uid = (n: string) => db.value("SELECT id FROM users WHERE username = ?", n) as number;
const find = (f: object) => { const r = F.search(new Access(null), f, 50, 0); assert.equal(r.total, r.hits.length); return r.hits.map((h) => db.value("SELECT body FROM posts WHERE id = ?", h.id).split(" ")[0]); };
let label = 0;

before(async () => {
  await listen(server);
  await admin.post("/setup", { username: "Boss", email: "boss@mail.example", password: PW });
  await anna.post("/register", { username: "Anna", email: "anna@mail.example", password: PW });
  const all = Object.fromEntries(["1-view", "2-view", "2-topic", "2-reply"].map((r) => [`r-${r}`, "on"]));
  await admin.post("/admin/forums/new", { type: "forum", title: "Wood", ...all });
  await admin.post("/admin/forums/new", { type: "forum", title: "Tools", parent: "1", ...all });
  await admin.post("/admin/forums/new", { type: "forum", title: "Secret" });
  await admin.post("/admin/labels", { name: "Guide", color: "1" });
  label = db.value("SELECT id FROM labels");
  const a = F.createTopic(1, uid("Anna"), "Oak table", "A1 the warped panel of oak", { labelIds: [label] } as any), topic = (id: number) => db.get("SELECT * FROM topics WHERE id = ?", id)!;
  const r = F.createReply(topic(a), uid("Boss"), "A2 clamp the oak panel flat");
  F.setSolution(topic(a), db.get("SELECT * FROM posts WHERE id = ?", r)!, uid("Anna"));
  F.createTopic(2, uid("Boss"), "Chisels", "B1 good for oak and e-mail v1.2");
  F.createTopic(3, uid("Boss"), "Oak secrets", "C1 oak");
  [["A1", "2026-01-10T12:00"], ["A2", "2026-02-10T23:59"], ["B1", "2026-03-10T00:00"]].forEach(([b, d]) => db.run("UPDATE posts SET created_at = ? WHERE body LIKE ?", new Date(d).getTime(), `${b} %`));
});
after(() => { server.close(); server.closeAllConnections(); });

test("Words, phrases and exclusions", () => {
  assert.deepEqual(find({ q: "oak", sort: "old" }), ["A1", "A2", "B1"], "nothing from forums one can't see");
  assert.deepEqual(find({ q: '"oak panel"' }), ["A2"]); assert.deepEqual(find({ q: "„oak panel“" }), ["A2"]); assert.deepEqual(find({ q: "oak -panel" }), ["B1"]); assert.deepEqual(find({ q: 'oak -"oak panel"', sort: "old" }), ["A1", "B1"]);
  assert.deepEqual(find({ q: "e-mail" }), ["B1"]); assert.deepEqual(find({ q: "v1.2" }), ["B1"]); assert.deepEqual(find({ q: "pan ÓAK", sort: "old" }), ["A1", "A2"]);
  for (const q of ["", "-oak", '"', '""', "- * ( ) : ^", "NOT", 'oak" OR "x', "{title}: oak AND", "-", "title:oak"]) assert.doesNotThrow(() => F.search(new Access(null), { q }, 5, 0), q);
});

test("Every filter, alone and together", () => {
  assert.deepEqual(find({ author: "anna" }), ["A1"], "an author is enough"); assert.deepEqual(find({ q: "oak", author: "Boss", sort: "new" }), ["B1", "A2"]); assert.deepEqual(find({ q: "oak", author: "Nobody" }), []);
  assert.deepEqual(find({ q: "oak", forum: 1, sort: "old" }), ["A1", "A2", "B1"], "with forums below"); assert.deepEqual(find({ q: "oak", forum: 2 }), ["B1"]); assert.deepEqual(find({ q: "oak", forum: 3 }), []);
  assert.deepEqual(find({ q: "oak", label, sort: "old" }), ["A1", "A2"]);
  assert.deepEqual(find({ q: "oak", state: "solved", sort: "old" }), ["A1", "A2"]); assert.deepEqual(find({ q: "oak", state: "unsolved" }), ["B1"]);
  assert.deepEqual(find({ q: "oak", from: "2026-02-10", to: "2026-02-10" }), ["A2"], "both days included"); assert.deepEqual(find({ q: "oak", from: "2026-02-11" }), ["B1"]); assert.deepEqual(find({ q: "oak", from: "nonsense", to: "2026-01-31" }), ["A1"]);
  assert.deepEqual(find({ q: "oak", within: "titles" }), ["A1"]); assert.deepEqual(find({ q: "oak", within: "topics", sort: "old" }), ["A1", "B1"]);
  assert.deepEqual(find({ q: "oak", sort: "replies" })[2], "B1");
  assert.deepEqual(find({ q: "oak", author: "Boss", state: "solved", label, forum: 1, from: "2026-02-01" }), ["A2"]);
});

test("Search page and API", async () => {
  const page = await guest.get("/search?q=oak&author=Boss&sort=new");
  assert.match(page.text, /<details class="filters" open>/); assert.match(page.text, /2 results[\s\S]*<mark>oak<\/mark>/); assert.match(page.text, /value="new" selected/);
  assert.match((await guest.get("/search?author=%3Cb%3E")).text, /There is no member “&lt;b&gt;”/); assert.match((await guest.get("/search?q=oak&from=2030-01-01")).text, /Try fewer words or filters/);
  assert.doesNotMatch((await guest.get("/search")).text, /Nothing found|class="filters" open/);
  const r = JSON.parse((await guest.get("/api/v1/search?q=oak&within=titles")).text);
  assert.deepEqual([r.total, r.hits[0].title], [1, "Oak table"]);
  assert.equal(JSON.parse((await guest.get("/api/v1/search?author=Anna")).text).total, 1);
});

test("Excerpts", () => {
  const show = (text: string, q: string) => F.excerpt(text, F.matchFor(q)).replaceAll("\x01", "[").replaceAll("\x02", "]");
  assert.equal(show("The Öl and the oak-tree, oaks", "oak ol"), "The [Öl] and the [oak]-[tree], [oaks]".replace("[tree]", "tree"));
  assert.equal(show("no match here", "zebra"), "no match here"); assert.equal(show("", "zebra"), ""); assert.equal(show("!!!", "zebra"), "");
  const long = `${"word ".repeat(100)}needle ${"more ".repeat(100)}`;
  assert.match(show(long, "needle"), /^…word (word )*\[needle\] more.*…$/); assert.ok(show(long, "needle").length < 250); assert.ok(show("x".repeat(9000), "zebra").length <= 1001);
  assert.equal(show("an oak panel", '"oak panel" -an'), "an [oak] [panel]");
});

test("Very common words are cut off, short words are taken literally", () => {
  assert.equal(F.matchFor("pc oak"), '("pc" AND "oak"*)');
  db.tx(() => { for (let i = 0; i < 10_050; i++) { const id = db.run("INSERT INTO posts (topic_id, user_id, body, html, created_at) VALUES (1, 1, 'common', 'common', 1)").id; db.run("INSERT INTO posts_fts (rowid, title, body) VALUES (?, '', 'common')", id); } });
  const r = F.search(new Access(null), { q: "common" }, 20, 0);
  assert.deepEqual([r.total, r.more, r.hits.length], [10_000, true, 20]);
});
