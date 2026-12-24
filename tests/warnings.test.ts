/** Templates for warnings, and members who can't reply in one topic. */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { Browser, listen } from "./browser.ts";

process.env.FORUM_DB = ":memory:"; process.env.MAIL_DIR = "unused"; // emails stay in the queue
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const F = await import("../src/forum.ts");
const S = await import("../src/stops.ts");
const { signups } = await import("../src/auth.ts");
const { exportUser, deleteUser } = await import("../src/privacy.ts");

const PW = "a-long-test-password", names = ["Mod", "Elsewhere", "Anna", "Ben"] as const;
const guest = new Browser(), admin = new Browser(), b = Object.fromEntries(names.map((n) => [n, new Browser()])) as Record<(typeof names)[number], Browser>;
const user = (n: string) => db.get("SELECT * FROM users WHERE username = ?", n)!, uid = (n: string) => user(n).id as number;
const topic = (id: number) => db.get("SELECT * FROM topics WHERE id = ?", id)!, last = () => db.get("SELECT * FROM decisions ORDER BY id DESC LIMIT 1")!;
const rights = Object.fromEntries(["1-view", "2-view", "2-topic", "2-reply", "3-view", "3-topic", "3-reply", "3-moderate", "5-view", "5-reply"].map((r) => [`r-${r}`, "on"]));
let open = 0, t = 0, key = "";

before(async () => {
  await listen(server);
  await admin.post("/setup", { username: "Boss", email: "boss@x.example", password: PW });
  for (const n of names) { await b[n].post("/register", { username: n, email: `${n}@x.example`, password: PW }); signups.clear("127.0.0.1"); }
  db.run("INSERT INTO groups (id, name, is_staff) VALUES (5, 'Other team', 1)");
  db.run("UPDATE users SET email_verified_at = 1"); db.run("UPDATE users SET group_id = 3 WHERE username = 'Mod'"); db.run("UPDATE users SET group_id = 5 WHERE username = 'Elsewhere'");
  await admin.post("/admin/forums/new", { type: "forum", title: "Open", ...rights }); open = db.value("SELECT MAX(id) FROM nodes");
  t = F.createTopic(open, uid("Anna"), "Endless argument", "Text"); F.createReply(topic(t), uid("Ben"), "No!");
  key = /dnf_[\w-]+/.exec((await b.Ben.send("POST", "/account/keys", Buffer.from(`name=x&days=0&current=${PW}&scope=read&scope=write`))).text)![0];
});
after(() => { server.close(); server.closeAllConnections(); });

test("Administrators keep templates", async () => {
  assert.equal((await b.Mod.post("/admin/warnings/type", { title: "X", points: "1", days: "1" })).status, 403);
  assert.equal((await admin.post("/admin/warnings/type", { title: "Shouting", text: "Please don't write in <capitals>.", points: "2", days: "30" })).status, 303);
  const type = db.get("SELECT * FROM warning_types WHERE title = 'Shouting'")!;
  assert.match((await admin.get("/admin/warnings")).text, /Please don&#39;t write in &lt;capitals&gt;\.<\/textarea>/);
  await admin.post("/admin/warnings/type", { id: String(type.id), title: "Shouting", text: "Please write calmly.", points: "3", days: "0" });
  assert.deepEqual({ ...db.get("SELECT text, points, days FROM warning_types WHERE id = ?", type.id) }, { text: "Please write calmly.", points: 3, days: 0 });
  assert.equal((await admin.post("/admin/warnings/type", { id: "999", title: "X" })).status, 404); assert.equal((await admin.post("/admin/warnings/type", { title: "" })).status, 422);
});

test("A template fills in the form without JavaScript and can be changed", async () => {
  const type = db.get("SELECT * FROM warning_types WHERE title = 'Shouting'")!, id = String(type.id), other = db.get("SELECT * FROM warning_types WHERE id <> ? ORDER BY points, title", id)!, path = `/member/${uid("Ben")}/warn`;
  assert.match((await b.Mod.get(path)).text, new RegExp(`data-text="Please write calmly\\." data-points="3" data-days="0"`));
  let r = await b.Mod.post(path, { type: id, filled: String(other.id), reason: other.text, points: String(other.points), days: "5", fill: "1" });
  assert.equal(r.status, 200); assert.match(r.text, /\nPlease write calmly\.<\/textarea>/); assert.match(r.text, /name="points" type="number" value="3"|name="points"[^>]*value="3"/);
  // Sent without filling in first: nothing happens with the wrong numbers, and own words stay
  r = await b.Mod.post(path, { type: id, filled: String(other.id), reason: "My own words", points: "1", days: "5" });
  assert.equal(r.status, 422); assert.match(r.text, /My own words<\/textarea>/); assert.equal(db.value("SELECT COUNT(*) FROM decisions"), 0);
  r = await b.Mod.post(path, { type: id, filled: id, reason: "Please write calmly, Ben.", points: "1", days: "10" });
  assert.equal(r.status, 303);
  const d = last(); assert.deepEqual([d.kind, d.reason, d.points, Math.round((d.ends_at - Date.now()) / 86400_000)], ["warning", "Please write calmly, Ben.", 1, 10]);
  await b.Mod.post(path, { type: id, filled: id, reason: "x", points: "-5", days: "99999" }); assert.deepEqual([last().points, Math.round((last().ends_at - Date.now()) / 86400_000)], [0, 3650]);
});

test("Moderators of the forum stop a member in one topic, with a reason", async () => {
  const path = `/topic/${t}/stops`, v = { name: "ben", days: "7", reason: "You said it eleven times." };
  for (const [x, want] of [[guest, 303], [b.Anna, 403], [b.Elsewhere, 403]] as const) { assert.equal((await x.get(path)).status, want); assert.equal((await x.post(path, v)).status, want); }
  assert.equal(S.stopsIn(t).length, 0);
  for (const bad of [{ ...v, reason: "" }, { ...v, name: "Nobody" }, { ...v, name: "Mod" }, { ...v, name: "Boss" }, { ...v, days: "5" }]) assert.equal((await b.Mod.post(path, bad)).status, 422);
  assert.match((await b.Mod.get(`${path}?member=${uid("Ben")}`)).text, /value="Ben"/);
  assert.equal((await b.Mod.post(path, v)).status, 303);
  assert.equal(last().kind, "reply"); assert.equal(last().topic_id, t);
  assert.equal(db.value("SELECT COUNT(*) FROM mod_log WHERE action = 'Replies stopped' AND forum_id = ?", open), 1);
  assert.match(db.value("SELECT body FROM mail_queue WHERE recipient = 'Ben@x.example' COLLATE NOCASE ORDER BY id DESC LIMIT 1"), /Endless argument[\s\S]*eleven times[\s\S]*\/objection\//);
});

test("It holds everywhere, and the member learns why", async () => {
  const page = (await b.Ben.get(`/topic/${t}`)).text;
  assert.match(page, /You can&#39;t reply in this topic until/); assert.match(page, /You said it eleven times\./); assert.match(page, new RegExp(`/decision/${last().id}`)); assert.doesNotMatch(page, /action="\/topic\/\d+\/reply"/);
  const r = await b.Ben.post(`/topic/${t}/reply`, { body: "Once more" }); assert.equal(r.status, 403); assert.match(r.text, /eleven times/);
  const api = await new Browser().send("POST", `/api/v1/topics/${t}/posts`, Buffer.from(JSON.stringify({ text: "Once more" })), { authorization: `Bearer ${key}` }); assert.equal(api.status, 403); assert.match(JSON.parse(api.text).error, /eleven times/);
  assert.match((await b.Ben.get("/notifications")).text, /Endless argument/); assert.match((await b.Ben.get(`/decision/${last().id}`)).text, new RegExp(`/topic/${t}-`));
  // The team sees it, others don't
  assert.match((await b.Mod.get(`/topic/${t}`)).text, /Ben can&#39;t reply in this topic/);
  for (const x of [guest, b.Anna, b.Elsewhere, b.Ben]) assert.doesNotMatch((await x.get(`/topic/${t}`)).text, /Ben can&#39;t reply/);
  // Elsewhere nothing changed
  const x = F.createTopic(open, uid("Anna"), "Another one", "Text"); assert.equal((await b.Ben.post(`/topic/${x}/reply`, { body: "Hello" })).status, 303);
  assert.equal((await b.Anna.post(`/topic/${t}/reply`, { body: "Fine" })).status, 303);
});

test("A stop goes along when posts move, and ends with an accepted objection", async () => {
  const to = F.createTopic(open, uid("Anna"), "Merged into this", "Text"), p = F.createReply(topic(t), uid("Anna"), "Off topic");
  const split = F.movePosts(topic(t), [p], { title: "Split off", forumId: open }); assert.ok(S.stopOf(uid("Ben"), split));
  F.mergeTopics(topic(t), topic(to)); assert.ok(S.stopOf(uid("Ben"), to));
  await b.Ben.post(`/decision/${last().id}`, { text: "It was only ten times" });
  assert.doesNotMatch((await b.Elsewhere.get("/mod")).text, /only ten times/); assert.match((await b.Mod.get("/mod")).text, /only ten times/);
  assert.equal((await b.Elsewhere.post(`/mod/objection/${last().id}`, { answer: "Ok", action: "withdraw" })).status, 404);
  assert.equal((await b.Mod.post(`/mod/objection/${last().id}`, { answer: "Ok", action: "withdraw" })).status, 303);
  assert.equal(S.stopOf(uid("Ben"), to), undefined); assert.equal(S.stopOf(uid("Ben"), split), undefined);
  t = to;
});

test("It ends by itself or when somebody lifts it", async () => {
  const stop = (days: string) => b.Mod.post(`/topic/${t}/stops`, { name: "Ben", days, reason: "Again" });
  await stop("1"); await stop("0"); assert.equal(S.stopsIn(t).length, 1, "the new one replaces the old one"); assert.equal(S.stopOf(uid("Ben"), t)!.ends_at, null);
  assert.equal((await b.Ben.post(`/topic/${t}/stops/${uid("Ben")}/lift`)).status, 403);
  assert.equal((await b.Mod.post(`/topic/${t}/stops/${uid("Ben")}/lift`)).status, 303);
  assert.equal((await b.Ben.post(`/topic/${t}/reply`, { body: "Thanks" })).status, 303); assert.ok(last().withdrawn_at);
  await stop("1"); db.run("UPDATE topic_stops SET ends_at = 5"); assert.equal(S.stopOf(uid("Ben"), t), undefined); S.cleanUp(); assert.equal(db.value("SELECT COUNT(*) FROM topic_stops"), 0);
  await stop("3");
  assert.equal((exportUser(user("Ben")) as any).decisions.at(-1).topic_id, t);
  const id = uid("Ben"); await deleteUser(user("Ben"), false); assert.equal(db.value("SELECT COUNT(*) FROM topic_stops WHERE user_id = ?", id), 0);
});
