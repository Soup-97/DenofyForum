import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Browser, listen } from "./browser.ts";

process.env.FORUM_DB = ":memory:";
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const { Access } = await import("../src/access.ts");
const F = await import("../src/forum.ts");
const R = await import("../src/rules.ts");
const T = await import("../src/trust.ts");
const S = await import("../src/spamcheck.ts");
const { signups } = await import("../src/auth.ts");
const { saveSettings } = await import("../src/settings.ts");

const PW = "a-long-test-password", DAY = 86400_000;
const names = ["Mod", "Anna", "Ben", "Cara", "Dora", "Emil"] as const;
const guest = new Browser(), admin = new Browser(), b = Object.fromEntries(names.map((n) => [n, new Browser()])) as Record<(typeof names)[number], Browser>;
/** All requests come from one address, so the limits have to be reset. */
const clear = () => ["127.0.0.1", "::ffff:127.0.0.1", "::1"].forEach((k) => signups.clear(k));
const uid = (n: string) => db.value("SELECT id FROM users WHERE username = ?", n) as number;
const topic = (id: number) => db.get("SELECT * FROM topics WHERE id = ?", id)!;
const user = (n: string) => db.get("SELECT * FROM users WHERE username = ?", n)!;
const start = (n: string, title: string, body = "Text", forum = open) => F.createTopic(forum, uid(n), title, body);
const reply = (t: number, n: string, body: string) => F.createReply(topic(t), uid(n), body);
const makeRegular = (n: string) => db.run("UPDATE users SET trust_fixed = 2 WHERE username = ?", n);
let open = 0, other = 0, secret = 0;
/** All counters must match what is really there. */
function consistent() {
  for (const t of db.all("SELECT * FROM topics WHERE merged_into IS NULL")) {
    const p = db.all("SELECT id, user_id FROM posts WHERE topic_id = ? AND (deleted_at IS NULL OR id = ?) ORDER BY id", t.id, t.first_post_id);
    assert.deepEqual([t.first_post_id, t.last_post_id, t.reply_count, t.user_id], [p[0].id, p.at(-1)!.id, p.length - 1, p[0].user_id], t.title);
    assert.equal(db.value("SELECT title FROM posts_fts WHERE rowid = ?", t.first_post_id), t.title);
  }
  for (const n of db.all("SELECT * FROM nodes")) {
    assert.equal(n.topic_count, db.value("SELECT COUNT(*) FROM topics WHERE forum_id = ? AND deleted_at IS NULL", n.id));
    assert.equal(n.post_count, db.value("SELECT COUNT(*) FROM posts p JOIN topics t ON t.id = p.topic_id WHERE t.forum_id = ? AND t.deleted_at IS NULL AND p.deleted_at IS NULL", n.id));
  }
  for (const u of db.all("SELECT * FROM users")) assert.equal(u.post_count, db.value("SELECT COUNT(*) FROM posts p JOIN topics t ON t.id = p.topic_id WHERE p.user_id = ? AND p.deleted_at IS NULL AND t.deleted_at IS NULL", u.id), u.username);
  assert.equal(db.all("PRAGMA foreign_key_check").length, 0);
}

before(async () => {
  await listen(server);
  await admin.post("/setup", { username: "Boss", email: "boss@mail.example", password: PW });
  for (const n of names) { await b[n].post("/register", { username: n, email: `${n}@mail.example`, password: PW }); clear(); }
  await admin.post(`/admin/members/${uid("Mod")}/group`, { group: "3" });
  const all = Object.fromEntries(["1-view", "2-view", "2-topic", "2-reply", "3-view", "3-topic", "3-reply", "3-moderate"].map((r) => [`r-${r}`, "on"]));
  for (const t of ["Open", "Other"]) await admin.post("/admin/forums/new", { type: "forum", title: t, ...all });
  await admin.post("/admin/forums/new", { type: "forum", title: "Secret" });
  [open, other, secret] = db.all("SELECT id FROM nodes ORDER BY id").map((n) => n.id);
});
after(() => { server.close(); server.closeAllConnections(); });

test("Splitting a topic", async () => {
  const t = start("Anna", "Long topic"), p1 = reply(t, "Ben", "About trains"), p2 = reply(t, "Cara", "More trains"), p3 = reply(t, "Ben", "Back on track");
  F.setSolution(topic(t), db.get("SELECT * FROM posts WHERE id = ?", p1)!, uid("Anna"));
  for (const path of [`/topic/${t}/posts`, `/topic/${t}/merge`]) assert.equal((await b.Anna.get(path)).status, 403);
  assert.equal((await b.Anna.post(`/topic/${t}/posts`, { post: String(p1), title: "Trains", forum: String(other), action: "new" })).status, 403);
  assert.equal((await b.Mod.post(`/topic/${t}/posts`, { post: String(topic(t).first_post_id), title: "Trains", forum: String(other), action: "new" })).status, 422);
  assert.equal((await b.Mod.post(`/topic/${t}/posts`, { post: String(p1), title: "Trains", forum: String(secret), action: "new" })).status, 403);
  assert.match((await b.Mod.get(`/topic/${t}/posts`)).text, /About trains/);
  const r = await b.Mod.post(`/topic/${t}/posts`, `post=${p1}&post=${p2}&title=Trains&forum=${other}&action=new` as any);
  assert.equal(r.status, 303, r.text.slice(0, 300));
  const n = topic(Number(/\/topic\/(\d+)/.exec(r.location)![1]));
  assert.deepEqual([n.title, n.forum_id, n.user_id, n.reply_count, topic(t).reply_count, topic(t).solution_id], ["Trains", other, uid("Ben"), 1, 1, null]);
  assert.ok(db.get("SELECT 1 FROM follows WHERE topic_id = ? AND user_id = ?", n.id, uid("Anna")));
  consistent();
  // And one of them back into the old topic
  assert.equal((await b.Mod.post(`/topic/${n.id}/posts`, { post: String(p2), to: `http://localhost:8000/topic/${t}-long-topic`, action: "existing" })).status, 303);
  assert.deepEqual(db.all("SELECT id FROM posts WHERE topic_id = ? ORDER BY id", t).map((p) => p.id).slice(1), [p2, p3]);
  consistent();
});

test("Merging topics keeps order, poll and old address", async () => {
  const a = F.createTopic(open, uid("Anna"), "First question", "One", { poll: { question: "Yes?", options: ["a", "b"], multi: false, days: 0 } }), z = start("Ben", "Same question", "Two", other);
  const last = reply(a, "Cara", "Three"), option = db.value("SELECT id FROM poll_options LIMIT 1");
  F.vote(a, uid("Ben"), [option]);
  assert.equal((await b.Mod.post(`/topic/${a}/merge`, { to: String(a) })).status, 422);
  assert.equal((await b.Mod.post(`/topic/${a}/merge`, { to: "9999" })).status, 422);
  assert.equal((await b.Mod.post(`/topic/${a}/merge`, { to: `/topic/${z}` })).status, 303);
  const t = topic(z);
  assert.deepEqual([t.title, t.user_id, t.reply_count, t.last_post_id], ["Same question", uid("Anna"), 2, last]);
  assert.equal(F.poll(z)!.voters, 1);
  assert.equal((await guest.get(`/topic/${a}-first-question`)).location, `/topic/${z}`);
  assert.equal((await b.Mod.post(`/topic/${a}/moderate`, { action: "restore" })).location, `/topic/${z}`);
  assert.doesNotMatch((await b.Mod.get(`/forum/${open}`)).text, /First question/);
  consistent();
});

test("Many topics at once, only where someone may moderate", async () => {
  const [x, y, z] = ["Bulk one", "Bulk two", "Bulk three"].map((t) => start("Anna", t));
  const ids = `topic=${x}&topic=${y}`;
  assert.equal((await b.Anna.post("/mod/topics", `${ids}&action=lock` as any)).status, 422);
  assert.doesNotMatch((await b.Anna.get(`/forum/${open}?select=1`)).text, /type="checkbox"/);
  assert.match((await b.Mod.get(`/forum/${open}?select=1`)).text, /aria-label="Choose Bulk one"/);
  await b.Mod.post("/mod/topics", `${ids}&action=lock&back=/forum/${open}` as any);
  assert.deepEqual([x, y, z].map((t) => topic(t).locked), [1, 1, 0]);
  assert.equal((await b.Mod.post("/mod/topics", `${ids}&action=move&forum=${secret}` as any)).status, 403);
  assert.equal((await b.Mod.post("/mod/topics", `${ids}&action=move&forum=${other}&back=//evil.example` as any)).location, "/");
  assert.equal((await b.Mod.post("/mod/topics", `${ids}&action=delete` as any)).status, 422);
  await b.Mod.post("/mod/topics", `topic=${y}&topic=${z}&action=merge` as any);
  assert.equal(topic(z).merged_into, y);
  await b.Mod.post("/mod/topics", `topic=${x}&topic=${y}&action=delete&reason=Off+topic` as any);
  assert.ok(topic(x).deleted_at && topic(y).deleted_at);
  assert.equal(db.value("SELECT COUNT(*) FROM decisions WHERE reason = 'Off topic'"), 2);
  consistent();
});

test("Trust levels come from taking part, and warnings cost them", () => {
  const n = db.run("INSERT INTO users (username, username_key, email, pass_hash, created_at, last_seen_at) VALUES ('Greta', 'greta', 'g@x', 'x', ?, 0)", Date.now() - 20 * DAY).id;
  assert.equal(T.trustOf(user("Greta")), T.NEW);
  const t = start("Greta", "Greta writes");
  for (let i = 0; i < 3; i++) reply(t, "Greta", "More");
  assert.equal(T.trustOf(user("Greta")), T.KNOWN);
  for (let i = 0; i < 12; i++) reply(t, "Greta", "Even more");
  const post = db.get("SELECT * FROM posts WHERE topic_id = ? LIMIT 1", t)!;
  for (const x of ["Anna", "Ben"]) F.react(post, uid(x), "thanks");
  assert.equal(T.trustOf(user("Greta")), T.KNOWN);
  F.react(post, uid("Cara"), "thanks");
  assert.equal(T.trustOf(user("Greta")), T.REGULAR);
  db.run("INSERT INTO decisions (token, user_id, by_id, kind, reason, points, created_at) VALUES ('x', ?, ?, 'warning', 'x', 1, 1)", n, uid("Boss"));
  assert.equal(T.trustOf(user("Greta")), T.KNOWN);
  assert.equal(T.trustOf(user("Mod")), T.REGULAR);
});

test("The team can set a level, members can't", async () => {
  assert.equal((await b.Anna.post(`/member/${uid("Ben")}/level`, { level: "2" })).status, 403);
  await b.Mod.post(`/member/${uid("Ben")}/level`, { level: "9" });
  assert.equal(user("Ben").trust_fixed, 2);
  await b.Mod.post(`/member/${uid("Ben")}/level`, { level: "" });
  assert.equal(user("Ben").trust_fixed, null);
});

test("Posts disappear after reports by regular members, and come back when a moderator keeps them", async () => {
  const t = start("Anna", "Heated"), p = reply(t, "Emil", "Something rude"), text = () => guest.get(`/topic/${t}`).then((r) => /Something rude/.test(r.text));
  const report = (n: (typeof names)[number], id = p) => b[n].post(`/post/${id}/report`, { reason: "Rude" });
  for (const n of ["Anna", "Ben", "Cara", "Dora"] as const) { assert.equal((await report(n)).status, 303); }
  assert.equal(await text(), true); // they are new
  for (const n of ["Anna", "Ben", "Cara"]) makeRegular(n);
  db.run("DELETE FROM reports"); 
  await report("Anna"); await report("Anna"); await report("Ben");
  assert.equal(await text(), true); // two people, not three
  await report("Cara");
  assert.equal(await text(), false);
  const own = (await b.Emil.get(`/topic/${t}`)).text;
  assert.match(own, /Something rude/); assert.match(own, /Hidden after reports/); // the author sees it and why
  assert.match((await b.Emil.get("/notifications")).text, /Hidden after several reports/);
  assert.equal((await b.Dora.get(`/post/${p}`)).status, 404);
  consistent();
  const r = db.value("SELECT MIN(id) FROM reports");
  const modPage = (await b.Mod.get("/mod")).text;
  assert.match(modPage, /Hidden until you decide/);
  assert.equal(modPage.match(/Something rude/g)!.length, 1); // one case, however many reports
  const before = db.value("SELECT COUNT(*) FROM notifications");
  await b.Mod.post(`/mod/report/${r}`, { note: "Harsh but fine" });
  assert.equal(await text(), true);
  assert.equal(db.value("SELECT COUNT(*) FROM notifications"), before); // nobody is told twice
  assert.equal(db.value("SELECT COUNT(*) FROM reports WHERE outcome = 'kept' AND note = 'Harsh but fine'"), 3);
  for (const n of ["Anna", "Ben", "Cara"] as const) await report(n);
  assert.equal(await text(), true); // once decided, it stays
  consistent();
  // A first post hides the topic. Team members can't be hidden.
  const t2 = start("Emil", "Rude topic"), t3 = start("Mod", "Team topic");
  for (const n of ["Anna", "Ben", "Cara"] as const) { await report(n, topic(t2).first_post_id); await report(n, topic(t3).first_post_id); }
  assert.equal((await guest.get(`/topic/${t2}`)).status, 404);
  assert.equal((await b.Emil.get(`/topic/${t2}`)).status, 200);
  assert.equal((await guest.get(`/topic/${t3}`)).status, 200);
  await b.Mod.post(`/topic/${t2}/moderate`, { action: "restore" });
  assert.equal((await guest.get(`/topic/${t2}`)).status, 200);
  consistent();
});

test("Rules for words and links", async () => {
  const bad = (k: string, p: string) => R.parse(k as any, p).error;
  for (const [k, p] of [["word", "*"], ["word", "a*b*c*"], ["link", "no domain"], ["ip", "1.2.3"], ["ip", "10.0.0.0/4"], ["ip", "::/0"], ["ip", "1.2.3.4/33"]]) assert.ok(bad(k, p), p);
  assert.equal(R.parse("link", "https://www.Bad.example/path").pattern, "bad.example");
  assert.equal((await b.Mod.post("/admin/rules", { kind: "word", pattern: "x", action: "hold" })).status, 403);
  await admin.post("/admin/rules", { kind: "word", pattern: "casino*\nvery bad", action: "refuse" });
  await admin.post("/admin/rules", { kind: "word", pattern: "crypto", action: "hold" });
  await admin.post("/admin/rules", { kind: "link", pattern: "bad.example", action: "refuse" });
  for (const s of ["Best CASINOS here", "very   bad", "ca\u200Bsino", "ｃａｓｉｎｏ", "http://shop.bad.example/x", "bad.example"]) assert.equal(R.checkText(s), "refuse", s);
  for (const s of ["occasino", "notbad.example", "cryptography", "very good"]) assert.equal(R.checkText(s), "", s);
  const time = performance.now(); R.checkText("casino".repeat(10_000) + " a.b.c.".repeat(5000)); assert.ok(performance.now() - time < 500);
  const v = { forum: String(open), title: "Some offer" };
  assert.equal((await b.Dora.post("/new-topic", { ...v, body: "casino" })).status, 422);
  assert.equal((await b.Dora.post("/messages/new", { to: "Ben", title: "Offer", body: "bad.example" })).status, 422);
  assert.equal((await b.Dora.post("/account", { title: "casino", bio: "" })).status, 422);
  assert.equal((await b.Mod.post("/new-topic", { ...v, body: "Don't write casino" })).status, 303);
  await b.Dora.post("/new-topic", { ...v, title: "Held offer", body: "I sell crypto" });
  const held = db.get("SELECT * FROM topics WHERE title = 'Held offer'")!;
  assert.equal(held.pending, 1);
  assert.match((await b.Dora.get(`/topic/${held.id}`)).text, /Awaiting approval/);
  assert.equal((await b.Emil.get(`/topic/${held.id}`)).status, 404);
  await b.Ben.post("/new-topic", { ...v, title: "Regular offer", body: "I like crypto" });
  assert.equal(db.value("SELECT pending FROM topics WHERE title = 'Regular offer'"), 0);
  const t = start("Dora", "Harmless");
  assert.equal((await b.Dora.post(`/post/${topic(t).first_post_id}/edit`, { title: "Harmless", body: "crypto" })).status, 422);
});

test("Rules for sign-up and connections", async () => {
  await admin.post("/admin/rules", { kind: "name", pattern: "*admin*", action: "refuse" });
  await admin.post("/admin/rules", { kind: "email", pattern: "trash.example", action: "refuse" });
  const join = (username: string, email: string) => (clear(), new Browser().post("/register", { username, email, password: PW }));
  assert.equal((await join("TheAdmin1", "q@mail.example")).status, 422);
  assert.equal((await join("Quirin", "q@sub.trash.example")).status, 422);
  assert.equal((await b.Anna.post("/account/email", { email: "a@trash.example", password: PW })).status, 422);
  assert.match((await admin.post("/admin/rules", { kind: "ip", pattern: "127.0.0.0/8", action: "block" })).text, /lock yourself out/);
  db.run("INSERT INTO rules (kind, pattern, action, created_at) VALUES ('ip', '127.0.0.0/8', 'block', 1)"); R.changed();
  assert.equal((await guest.get(`/forum/${open}`)).status, 403);
  assert.equal((await b.Anna.get(`/forum/${open}`)).status, 200);
  for (const p of ["/login", "/contact", "/report"]) assert.equal((await guest.get(p)).status, 200, p);
  assert.equal((await join("Quirin", "q@mail.example")).status, 403);
  db.run("DELETE FROM rules"); R.changed();
  assert.equal(R.matches("2001:db8::/32", "2001:db8:1::5"), true);
  assert.equal(R.matches("10.0.0.0/8", "::ffff:10.1.1.1"), true);
});

test("The spam database is only asked when turned on, and only gets a hash", async (ctx) => {
  let asked = "", appears = 1;
  const api = createServer((q, s) => { asked = q.url!; s.end(JSON.stringify({ success: 1, emailhash: { appears, confidence: 90 } })); });
  await new Promise<void>((ok) => api.listen(0, "127.0.0.1", ok));
  ctx.after(() => { api.close(); api.closeAllConnections(); });
  S.API.url = `http://127.0.0.1:${(api.address() as AddressInfo).port}/api`;
  assert.equal(await S.knownSpammer("8.8.8.8", "x@mail.example"), false);
  assert.equal(asked, "");
  saveSettings({ spamDb: "hold" });
  const h = new Browser();
  clear();
  await h.post("/register", { username: "Hugo", email: "Hugo@mail.example", password: PW });
  assert.ok(asked.includes(createHash("md5").update("hugo@mail.example").digest("hex")) && !asked.includes("mail.example") && !asked.includes("127.0.0.1"));
  assert.equal(user("Hugo").held, 1);
  await h.post("/new-topic", { forum: String(open), title: "Hello from Hugo", body: "Hi" });
  const t = db.get("SELECT * FROM topics WHERE title = 'Hello from Hugo'")!;
  assert.equal(t.pending, 1);
  await b.Mod.post(`/topic/${t.id}/moderate`, { action: "restore" });
  assert.equal(user("Hugo").held, 0);
  saveSettings({ spamDb: "refuse" });
  clear();
  assert.equal((await new Browser().post("/register", { username: "Igor", email: "i@mail.example", password: PW })).status, 422);
  S.API.url = "http://127.0.0.1:1/api"; // not reachable: sign-up goes on
  assert.equal(await S.knownSpammer("8.8.8.8", "x@mail.example"), false);
  saveSettings({ spamDb: "0" });
});

test("Notes, cases and discussions stay in the team", async () => {
  const id = uid("Dora");
  assert.equal((await b.Anna.post(`/member/${id}/note`, { text: "x" })).status, 403);
  await b.Mod.post(`/member/${id}/note`, { text: "Was warned by phone" });
  assert.match((await admin.get(`/member/${id}`)).text, /Was warned by phone/);
  for (const x of [guest, b.Anna, b.Dora]) assert.doesNotMatch((await x.get(`/member/${id}`)).text, /Was warned by phone/);
  assert.match((await b.Dora.get("/account/data")).text, /Was warned by phone/);
  const t = start("Dora", "Reported topic");
  await b.Emil.post(`/post/${topic(t).first_post_id}/report`, { reason: "Hm" });
  const item = `report:${db.value("SELECT MAX(id) FROM reports")}`;
  const act = (x: Browser, v: Record<string, string>) => x.post("/mod/team", { item, ...v });
  assert.equal((await act(b.Anna, { action: "take" })).status, 404);
  await act(b.Mod, { action: "take" });
  await act(admin, { action: "take" });
  assert.equal(db.value("SELECT user_id FROM team_tasks"), uid("Mod")); // nobody takes it away by accident
  await act(admin, { action: "comment", text: "What do you think?" });
  assert.match((await b.Mod.get("/mod")).text, /You look after this<\/b>[\s\S]*What do you think\?/);
  assert.equal((await b.Mod.post("/mod/team", { item: "report:99999", action: "take" })).status, 404);
  assert.equal((await b.Mod.post("/mod/team", { item: "constructor:1", action: "take" })).status, 404);
  const hidden = F.createTopic(secret, uid("Boss"), "Internal", "x");
  db.run("INSERT INTO reports (post_id, user_id, reason, created_at) VALUES (?, ?, 'x', 1)", topic(hidden).first_post_id, uid("Boss"));
  assert.equal(new Access(user("Mod")).can("moderate", secret), false);
  assert.equal((await b.Mod.post("/mod/team", { item: `report:${db.value("SELECT MAX(id) FROM reports")}`, action: "comment", text: "x" })).status, 404);
});

test("Wiki posts: regular members change the text and nothing else", async () => {
  const t = start("Anna", "Collected tips", "Tip one"), p = topic(t).first_post_id;
  assert.equal((await b.Ben.post(`/post/${p}/wiki`)).status, 403);
  assert.equal((await b.Ben.get(`/post/${p}/edit`)).status, 403);
  assert.equal((await b.Anna.post(`/post/${p}/wiki`)).status, 303);
  assert.equal((await b.Emil.get(`/post/${p}/edit`)).status, 403); // new
  await b.Ben.post(`/post/${p}/edit`, { title: "Hijacked", body: "Tip one and two", label: "" });
  assert.equal(topic(t).title, "Collected tips");
  assert.match((await guest.get(`/topic/${t}`)).text, /Tip one and two/);
  const r = reply(t, "Anna", "Mine");
  db.run("UPDATE posts SET wiki = 1 WHERE id = ?", r);
  assert.equal((await b.Ben.post(`/post/${r}/delete`)).status, 403);
  assert.equal((await b.Ben.post(`/post/${p}/wiki`)).status, 403);
  const rev = db.value("SELECT id FROM revisions WHERE post_id = ?", p);
  assert.equal((await b.Emil.post(`/post/${p}/version/${rev}`)).status, 403);
  assert.equal((await b.Anna.post(`/post/${r}/version/${rev}`)).status, 403); // belongs to another post
  await b.Anna.post(`/post/${p}/version/${rev}`);
  assert.equal(db.value("SELECT body FROM posts WHERE id = ?", p), "Tip one");
});

test("Slow mode", async () => {
  const t = start("Anna", "Fast topic");
  assert.equal((await b.Anna.post(`/topic/${t}/moderate`, { action: "slow", slow: "30" })).status, 403);
  await b.Mod.post(`/topic/${t}/moderate`, { action: "slow", slow: "30" });
  assert.equal((await b.Dora.post(`/topic/${t}/reply`, { body: "One" })).status, 303);
  const r = await b.Dora.post(`/topic/${t}/reply`, { body: "Two, and my text stays" });
  assert.equal(r.status, 422);
  assert.match(r.text, /slow mode[\s\S]*Two, and my text stays<\/textarea>/);
  await b.Dora.post(`/post/${db.value("SELECT MAX(id) FROM posts")}/delete`); // deleting doesn't help
  assert.equal((await b.Dora.post(`/topic/${t}/reply`, { body: "Three" })).status, 422);
  assert.equal((await b.Mod.post(`/topic/${t}/reply`, { body: "Calm down" })).status, 303);
  assert.equal((await b.Mod.post(`/topic/${t}/reply`, { body: "Please" })).status, 303);
});

test("Announcements reach the right people until they close them", async () => {
  assert.equal((await b.Mod.post("/admin/announcements", { text: "x" })).status, 403);
  await admin.post("/admin/announcements", { text: "**Meeting** <script>", members: "0", days: "7" });
  await admin.post("/admin/announcements", { text: "Internal news", members: "1", days: "0" });
  const a = db.value("SELECT MIN(id) FROM announcements");
  assert.match((await guest.get("/")).text, /<strong>Meeting<\/strong> &lt;script&gt;/);
  assert.doesNotMatch((await guest.get("/")).text, /Internal news/);
  assert.match((await b.Anna.get("/")).text, /Internal news/);
  for (const x of [guest, b.Anna]) {
    assert.equal((await x.post(`/announcement/${a}/close`, { back: "//evil.example" })).location, "/");
    assert.doesNotMatch((await x.get("/")).text, /Meeting/);
  }
  assert.match((await b.Ben.get("/")).text, /Meeting/);
  db.run("UPDATE announcements SET ends_at = 1");
  assert.doesNotMatch((await b.Ben.get("/")).text, /Meeting/);
});

test("New team pages open", async () => {
  for (const p of ["/mod", "/admin", "/admin/rules", "/admin/announcements", `/member/${uid("Ben")}`]) assert.equal((await admin.get(p)).status, 200, p);
  consistent();
});
