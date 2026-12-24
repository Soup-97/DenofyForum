/** Messages to many members, and consent to news by email. */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { Browser, listen } from "./browser.ts";

process.env.FORUM_DB = ":memory:"; process.env.MAIL_DIR = "unused"; // emails stay in the queue
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const F = await import("../src/forum.ts");
const L = await import("../src/mailings.ts");
const { queueDigests } = await import("../src/mails.ts");
const { signups } = await import("../src/auth.ts");
const { saveSettings } = await import("../src/settings.ts");
const { exportUser, deleteUser } = await import("../src/privacy.ts");

const PW = "a-long-test-password", names = ["Mod", "Anna", "Ben", "Cleo"] as const, DAY = 86400_000;
const guest = new Browser(), admin = new Browser(), b = Object.fromEntries(names.map((n) => [n, new Browser()])) as Record<(typeof names)[number], Browser>;
const user = (n: string) => db.get("SELECT * FROM users WHERE username = ?", n)!, uid = (n: string) => user(n).id as number;
const queue = () => db.all("SELECT * FROM mail_queue ORDER BY id"), clear = () => db.run("DELETE FROM mail_queue");
const news = { way: "email", kind: "news", title: "Summer party", body: "Dear {name},\n\ncome to the **party**: [the plan](https://x.example/plan)\n\n- food\n- music" };
const make = async (x: Record<string, string>) => { const r = await admin.post("/admin/mailings/new", x); assert.equal(r.status, 303, r.text); return Number(/\d+$/.exec(r.location)![0]); };
const all = (id: number) => { for (let i = 0, t = Date.now(); i < 200 && L.mailing(id)!.state === "sending"; i++) L.sendDue(t += 3600_000); };

before(async () => {
  await listen(server);
  await admin.post("/setup", { username: "Boss", email: "boss@x.example", password: PW });
  for (const n of names) { await b[n].post("/register", { username: n, email: `${n}@x.example`, password: PW }); signups.clear("127.0.0.1"); }
  db.run("UPDATE users SET email_verified_at = 1 WHERE username <> 'Cleo'"); db.run("UPDATE users SET group_id = 3 WHERE username = 'Mod'"); clear();
});
after(() => { server.close(); server.closeAllConnections(); });

test("Only administrators", async () => {
  for (const [x, want] of [[guest, 303], [b.Anna, 403], [b.Mod, 403]] as const) for (const path of ["/admin/mailings", "/admin/mailings/new"]) assert.equal((await x.get(path)).status, want, path);
  const id = await make(news);
  for (const x of [b.Anna, b.Mod]) for (const p of ["send", "test", "stop", "resume", "delete", "edit"]) assert.equal((await x.post(`/admin/mailings/${id}/${p}`, news)).status, 403);
  assert.equal((await b.Mod.post("/admin/mailings/settings", { news: "on", rate: "5" })).status, 403);
  await admin.post(`/admin/mailings/${id}/delete`); assert.equal(L.mailing(id), undefined);
});

test("Consent: nobody has it, it is asked for, and the time is kept", async () => {
  assert.equal(db.value("SELECT COUNT(*) FROM users WHERE news_at IS NOT NULL"), 0);
  assert.doesNotMatch((await guest.get("/register")).text, /name="news"/, "not offered until an administrator wants it");
  await b.Anna.post("/account/news", { news: "on" }); assert.equal(user("Anna").news_at, null);
  await admin.post("/admin/mailings/settings", { news: "on", rate: "600" });
  assert.match((await guest.get("/register")).text, /name="news">/, "and never ticked beforehand");
  const dora = new Browser(), emil = new Browser();
  await dora.post("/register", { username: "Dora", email: "dora@x.example", password: PW, news: "on" }); signups.clear("127.0.0.1"); await emil.post("/register", { username: "Emil", email: "emil@x.example", password: PW }); signups.clear("127.0.0.1");
  assert.ok(user("Dora").news_at > Date.now() - 60_000); assert.equal(user("Emil").news_at, null);
  await b.Anna.post("/account/news", { news: "on" }); const since = user("Anna").news_at; assert.ok(since);
  await b.Anna.post("/account/news", { news: "on" }); assert.equal(user("Anna").news_at, since, "the first time counts");
  assert.equal((exportUser(user("Anna")) as any).news_by_email_since, new Date(since).toISOString());
  db.run("UPDATE users SET deleted_at = 1 WHERE username IN ('Dora', 'Emil')"); clear();
});

test("News by email only reach those who agreed and confirmed, with one click to unsubscribe", async () => {
  await b.Ben.post("/account/news", { news: "on" }); await b.Cleo.post("/account/news", { news: "on" }); // Cleo never confirmed the address
  const id = await make(news), page = (await admin.get(`/admin/mailings/${id}`)).text;
  assert.match(page, /<b>2<\/b> members get this/); assert.match(page, /1 without a confirmed email/); assert.match(page, /1 who didn&#39;t agree/); assert.match(page, /the plan \(https:\/\/x\.example\/plan\)/);
  assert.equal(queue().length, 0, "a preview sends nothing");
  await admin.post(`/admin/mailings/${id}/test`); assert.deepEqual(queue().map((m) => [m.recipient, m.subject]), [["boss@x.example", "Test: Summer party"]]); clear();
  await admin.post(`/admin/mailings/${id}/send`); assert.equal((await admin.post(`/admin/mailings/${id}/send`)).status, 409); assert.equal((await admin.post(`/admin/mailings/${id}/edit`, news)).status, 409);
  all(id);
  const list = queue(); assert.deepEqual(list.map((m) => m.recipient).sort(), ["anna@x.example", "ben@x.example"]);
  const m = list.find((x) => x.recipient === "ben@x.example")!;
  assert.match(m.body, /^Hello Ben,\n\nDear Ben,\n\ncome to the party: the plan \(https:\/\/x\.example\/plan\)\n\n- food\n- music\n/); assert.match(m.unsubscribe, /\/unsubscribe\/[\w-]+\/news$/); assert.ok(m.body.includes(m.unsubscribe));
  // One click from the mail program, without cookies and from elsewhere
  const path = new URL(m.unsubscribe).pathname; assert.equal((await new Browser().get(path)).status, 200); assert.ok(user("Ben").news_at, "looking is not unsubscribing");
  const r = await new Browser().send("POST", path, { "List-Unsubscribe": "One-Click" }, { origin: "https://mail.example" }); assert.equal(r.status, 303);
  assert.equal(user("Ben").news_at, null); assert.equal(user("Ben").mail_replies, 1, "other emails stay");
  assert.equal((await new Browser().post("/unsubscribe/wrong-token-that-is-long-enough/news")).status, 404); clear();
});

test("Important notices reach everybody with an address and say why", async () => {
  const id = await make({ ...news, kind: "notice", title: "We move" }); await admin.post(`/admin/mailings/${id}/send`); all(id);
  assert.deepEqual(queue().map((m) => m.recipient).sort(), ["anna@x.example", "ben@x.example", "mod@x.example"]);
  for (const m of queue()) { assert.equal(m.unsubscribe, ""); assert.match(m.body, /because you have an account/); }
  assert.equal((await admin.post("/admin/mailings/new", { ...news, kind: "" })).status, 422, "one has to choose"); clear();
});

test("Consent withdrawn after the start still counts", async () => {
  await b.Ben.post("/account/news", { news: "on" });
  const id = await make(news); await admin.post(`/admin/mailings/${id}/send`); await b.Ben.post("/account/news", {});
  all(id); assert.deepEqual(queue().map((m) => m.recipient), ["anna@x.example"]); assert.deepEqual(L.progress(id), { waiting: 0, sent: 1, left: 1 });
  await b.Ben.post("/account/news", { news: "on" }); const { unsubscribe } = await import("../src/mails.ts"); unsubscribe(uid("Ben")); assert.equal(user("Ben").news_at, null, "turning all emails off includes news"); clear();
});

test("Choosing members", () => {
  const n = (x: object, way = "message") => L.count({ way, kind: "notice", by_id: uid("Boss"), filter: JSON.stringify(x) }).get;
  assert.equal(n({}), 4);
  assert.equal(n({ groups: [3] }), 1); assert.equal(n({ groups: [2] }), 3); assert.equal(n({ groups: [2, 3] }), 4);
  db.run("INSERT INTO groups (id, name) VALUES (9, 'Friends')"); db.run("INSERT INTO user_groups (user_id, group_id, created_at) VALUES (?, 9, 1)", uid("Ben")); assert.equal(n({ groups: [9] }), 1, "further groups count");
  db.run("UPDATE users SET last_seen_at = ?, created_at = ?, post_count = 7 WHERE username = 'Ben'", Date.now() - 100 * DAY, Date.now() - 400 * DAY);
  assert.deepEqual([n({ seenIn: 30 }), n({ notSeen: 30 }), n({ joinedIn: 30 }), n({ memberFor: 365 }), n({ minPosts: 5 }), n({ maxPosts: 0 }), n({ maxPosts: 0, minPosts: 5 })], [3, 1, 3, 1, 1, 3, 0]);
  assert.equal(n({ groups: ["1) OR (1=1"] }), 0, "nothing from outside gets into the SQL");
  db.run("UPDATE users SET banned_at = 1 WHERE username = 'Ben'"); assert.equal(n({}), 3); db.run("UPDATE users SET banned_until = 5 WHERE username = 'Ben'"); assert.equal(n({}), 4); db.run("UPDATE users SET banned_at = NULL, banned_until = NULL");
});

test("Private messages: one conversation each, and a tidy inbox for the sender", async () => {
  const id = await make({ way: "message", kind: "news", title: "Hello {name}", body: "Nice to **have** you, {name}." }); await admin.post(`/admin/mailings/${id}/send`); all(id);
  assert.equal(L.mailing(id)!.state, "done");
  const inbox = (await b.Anna.get("/messages")).text; assert.match(inbox, /Hello Anna/); assert.doesNotMatch(inbox, /Ben|Cleo/);
  assert.doesNotMatch((await admin.get("/messages")).text, /Hello Anna/); assert.equal(F.unreadConversations(uid("Boss")), 0);
  const x = db.value("SELECT c.id FROM conversations c JOIN conversation_members m ON m.conversation_id = c.id WHERE c.mailing_id = ? AND m.user_id = ?", id, uid("Anna"));
  await b.Anna.post(`/messages/${x}`, { body: "Thank you!" }); const boss = (await admin.get("/messages")).text; assert.match(boss, /Hello Anna/); assert.doesNotMatch(boss, /Hello Ben/); assert.equal(F.unreadConversations(uid("Boss")), 1);
  // News don't sneak into the mailbox of those who didn't agree
  clear(); queueDigests(Date.now() + 600_000); assert.ok(!queue().some((m) => /ben@/.test(m.recipient) && /Hello Ben,?[\s\S]*Boss/.test(m.body.slice(10))), JSON.stringify(queue().map((m) => m.body))); clear();
});

test("Batches, a restart in between, stopping and going on", async () => {
  db.tx(() => { for (let i = 0; i < 90; i++) db.run("INSERT INTO users (username, username_key, email, pass_hash, group_id, created_at, last_seen_at, email_verified_at, news_at) VALUES (?1, ?1, ?1 || '@x.example', 'x', 2, 1, 1, 1, 1)", `many${i}`); });
  const id = await make(news); await admin.post(`/admin/mailings/${id}/send`);
  const t = Date.now() + 100 * 3600_000; saveSettings({ mailingRate: "600" });
  L.sendDue(t); assert.equal(queue().length, 10, "a tenth of an hour's worth per minute"); L.sendDue(t + 5000); assert.equal(queue().length, 10, "not faster than allowed");
  L.sendDue(t + 61_000); L.sendDue(t + 122_000); assert.equal(queue().length, 30); L.sendDue(t + 183_000); assert.equal(queue().length, 30, "waits while others are in the queue");
  clear(); await admin.post(`/admin/mailings/${id}/stop`); L.sendDue(t + 3600_000); assert.equal(queue().length, 0);
  assert.match((await admin.get(`/admin/mailings/${id}`)).text, /30 of 91 sent/);
  // What is written down decides, not what this process remembers: nobody twice, nobody forgotten
  await admin.post(`/admin/mailings/${id}/resume`); const got: string[] = [];
  for (let i = 0; i < 20; i++) { L.sendDue(t + (i + 2) * 3600_000); got.push(...queue().map((m) => m.recipient)); clear(); }
  assert.equal(got.length, 61); assert.equal(new Set(got).size, 61); assert.equal(L.progress(id).sent, 91); assert.equal(L.mailing(id)!.state, "done");
  assert.equal((await admin.post(`/admin/mailings/${id}/resume`)).status, 409);
});

test("If handing over fails, the member is not counted as reached", async () => {
  const id = await make({ ...news, way: "message", kind: "notice" }); await admin.post(`/admin/mailings/${id}/send`);
  db.exec("CREATE TEMP TRIGGER broken BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  assert.throws(() => L.sendDue()); assert.equal(L.progress(id).sent, 0); assert.equal(db.value("SELECT COUNT(*) FROM conversations WHERE mailing_id = ?", id), 0);
  db.exec("DROP TRIGGER broken"); all(id); assert.equal(L.progress(id).waiting, 0);
});

test("Export and deletion", async () => {
  assert.ok((exportUser(user("Anna")) as any).messages_to_many.some((m: any) => m.title === "Summer party" && m.sent_at));
  const id = uid("Anna"); await deleteUser(user("Anna"), false);
  assert.equal(db.value("SELECT COUNT(*) FROM mailing_people WHERE user_id = ?", id), 0); assert.equal(db.value("SELECT news_at FROM users WHERE id = ?", id), null);
});
