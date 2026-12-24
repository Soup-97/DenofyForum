import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { Browser, listen } from "./browser.ts";
import { FakeSmtp } from "./smtp-server.ts";

const smtp = new FakeSmtp();
await smtp.start();
Object.assign(process.env, { FORUM_DB: ":memory:", SMTP_URL: `smtp://127.0.0.1:${smtp.port}`, MAIL_FROM: "forum@forum.example", BASE_URL: "http://forum.example" });
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const { flush, format } = await import("../src/mail.ts");
const { queueDigests } = await import("../src/mails.ts");

const PW = "a-long-test-password", MIN = 60_000;
const guest = new Browser(), admin = new Browser(), anna = new Browser(), ben = new Browser();
const uid = (n: string) => db.value("SELECT id FROM users WHERE username = ?", n) as number;
/** Delivers everything queued and returns the mails that arrived. */
async function mails() { smtp.inbox = []; await flush(); return smtp.inbox; }
async function digests(later = 5 * MIN) { queueDigests(Date.now() + later); return mails(); }
const pathIn = (text: string, kind: string) => new RegExp(`http://forum\\.example(/${kind}/[\\w-]+)`).exec(text)![1];
let forum = 0;

before(() => listen(server));
after(() => { server.close(); server.closeAllConnections(); smtp.server.close(); });

async function join(b: Browser, name: string) {
  await b.post("/register", { username: name, email: `${name.toLowerCase()}@mail.example`, password: PW });
  const [m] = await mails();
  return m;
}
const topic = async (b: Browser, title: string, body = "x") => (await b.post("/new-topic", { forum: String(forum), title, body }));

test("Confirming the address unlocks posting", async () => {
  await admin.post("/setup", { username: "Boss", email: "boss@mail.example", password: PW });
  assert.equal((await mails())[0].to, "boss@mail.example");
  const names = ["view", "topic", "reply"].map((r) => [`r-2-${r}`, "on"]);
  await admin.post("/admin/forums/new", { type: "forum", title: "Open", "r-1-view": "on", ...Object.fromEntries(names) });
  forum = db.value("SELECT id FROM nodes");
  assert.equal((await topic(admin, "Admins are not locked out")).status, 303);

  const m = await join(anna, "Anna");
  assert.equal(m.to, "anna@mail.example");
  assert.match(m.subject, /Confirm your email/);
  assert.equal((await topic(anna, "Too early")).status, 403);
  assert.equal((await anna.post("/post/1/react", { type: "thanks" })).status, 403);
  assert.equal((await anna.post("/messages/new", { to: "Boss", title: "Hello", body: "x" })).status, 403);
  assert.match((await anna.get("/")).text, /Confirm your email address to start posting/);

  const path = pathIn(m.text, "confirm");
  assert.equal((await guest.get(path)).status, 200);
  assert.equal((await topic(anna, "Opening the link alone is not enough")).status, 403);
  assert.equal((await guest.post(path)).status, 303);
  assert.equal((await guest.post(path)).status, 404);
  assert.equal((await topic(anna, "Now it works")).status, 303);
  assert.doesNotMatch((await anna.get("/")).text, /Confirm your email/);
});

test("Resetting a password yourself", async () => {
  const known = await guest.post("/forgot", { name: "ANNA@mail.example" });
  const [m] = await mails();
  const unknown = await guest.post("/forgot", { name: "nobody@mail.example" });
  assert.equal((await mails()).length, 0);
  assert.deepEqual([known.status, known.location, known.headers["set-cookie"]], [unknown.status, unknown.location, unknown.headers["set-cookie"]]);

  assert.equal(m.to, "anna@mail.example");
  const path = pathIn(m.text, "reset");
  assert.equal((await guest.post(path, { password: "a-brand-new-password" })).status, 303);
  assert.equal((await guest.get(path)).status, 404);
  assert.match((await mails())[0].subject, /was changed/);
  assert.equal((await anna.get("/account")).status, 303);
  assert.equal((await anna.post("/login", { name: "Anna", password: "a-brand-new-password" })).status, 303);

  for (let i = 0; i < 5; i++) await guest.post("/forgot", { name: "Anna" });
  assert.equal((await mails()).length, 2); // three per hour and account, one was used above
});

test("Links never use the address from the request", async () => {
  const evil = "evil.example";
  await new Browser().post("/forgot", { name: "Boss" }, { host: evil, origin: `http://${evil}` });
  const [m] = await mails();
  assert.doesNotMatch(m.raw + m.text, /evil/);
});

test("Changing the address needs the password and a confirmation", async () => {
  assert.equal((await anna.post("/account/email", { email: "new@mail.example", current: "wrong" })).status, 422);
  assert.equal((await anna.post("/account/email", { email: "boss@mail.example", current: "a-brand-new-password" })).status, 422);
  for (const bad of ["a@b.example>,<c@d.example", "a b@c.example", "a@b", "a@b.example\r\nBcc: x@y.example"]) {
    assert.equal((await anna.post("/account/email", { email: bad, current: "a-brand-new-password" })).status, 422, bad);
  }
  await anna.post("/account/email", { email: "new@mail.example", current: "a-brand-new-password" });
  const [m] = await mails();
  assert.equal(m.to, "new@mail.example");
  assert.equal(db.value("SELECT email FROM users WHERE id = ?", uid("Anna")), "anna@mail.example");
  await guest.post(pathIn(m.text, "confirm"));
  assert.equal(db.value("SELECT email FROM users WHERE id = ?", uid("Anna")), "new@mail.example");
  assert.equal((await mails())[0].to, "anna@mail.example"); // warning to the old address
});

test("Notifications: bundled, only once, only if unread, without the text", async () => {
  await guest.post(pathIn((await join(ben, "Ben")).text, "confirm"));
  const t = Number(/topic\/(\d+)/.exec((await topic(anna, "Käse & <Brot>")).location)![1]);
  await ben.post(`/topic/${t}/reply`, { body: "secret detail" });
  await ben.post("/messages/new", { to: "Anna", title: "Private question", body: "secret message" });
  assert.equal((await digests(0)).length, 0); // too fresh
  const [m, ...rest] = await digests();
  assert.equal(rest.length, 0);
  assert.equal(m.to, "new@mail.example");
  assert.match(m.subject, /2 new notifications/);
  assert.match(m.text, /Ben replied in Käse & <Brot>/);
  assert.match(m.text, /Ben sent you a message: Private question/);
  assert.doesNotMatch(m.text, /secret/);
  assert.equal((await digests()).length, 0);

  await ben.post(`/topic/${t}/reply`, { body: "@Boss look" });
  await admin.get(`/topic/${t}`); // already read on the site
  assert.equal((await digests()).length, 0);
});

test("Hidden topics are never mailed", async () => {
  await guest.post(pathIn((await (async () => { await admin.post("/account/confirm"); return (await mails())[0]; })()).text, "confirm"));
  const t = Number(/topic\/(\d+)/.exec((await topic(ben, "Will be deleted", "Hi @Boss")).location)![1]);
  await admin.post(`/topic/${t}/moderate`, { action: "delete", reason: "Off topic" });
  assert.equal((await digests()).filter((m) => m.to === "boss@mail.example").length, 0);
});

test("Turning emails off, with one click and without logging in", async () => {
  await ben.post("/new-topic", { forum: String(forum), title: "For Anna", body: "@Anna" });
  const [m] = await digests();
  assert.equal(m.subject, "Ben mentioned you in For Anna");
  const path = /List-Unsubscribe: <http:\/\/forum\.example(.*?)>/.exec(m.raw)![1];
  assert.match(m.raw, /List-Unsubscribe-Post: List-Unsubscribe=One-Click/);
  assert.equal((await guest.get(path)).status, 200);
  assert.equal(db.value("SELECT mail_mentions FROM users WHERE id = ?", uid("Anna")), 1);
  // Mail programs send neither Origin nor cookies
  assert.equal((await new Browser().post(path, { "List-Unsubscribe": "One-Click" }, { origin: "https://mail.example" })).status, 303);
  assert.equal((await guest.post("/unsubscribe/undefined", {})).status, 404);
  assert.equal((await guest.post("/logout", {}, { origin: "https://mail.example" })).status, 403);
  await ben.post("/new-topic", { forum: String(forum), title: "Again", body: "@Anna" });
  assert.equal((await digests()).length, 0);
  await anna.post("/account/notifications", { mentions: "on" });
  await ben.post("/new-topic", { forum: String(forum), title: "Once more", body: "@Anna" });
  assert.equal((await digests()).length, 1);
});

test("Retries temporary errors, drops permanent ones", async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    smtp.refuse = ["451 try later"];
    await admin.post(`/account/email`, { email: "boss2@mail.example", current: PW });
    assert.equal((await mails()).length, 0);
    assert.equal((await mails()).length, 0); // not again right away
    smtp.inbox = [];
    await flush(() => Date.now() + 2 * MIN);
    assert.equal(smtp.inbox.length, 1);
    smtp.refuse = ["550 no such user"];
    await admin.post(`/account/email`, { email: "boss3@mail.example", current: PW });
    await flush();
    assert.equal(db.value("SELECT COUNT(*) FROM mail_queue"), 0);
  } finally { console.error = quiet; }
});

test("Message format: no injected headers, long and non-ASCII subjects", () => {
  const raw = format({ to: "a@b.example", subject: "Grüße\r\nBcc: evil@x.example " + "ü".repeat(80), text: "x".repeat(500) });
  assert.doesNotMatch(raw, /^Bcc:/m);
  assert.ok(raw.split("\r\n").every((l) => l.length <= 78 || l.startsWith("Message-ID")));
});

test("Test mail and status are for administrators only", async () => {
  assert.equal((await anna.post("/admin/test-mail")).status, 403);
  smtp.inbox = [];
  assert.equal((await admin.post("/admin/test-mail")).status, 303);
  assert.equal(smtp.inbox.length, 1);
  assert.match((await admin.get("/admin/settings")).text, /Sent through <b>127\.0\.0\.1/);
});

test("Deleting an account also removes waiting mail", async () => {
  await guest.post("/forgot", { name: "Ben" });
  assert.equal(db.value("SELECT COUNT(*) FROM mail_queue"), 1);
  await ben.post("/account/delete", { confirm: PW });
  assert.equal(db.value("SELECT COUNT(*) FROM mail_queue"), 0);
});

test("Plain subjects stay readable, special names are encoded", async () => {
  assert.match(format({ to: "a@b.example", subject: "Ben: stone, or paper?", text: "" }), /^Subject: Ben: stone, or paper\?\r$/m);
  await admin.post("/admin", { name: "Evil <a@b.example>, x", tagline: "", accent: "green", registration: "1", approval: "0" });
  assert.match(format({ to: "a@b.example", subject: "x", text: "" }), /^From: =\?UTF-8\?B\?[^<,]*<forum@forum\.example>\r$/m);
});
