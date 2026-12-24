import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { Browser, listen } from "./browser.ts";
import { FakeSmtp } from "./smtp-server.ts";

const smtp = new FakeSmtp();
await smtp.start();
Object.assign(process.env, { FORUM_DB: ":memory:", SMTP_URL: `smtp://127.0.0.1:${smtp.port}`, MAIL_FROM: "forum@forum.example", BASE_URL: "http://forum.example", TRUST_PROXY: "1" });
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const { flush } = await import("../src/mail.ts");
const { cleanUp, postAt } = await import("../src/cases.ts");
const { PAGES } = await import("../src/pages.ts");

const PW = "a-long-test-password";
const guest = new Browser(), admin = new Browser(), mod = new Browser(), anna = new Browser(), ben = new Browser();
const uid = (n: string) => db.value("SELECT id FROM users WHERE username = ?", n) as number;
async function mails() { smtp.inbox = []; await flush(); return smtp.inbox; }
let ip = 1;
/** Every call from another address, unless the limits are what is being tested. */
const from = (n = ip++) => ({ "x-forwarded-for": `198.51.100.${n}` });
let forum = 0, hidden = 0;
async function newTopic(b: Browser, title: string, node = forum) {
  assert.equal((await b.post("/new-topic", { forum: String(node), title, body: "Some text" })).status, 303);
  return db.value("SELECT first_post_id FROM topics ORDER BY id DESC LIMIT 1") as number;
}
const report = { target: "http://forum.example/post/1", category: "privacy", text: "My address is in there", name: "Rita", email: "rita@mail.example", faith: "on" };

before(async () => {
  await listen(server);
  await admin.post("/setup", { username: "Boss", email: "boss@mail.example", password: PW });
  for (const [b, n] of [[mod, "Moni"], [anna, "Anna"], [ben, "Ben"]] as const) await b.post("/register", { username: n, email: `${n}@mail.example`, password: PW });
  db.run("UPDATE users SET email_verified_at = 1");
  await admin.post(`/admin/members/${uid("Moni")}/group`, { group: "3" });
  const on = Object.fromEntries(["2-view", "2-topic", "2-reply", "3-view", "3-topic", "3-reply", "3-moderate", "1-view"].map((r) => [`r-${r}`, "on"]));
  await admin.post("/admin/forums/new", { type: "forum", title: "Open", ...on });
  forum = db.value("SELECT id FROM nodes");
  await admin.post("/admin/forums/new", { type: "forum", title: "Bosses" });
  hidden = db.value("SELECT MAX(id) FROM nodes");
  await mails();
});
after(() => { server.close(); server.closeAllConnections(); smtp.server.close(); });

test("Pages: only administrators publish, never with gaps, and the footer follows", async () => {
  assert.equal((await anna.post("/admin/pages/imprint", { body: "x" })).status, 403);
  assert.equal((await admin.post("/admin/pages/constructor", { body: "x" })).status, 404);
  assert.equal((await guest.get("/imprint")).status, 404);
  assert.doesNotMatch((await guest.get("/")).text, /href="\/imprint"/);
  for (const slug of Object.keys(PAGES)) assert.equal((await admin.get(`/admin/pages/${slug}`)).status, 200);
  const r = await admin.post("/admin/pages/imprint", { body: PAGES.imprint.starter });
  assert.equal(r.status, 422);
  assert.match(r.text, /double brackets/);
  assert.equal((await admin.post("/admin/pages/imprint", { body: "## Provider\n\nJane <b>Doe</b>" })).status, 303);
  const page = (await guest.get("/imprint")).text;
  assert.match(page, /<h2>Provider<\/h2>/);
  assert.match(page, /&lt;b&gt;Doe/);
  assert.match((await guest.get("/")).text, /href="\/imprint"/);
  await admin.post("/admin/pages/imprint", { body: "" });
  assert.equal((await guest.get("/imprint")).status, 404);
});

test("Rules: consent at sign-up, and again after a change", async () => {
  await admin.post("/admin/pages/rules", { body: "Be kind" });
  const v = { username: "Carla", email: "carla@mail.example", password: PW };
  const carla = new Browser();
  assert.equal((await carla.post("/register", v)).status, 422);
  assert.equal((await carla.post("/register", { ...v, rules: "on" })).status, 303);
  assert.ok(db.value("SELECT rules_at FROM users WHERE username = 'Carla'"));
  assert.equal((await anna.post("/new-topic", { forum: String(forum), title: "Still fine", body: "x" })).status, 303);

  await new Promise((ok) => setTimeout(ok, 5));
  await admin.post("/admin/pages/rules", { body: "Be very kind", again: "on" });
  assert.equal((await anna.post("/new-topic", { forum: String(forum), title: "Not yet", body: "x" })).status, 403);
  assert.equal((await anna.post("/messages/new", { to: "Ben", title: "Hello", body: "x" })).location, "/rules");
  assert.match((await anna.get("/")).text, /rules have changed/);
  assert.match((await anna.get("/rules")).text, /action="\/rules\/agree"/);
  assert.equal((await admin.post("/new-topic", { forum: String(forum), title: "Boss may", body: "x" })).status, 303);
  assert.equal((await guest.post("/rules/agree")).location.startsWith("/login"), true);
  for (const b of [anna, ben, mod]) assert.equal((await b.post("/rules/agree")).status, 303);
  assert.equal((await anna.post("/new-topic", { forum: String(forum), title: "Allowed again", body: "x" })).status, 303);
});

test("Contact form reaches administrators only and is answered", async () => {
  await mails();
  assert.equal((await guest.post("/contact", { name: "Rita", email: "no address", text: "Hi" }, from())).status, 422);
  assert.equal((await guest.post("/contact", { name: "Rita", email: "rita@mail.example", text: "Hi", website: "x" }, from())).status, 422);
  const { location } = await guest.post("/contact", { name: "Rita", email: "rita@mail.example", text: "Hi <there>" }, from());
  assert.match((await guest.get(location)).text, /Hi &lt;there&gt;/);
  const waiting = await mails();
  assert.deepEqual(waiting.map((m) => m.to), ["boss@mail.example"]);
  assert.doesNotMatch((await mod.get("/mod")).text, /Contact form/);
  assert.match((await admin.get("/mod")).text, /Contact form/);
  const id = db.value("SELECT MAX(id) FROM cases");
  assert.equal((await mod.post(`/mod/case/${id}`, { answer: "x" })).status, 404);
  assert.equal((await admin.post(`/mod/case/${id}`, { answer: "Hello Rita" })).status, 303);
  assert.equal((await admin.post(`/mod/case/${id}`, { answer: "Twice" })).status, 404);
  assert.match((await guest.get(location)).text, /Hello Rita/);
  const [m] = await mails();
  assert.equal(m.to, "rita@mail.example");
  assert.match(m.text, /Hello Rita/);
  assert.equal((await guest.get("/case/unknown")).status, 404);
});

test("Report of illegal content: complete, confirmed, decided, answered", async () => {
  const post = await newTopic(ben, "Bad topic");
  const v = { ...report, target: `http://forum.example/post/${post}` };
  for (const missing of ["target", "category", "text", "name", "email", "faith"]) {
    const rest = Object.fromEntries(Object.entries(v).filter(([k]) => k !== missing));
    assert.equal((await guest.post("/report", rest, from())).status, 422, missing);
  }
  assert.match((await guest.get(`/report?post=${post}`)).text, new RegExp(`value="http://forum\\.example/post/${post}"`));
  const { location } = await guest.post("/report", v, from());
  const sent = await mails();
  const receipt = sent.find((m) => m.to === "rita@mail.example")!;
  assert.match(receipt.text, /we received your report/);
  assert.doesNotMatch(receipt.text, /My address/); // nothing the sender wrote goes to an unconfirmed address
  assert.match((await mod.get("/mod")).text, /My address is in there/);
  const id = db.value("SELECT MAX(id) FROM cases");
  assert.equal((await ben.post(`/mod/case/${id}`, { outcome: "kept", answer: "x" })).status, 403);
  assert.equal((await mod.post(`/mod/case/${id}`, { answer: "No decision" })).status, 422);
  assert.equal((await mod.post(`/mod/case/${id}`, { outcome: "removed", answer: "Gone" })).status, 422); // still online
  await mod.post(`/topic/${db.value("SELECT topic_id FROM posts WHERE id = ?", post)}/moderate`, { action: "delete", reason: "Private data" });
  await mails();
  assert.equal((await mod.post(`/mod/case/${id}`, { outcome: "removed", answer: "Thanks, it is gone" })).status, 303);
  assert.match((await guest.get(location)).text, /The content was removed[\s\S]*Thanks, it is gone/);
  assert.match((await mails())[0].text, /content was removed[\s\S]*authority or a court/);
});

test("Reports: anonymous where the law allows it, and only for those who may see the place", async () => {
  const before = (await mails()).length;
  assert.equal(before, 0);
  const secret = await newTopic(admin, "Secret", hidden);
  const r = await anna.post("/report", { target: `/post/${secret}`, category: "child", text: "x", faith: "on" }, from());
  assert.equal(r.status, 303);
  assert.equal(db.value("SELECT user_id FROM cases ORDER BY id DESC LIMIT 1"), null);
  assert.doesNotMatch((await anna.get(r.location)).text, /Secret|Some text/);
  // Moderators don't learn about it if they can't moderate there
  db.run("INSERT OR REPLACE INTO permissions VALUES (?, 3, 0, 0, 0, 0)", hidden);
  assert.doesNotMatch((await mod.get("/mod")).text, new RegExp(`/post/${secret}`));
  assert.match((await admin.get("/mod")).text, new RegExp(`/post/${secret}`));
  assert.equal(postAt("http://forum.example/topic/999999"), null);
  assert.equal(postAt("see http://forum.example/topic/1-x?page=2#p1"), 1);
});

test("Forms are limited per connection and per address", async () => {
  const same = from();
  const send = (n: number, email = `p${n}@mail.example`, h = same) => guest.post("/contact", { name: "x", email, text: "x" }, h);
  for (let i = 0; i < 5; i++) assert.equal((await send(i)).status, 303);
  assert.equal((await send(6)).status, 429);
  for (let i = 0; i < 3; i++) assert.equal((await send(i, "victim@mail.example", from())).status, 303);
  assert.equal((await send(9, "Victim@mail.example", from())).status, 429);
});

test("Members learn what came of their reports", async () => {
  const p = await newTopic(ben, "Reported twice");
  await anna.post(`/post/${p}/report`, { reason: "Rude" });
  const r = db.value("SELECT MAX(id) FROM reports");
  assert.doesNotMatch((await anna.get("/notifications")).text, /Your reports/);
  await mod.post(`/mod/report/${r}`, { note: "This is satire" });
  assert.match((await anna.get("/notifications")).text, /left the post online[\s\S]*This is satire/);
  assert.match((await anna.get("/")).text, /Notifications, 1 unread/);
  await anna.post("/notifications/read");
  assert.match((await anna.get("/")).text, /Notifications, 0 unread/);
  await anna.post(`/post/${p}/report`, { reason: "Look again" });
  await mod.post(`/topic/${db.value("SELECT topic_id FROM posts WHERE id = ?", p)}/moderate`, { action: "delete", reason: "Second look" });
  assert.match((await anna.get("/notifications")).text, /The post you reported was removed/);
  assert.doesNotMatch((await ben.get("/notifications")).text, /Your reports/);
});

test("Export, deletion and expiry cover messages and reports", async () => {
  await anna.post("/contact", { name: "Anna A", email: "anna@mail.example", text: "Private question" }, from());
  await anna.post("/report", { ...report, name: "Anna A" }, from());
  assert.match((await anna.get("/account/data")).text, /Private question/);
  await anna.post("/account/delete", { confirm: PW });
  assert.equal(db.value("SELECT COUNT(*) FROM cases WHERE name = 'Anna A' OR text = 'Private question'"), 0);
  const all = db.value("SELECT COUNT(*) FROM cases");
  assert.equal(cleanUp().changes, 0);
  assert.equal(cleanUp(Date.now() + 366 * 86400_000).changes, db.value("SELECT ? - COUNT(*) FROM cases", all));
  assert.ok(db.value("SELECT COUNT(*) FROM cases WHERE answered_at IS NULL") > 0); // open ones stay
});
