import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { Browser, listen } from "./browser.ts";
import { FakeSmtp } from "./smtp-server.ts";

const smtp = new FakeSmtp();
await smtp.start();
Object.assign(process.env, { FORUM_DB: ":memory:", SMTP_URL: `smtp://127.0.0.1:${smtp.port}`, MAIL_FROM: "forum@forum.example", BASE_URL: "http://forum.example" });
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const { flush } = await import("../src/mail.ts");
const { base32, codeAt, matchStep, stepAt, unbase32 } = await import("../src/totp.ts");
const { deviceName, login, setupCode } = await import("../src/auth.ts");

const PW = "a-long-test-password";
const guest = new Browser(), admin = new Browser(), mod = new Browser(), anna = new Browser(), ben = new Browser();
const uid = (n: string) => db.value("SELECT id FROM users WHERE username = ?", n) as number;
const secretOf = (n: string) => db.value("SELECT totp_secret FROM users WHERE username = ?", n) as string;
/** A valid code, as if the last one had been used long ago. */
const code = (n: string) => { db.run("UPDATE users SET totp_step = 0 WHERE username = ?", n); return codeAt(secretOf(n), stepAt(Date.now())); };
async function mails() { smtp.inbox = []; await flush(); return smtp.inbox; }
const objection = (text: string) => /http:\/\/forum\.example(\/objection\/[\w-]+)/.exec(text)![1];
const logIn = (b: Browser, name: string) => b.post("/login", { name, password: PW });
let forum = 0;
async function newTopic(b: Browser, title: string, body = "Text") {
  const r = await b.post("/new-topic", { forum: String(forum), title, body });
  assert.equal(r.status, 303, r.text.slice(0, 200));
  return db.value("SELECT MAX(id) FROM topics") as number;
}
const firstPost = (t: number) => db.value("SELECT first_post_id FROM topics WHERE id = ?", t) as number;
async function reply(b: Browser, t: number, body: string) {
  const r = await b.post(`/topic/${t}/reply`, { body });
  assert.equal(r.status, 303, r.text.slice(0, 200));
  return db.value("SELECT MAX(id) FROM posts") as number;
}
const settings = { name: "Forum", tagline: "", accent: "green", registration: "1", approval: "0", holdLinks: "3", staff2fa: "0" };

before(async () => {
  await listen(server);
  // Whoever finds a new forum first must not get it
  assert.match((await guest.get(`/setup?code=${setupCode}`)).text, new RegExp(`value="${setupCode}"`));
  assert.doesNotMatch((await guest.get("/setup")).text, new RegExp(setupCode));
  for (const code of ["", "wrong"]) assert.equal((await guest.post("/setup", { username: "Thief", email: "thief@mail.example", password: PW, code })).status, 422);
  await admin.post("/setup", { username: "Boss", email: "boss@mail.example", password: PW });
  for (const [b, n] of [[mod, "Moni"], [anna, "Anna"], [ben, "Ben"]] as const) await b.post("/register", { username: n, email: `${n}@mail.example`, password: PW });
  db.run("UPDATE users SET email_verified_at = 1");
  await admin.post(`/admin/members/${uid("Moni")}/group`, { group: "3" });
  const on = Object.fromEntries(["2-view", "2-topic", "2-reply", "3-view", "3-topic", "3-reply", "3-moderate", "1-view"].map((r) => [`r-${r}`, "on"]));
  await admin.post("/admin/forums/new", { type: "forum", title: "Open", ...on });
  forum = db.value("SELECT id FROM nodes");
  await mails();
});
after(() => { server.close(); server.closeAllConnections(); smtp.server.close(); });

test("One-time codes match the examples in RFC 6238", () => {
  const secret = base32(Buffer.from("12345678901234567890"));
  assert.equal(unbase32(secret).toString(), "12345678901234567890");
  for (const [t, c] of [[59, "287082"], [1111111109, "081804"], [1234567890, "005924"], [2000000000, "279037"], [20000000000, "353130"]] as const) {
    assert.equal(codeAt(secret, stepAt(t * 1000)), c);
  }
  assert.ok(matchStep(secret, "287082", 59_000 + 30_000));
  assert.equal(matchStep(secret, "287082", 59_000 + 90_000), 0);
});

test("Setting up two-factor login needs the password and a valid code", async () => {
  assert.equal((await anna.post("/account/2fa/start", { current: "wrong" })).status, 422);
  assert.equal(secretOf("Anna"), null);
  assert.equal((await anna.post("/account/2fa/start", { current: PW })).location, "/account/2fa");
  assert.match((await anna.get("/account/2fa")).text, /<svg class="qr"/);
  // Not active yet
  assert.equal((await logIn(new Browser(), "Anna")).location, "/");
  assert.equal((await anna.post("/account/2fa/enable", { code: "000000" })).status, 422);
  const r = await anna.post("/account/2fa/enable", { code: code("Anna") });
  assert.equal(r.status, 200);
  assert.equal(r.text.match(/[A-Z2-7]{4}(?:-[A-Z2-7]{4}){3}/g)!.length, 10);
  assert.equal(db.value("SELECT COUNT(*) FROM sessions WHERE user_id = ?", uid("Anna")), 1); // others are logged out
  assert.ok((await mails()).some((m) => /turned on/.test(m.subject)));
});

test("Login asks for a code, and every code works only once", async () => {
  const b = new Browser();
  assert.match((await logIn(b, "Anna")).location, /^\/login\/code/);
  assert.equal((await b.get("/account")).status, 303); // the password alone is not enough
  const c = code("Anna");
  assert.equal((await b.post("/login/code", { code: c })).status, 303);
  assert.equal((await b.get("/account")).status, 200);
  const thief = new Browser();
  await logIn(thief, "Anna");
  assert.equal((await thief.post("/login/code", { code: c })).status, 422);
  assert.equal((await guest.post("/login/code", { code: code("Anna") })).location, "/login");
});

test("Recovery codes work once and wrong codes are limited", async () => {
  const r = await anna.post("/account/2fa/codes", { current: PW, code: code("Anna") });
  const [one] = r.text.match(/[A-Z2-7]{4}(?:-[A-Z2-7]{4}){3}/g)!;
  const b = new Browser();
  await logIn(b, "Anna");
  assert.equal((await b.post("/login/code", { code: one.toLowerCase().replaceAll("-", " ") })).status, 303);
  await logIn(b, "Anna");
  assert.equal((await b.post("/login/code", { code: one })).status, 422);
  await mails();
  for (let i = 0; i < 6; i++) await b.post("/login/code", { code: "123456" });
  assert.match((await b.post("/login/code", { code: code("Anna") })).text, /Too many wrong codes/);
  assert.ok((await mails()).some((m) => /Failed logins/.test(m.subject)));
});

test("Sensitive changes need password and code; an administrator can help", async () => {
  await admin.post(`/admin/members/${uid("Anna")}/2fa`);
  assert.equal(secretOf("Anna"), null);
  assert.equal((await ben.post(`/admin/members/${uid("Boss")}/2fa`)).status, 403);
  await ben.post("/account/2fa/start", { current: PW });
  await ben.post("/account/2fa/enable", { code: code("Ben") });
  assert.equal((await ben.post("/account/email", { email: "x@mail.example", current: PW })).status, 422);
  assert.equal((await ben.post("/account/password", { password: "another-long-password", current: PW })).status, 422);
  assert.equal((await ben.post("/account/delete", { confirm: PW })).status, 422);
  assert.equal((await ben.post("/account/2fa/off", { current: PW })).status, 422);
  assert.equal((await ben.post("/account/2fa/off", { current: PW, code: code("Ben") })).status, 303);
  assert.equal(db.value("SELECT totp_at FROM users WHERE username = 'Ben'"), null);
});

test("Mandatory two-factor login puts team rights on hold", async () => {
  assert.equal((await admin.post("/admin", { ...settings, staff2fa: "1" })).status, 422); // would lock itself out
  await admin.post("/account/2fa/start", { current: PW });
  await admin.post("/account/2fa/enable", { code: code("Boss") });
  assert.equal((await admin.post("/admin", { ...settings, staff2fa: "1" })).status, 303);
  const t = await newTopic(anna, "Moderate me");
  assert.equal((await mod.post(`/topic/${t}/moderate`, { action: "pin" })).status, 403);
  assert.equal((await mod.post(`/member/${uid("Ben")}/ban`, { days: "1", reason: "x" })).location, "/account/security");
  assert.match((await mod.get("/")).text, /rights are on hold/);
  await mod.post("/account/2fa/start", { current: PW });
  await mod.post("/account/2fa/enable", { code: code("Moni") });
  assert.equal((await mod.post(`/topic/${t}/moderate`, { action: "pin" })).status, 303);
  await admin.post("/admin", settings);
});

test("Devices: list, log out remotely, email about new ones", async () => {
  assert.equal(deviceName("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/140 Safari/537.36 Edg/140"), "Edge on Windows");
  await mails();
  const phone = new Browser();
  await logIn(phone, "Ben");
  assert.ok((await mails()).some((m) => /New login/.test(m.subject) && m.to === "ben@mail.example"));
  await phone.post("/logout");
  await logIn(phone, "Ben");
  assert.equal((await mails()).length, 0); // known by now
  const other = db.value("SELECT MAX(rowid) FROM sessions WHERE user_id = ?", uid("Ben"));
  assert.equal((await anna.post(`/account/sessions/${other}/end`)).status, 404);
  assert.equal((await ben.post(`/account/sessions/${other}/end`)).status, 303);
  assert.equal((await phone.get("/account")).status, 303);
  assert.equal((await ben.get("/account/security")).status, 200);
});

test("Removing a post needs a reason, the member learns it and can object", async () => {
  const t = await newTopic(anna, "Discussion");
  const p = await reply(ben, t, "Rude words");
  assert.equal((await mod.post(`/post/${p}/delete`)).status, 422);
  assert.equal((await anna.get(`/post/${p}/remove`)).status, 403);
  await mails();
  assert.equal((await mod.post(`/post/${p}/delete`, { reason: "Please stay polite" })).status, 303);
  const [m] = await mails();
  assert.match(m.text, /Please stay polite/);
  const d = db.value("SELECT MAX(id) FROM decisions") as number;
  assert.match((await ben.get("/notifications")).text, /Your post was removed/);
  assert.doesNotMatch((await ben.get(`/decision/${d}`)).text, /Moni|moderator\.0/); // no names
  assert.equal((await anna.get(`/decision/${d}`)).status, 404);
  assert.equal((await ben.post(`/decision/${d}`, { text: "It was a quote" })).status, 303);
  assert.equal((await ben.post(`/decision/${d}`, { text: "Again" })).status, 409);
  assert.match((await mod.get("/mod")).text, /It was a quote/);
  assert.equal((await ben.post(`/mod/objection/${d}`, { action: "withdraw", answer: "ok" })).status, 404);
  assert.equal((await mod.post(`/mod/objection/${d}`, { action: "withdraw", answer: "You are right" })).status, 303);
  assert.equal(db.value("SELECT deleted_at FROM posts WHERE id = ?", p), null);
  assert.match((await ben.get(`/decision/${d}`)).text, /You are right/);
});

test("Points lead to a ban, and withdrawing the warning lifts it", async () => {
  const type = db.value("SELECT id FROM warning_types WHERE points = 3") as number;
  assert.equal((await anna.post(`/member/${uid("Ben")}/warn`, { type: String(type), reason: "x" })).status, 403);
  assert.equal((await mod.post(`/member/${uid("Boss")}/warn`, { type: String(type), reason: "x" })).status, 403);
  assert.equal((await mod.post(`/member/${uid("Ben")}/warn`, { type: String(type), reason: "" })).status, 422);
  await mod.post(`/member/${uid("Ben")}/warn`, { type: String(type), reason: "First" });
  assert.equal((await ben.get("/account")).status, 200);
  await mails();
  await mod.post(`/member/${uid("Ben")}/warn`, { type: String(type), reason: "Second" }); // 6 points: 14 days
  const until = db.value("SELECT banned_until FROM users WHERE username = 'Ben'") as number;
  assert.ok(Math.abs(until - Date.now() - 14 * 86400_000) < 60_000);
  assert.equal((await ben.get("/account")).status, 303);
  assert.match((await logIn(ben, "Ben")).text, /\/objection\//);
  // Banned members object through the link in the email
  const warning = (await mails()).find((m) => /warning/.test(m.subject))!;
  const path = objection(warning.text);
  assert.equal((await guest.post(path, { text: "Not me" })).status, 303);
  const d = db.value("SELECT id FROM decisions WHERE objection = 'Not me'") as number;
  await mod.post(`/mod/objection/${d}`, { action: "withdraw", answer: "Sorry" });
  assert.equal((await logIn(ben, "Ben")).location, "/");
  // Expired points no longer count
  db.run("UPDATE decisions SET ends_at = 1 WHERE kind = 'warning'");
  await mod.post(`/member/${uid("Ben")}/warn`, { type: String(type), reason: "Third" });
  assert.equal((await ben.get("/account")).status, 200);
});

test("Blocking: no messages, no notifications, collapsed posts", async () => {
  assert.equal((await anna.post(`/member/${uid("Moni")}/block`, { on: "1" })).status, 403);
  await ben.post("/messages/new", { to: "Anna", title: "Before", body: "x" });
  const talk = db.value("SELECT MAX(id) FROM conversations") as number;
  assert.equal((await anna.post(`/member/${uid("Ben")}/block`, { on: "1" })).status, 303);
  assert.equal((await ben.post("/messages/new", { to: "Anna", title: "After", body: "x" })).status, 422);
  assert.equal((await ben.post(`/messages/${talk}`, { body: "x" })).status, 422);
  const count = () => db.value("SELECT COUNT(*) FROM notifications WHERE user_id = ?", uid("Anna")) as number;
  const before = count(), t = await newTopic(anna, "Quiet please");
  await reply(ben, t, "@Anna hello");
  assert.equal(count(), before);
  assert.match((await anna.get(`/topic/${t}`)).text, /whom you blocked/);
  assert.doesNotMatch((await mod.get(`/topic/${t}`)).text, /whom you blocked/);
  await anna.post(`/member/${uid("Ben")}/block`, { on: "0" });
  assert.equal((await ben.post(`/messages/${talk}`, { body: "x" })).status, 303);
});

test("Spam: question at sign-up, links from newcomers, clean-up in one step", async () => {
  const spammer = new Browser();
  await admin.post("/admin", { ...settings, signupQuestion: "Which tool cuts wood?", signupAnswer: "saw, a saw" });
  const v = { username: "Spammy", email: "spam@mail.example", password: PW };
  assert.equal((await spammer.post("/register", v)).status, 422);
  assert.equal((await spammer.post("/register", { ...v, answer: "A Saw" })).status, 303);
  db.run("UPDATE users SET email_verified_at = 1");
  const t = await newTopic(anna, "Target");
  const harmless = await reply(spammer, t, "Nice topic, see http://forum.example/topic/1");
  assert.equal(db.value("SELECT pending FROM posts WHERE id = ?", harmless), 0);
  const link = await reply(spammer, t, "Buy at www.pills.example");
  assert.equal(db.value("SELECT pending FROM posts WHERE id = ?", link), 1);
  assert.equal((await spammer.post(`/post/${harmless}/edit`, { body: "https://pills.example" })).status, 422);
  assert.match((await mod.get("/")).text, /Moderation \(\d+\)/);
  await spammer.post("/messages/new", { to: "Anna", title: "Offer", body: "Buy" });
  assert.equal((await anna.post(`/member/${uid("Spammy")}/spam`)).status, 403);
  assert.equal((await mod.post(`/member/${uid("Spammy")}/spam`)).status, 303);
  assert.equal(db.value("SELECT COUNT(*) FROM posts WHERE user_id = ? AND (deleted_at IS NULL OR pending = 1)", uid("Spammy")), 0);
  assert.doesNotMatch((await anna.get("/messages")).text, /Offer/);
  assert.equal((await spammer.get("/account")).status, 303);
  // Long-standing members are protected from this button
  db.run("UPDATE users SET created_at = 1 WHERE username = 'Ben'");
  assert.equal((await mod.post(`/member/${uid("Ben")}/spam`)).status, 403);
});

test("Export contains the new data and deletion removes it", async () => {
  const data = JSON.parse((await ben.get("/account/data")).text);
  assert.ok(data.decisions.length > 0 && data.devices.length > 0);
  assert.doesNotMatch(JSON.stringify(data), /token|secret/);
  const id = uid("Ben");
  assert.equal((await ben.post("/account/delete", { confirm: PW })).status, 303);
  for (const t of ["decisions", "sessions", "known_devices", "recovery_codes", "blocks"]) assert.equal(db.value(`SELECT COUNT(*) FROM ${t} WHERE user_id = ?`, id), 0, t);
});

/* ---------- From the review in December 2026 ---------- */

test("Limits count IPv6 connections, not single addresses", async () => {
  for (let i = 0; i < 8; i++) assert.match((await login("Anna", "wrong", `2001:db8:1:1::${i}`)).error!, /Wrong name/);
  assert.match((await login("Anna", PW, "2001:db8:1:1::99")).error!, /Too many failed attempts/);
  assert.ok((await login("Anna", PW, "2001:db8:1:2::1")).user);
});

test("Guessing from many addresses is stopped, but the member's own browser gets in", async () => {
  const b = new Browser();
  await logIn(b, "Anna");
  for (const name of ["Anna", "Nobody"]) {
    // Fills the counter the way 60 attempts would, without calculating 60 times
    for (let i = 0; i < 60; i += 10) await Promise.all(Array.from({ length: 10 }, (_, k) => login(name, "wrong", `198.51.${i}.${k}`)));
    assert.match((await login(name, PW, "203.0.113.1")).error!, /many wrong passwords/); // the same for names that don't exist
  }
  assert.ok((await login("Anna", PW, "203.0.113.2", b.jar.get("dev"))).user);
  assert.ok((await login("Anna", PW, "203.0.113.3")).user); // counted from zero again
});

test("A new password can lock out whoever added a passkey", async () => {
  const id = uid("Anna"), add = () => {
    db.run("DELETE FROM passkeys WHERE user_id = ?", id);
    db.run("INSERT INTO passkeys (user_id, credential_id, public_key, sign_count, name, created_at) VALUES (?, 'x', '{}', 0, 'Thief', 1)", id);
  };
  const count = (t: string) => db.value(`SELECT COUNT(*) FROM ${t} WHERE user_id = ?`, id) as number;
  const link = async () => /\/reset\/[\w-]{20,}/.exec((await admin.post(`/admin/members/${id}/link`)).text)![0];
  assert.doesNotMatch((await guest.get(await link())).text, /name="others"/); // nothing to remove
  add();
  let to = await link();
  assert.match((await guest.get(to)).text, /name="others" checked/);
  assert.equal((await guest.post(to, { password: PW })).status, 303);
  assert.equal(count("passkeys"), 1); // their choice
  to = await link();
  assert.equal((await guest.post(to, { password: PW, others: "on" })).status, 303);
  assert.equal(count("passkeys"), 0); assert.equal(count("known_devices"), 0); assert.equal(count("sessions"), 0);
  add();
  await logIn(anna, "Anna");
  assert.doesNotMatch((await anna.get("/account")).text, /name="others" checked/);
  assert.equal((await anna.post("/account/password", { current: PW, password: PW, others: "on" })).status, 303);
  assert.equal(count("passkeys"), 0); assert.equal(count("sessions"), 1);
});

test("Profile pictures lose the place where they were taken", async () => {
  const part = (type: string, data: Buffer) => { const n = Buffer.alloc(4); n.writeUInt32BE(data.length); return Buffer.concat([n, Buffer.from(type), data, Buffer.alloc(4)]); };
  const size = Buffer.from("0000000100000001080600000000".slice(0, 26), "hex");
  const photo = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), part("IHDR", size), part("eXIf", Buffer.from("GPS 52.5 13.4")), part("IDAT", Buffer.from("x")), part("IEND", Buffer.alloc(0))]);
  for (const what of ["avatar", "cover"]) {
    assert.equal((await anna.send("POST", `/account/${what}`, photo)).status, 200);
    assert.doesNotMatch((await guest.get(`/${what}/${uid("Anna")}`)).text, /GPS/);
    for (const bad of ["<svg onload=alert(1)>", "GIF89a123456789", ""]) assert.equal((await anna.send("POST", `/account/${what}`, Buffer.from(bad))).status, 422);
  }
});

test("Previews have a limit, because rendering costs time", async () => {
  const b = new Browser();
  await logIn(b, "Anna");
  let last = 0;
  for (let i = 0; i < 31; i++) last = (await b.post("/api/preview", { body: "x" })).status;
  assert.equal(last, 429);
});
