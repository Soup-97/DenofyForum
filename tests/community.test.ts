import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { Browser, listen } from "./browser.ts";

process.env.FORUM_DB = ":memory:";
process.env.MAIL_DIR = mkdtempSync(`${tmpdir()}/denofy-`);
process.env.MAIL_FROM = "forum@mail.example";
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const { migrations } = await import("../src/migrations.ts");
const { Access } = await import("../src/access.ts");
const F = await import("../src/forum.ts");
const C = await import("../src/community.ts");
const P = await import("../src/push.ts");
const { news } = await import("../src/live.ts");
const { queueDigests, queueWeekly } = await import("../src/mails.ts");
const { exportUser, deleteUser } = await import("../src/privacy.ts");
const { signups } = await import("../src/auth.ts");
const { saveSettings } = await import("../src/settings.ts");
const { publish } = await import("../src/drafts.ts");

const PW = "a-long-test-password", DAY = 86400_000, HOUR = 3600_000;
const names = ["Mod", "Anna", "Ben", "Cara", "Dora"] as const;
const guest = new Browser(), admin = new Browser(), b = Object.fromEntries(names.map((n) => [n, new Browser()])) as Record<(typeof names)[number], Browser>;
const clear = () => ["127.0.0.1", "::ffff:127.0.0.1", "::1"].forEach((k) => signups.clear(k));
const user = (n: string) => db.get("SELECT * FROM users WHERE username = ?", n)!;
const uid = (n: string) => user(n)?.id as number;
const topic = (id: number) => db.get("SELECT * FROM topics WHERE id = ?", id)!;
const start = (n: string, title: string, forum = open, x = {}) => F.createTopic(forum, uid(n), title, "Text", x);
const reply = (t: number, n: string, body = "Reply") => F.createReply(topic(t), uid(n), body);
const access = (n: string) => new Access(user(n));
const alerts = (n: string) => db.all("SELECT text FROM alerts WHERE user_id = ? ORDER BY id", uid(n)).map((a) => a.text);
const label = (name: string) => db.run("INSERT INTO labels (name, color) VALUES (?, 1)", name).id;
const group = (name: string, x: Record<string, string> = {}) => admin.post("/admin/groups", { name }).then(async () => {
  const id = db.value("SELECT id FROM groups WHERE name = ?", name) as number;
  const r = await admin.post(`/admin/groups/${id}`, { name, ...x });
  assert.equal(r.status, 303, r.text.slice(0, 200));
  return id;
});
let open = 0, other = 0, secret = 0;

before(async () => {
  await listen(server);
  await admin.post("/setup", { username: "Boss", email: "boss@mail.example", password: PW });
  for (const n of names) { await b[n].post("/register", { username: n, email: `${n}@mail.example`, password: PW }); clear(); }
  db.run("UPDATE users SET email_verified_at = 1");
  await admin.post(`/admin/members/${uid("Mod")}/group`, { group: "3" });
  const all = Object.fromEntries(["1-view", "2-view", "2-topic", "2-reply", "3-view", "3-topic", "3-reply", "3-moderate"].map((r) => [`r-${r}`, "on"]));
  for (const t of ["Open", "Other"]) await admin.post("/admin/forums/new", { type: "forum", title: t, ...all });
  await admin.post("/admin/forums/new", { type: "forum", title: "Secret" });
  [open, other, secret] = db.all("SELECT id FROM nodes ORDER BY id").map((n) => n.id);
});
after(() => { server.close(); server.closeAllConnections(); });

test("An older database keeps its labels and rights", () => {
  const old = new DatabaseSync(":memory:");
  for (const m of migrations.slice(0, 7)) old.exec(m);
  old.exec(`INSERT INTO users (id, username, username_key, email, pass_hash, group_id, created_at, last_seen_at) VALUES (1, 'A', 'a', 'a', 'x', 2, 1, 1);
    INSERT INTO nodes (id, type, title) VALUES (1, 'forum', 'F'); INSERT INTO labels (id, name, color) VALUES (5, 'Guide', 1); INSERT INTO groups (id, name) VALUES (9, 'Old group');
    INSERT INTO permissions VALUES (1, 2, 0, 0, 0, 0);
    INSERT INTO topics (id, forum_id, user_id, title, created_at, last_post_at, last_user_id, label_id) VALUES (1, 1, 1, 'T', 1, 1, 1, 5), (2, 1, 1, 'U', 1, 1, 1, NULL);`);
  old.exec(migrations[7]);
  assert.deepEqual(old.prepare("SELECT * FROM topic_labels").all().map((r) => ({ ...r })), [{ topic_id: 1, label_id: 5 }]);
  assert.equal(old.prepare("SELECT view FROM permissions WHERE group_id = 9").get()!.view, 0);
  assert.equal(old.prepare("SELECT welcomed FROM users").get()!.welcomed, 1);
  assert.equal(old.prepare("PRAGMA foreign_key_check").all().length, 0);
});

test("Several groups add rights, but never team rights", async () => {
  const id = await group("Insiders");
  assert.equal(access("Anna").can("view", secret), false);
  await admin.post(`/admin/groups/${id}/members`, { name: "Anna", action: "add" });
  assert.equal(access("Anna").can("view", secret), false, "A new group must not open closed forums");
  db.run("INSERT OR REPLACE INTO permissions VALUES (?, ?, 1, 1, 1, 0)", secret, id);
  assert.equal(access("Anna").can("topic", secret), true);
  assert.equal(access("Ben").can("view", secret), false);
  assert.equal(access("Anna").isStaff, false);
  db.run("UPDATE groups SET file_mb = 50 WHERE id = ?", id);
  assert.equal(access("Anna").fileMb, 50);
  assert.match((await b.Anna.get("/groups")).text, /Insiders/);
  assert.doesNotMatch((await b.Ben.get("/groups")).text, /Insiders/);
  // Team groups can't be handed out this way
  assert.equal((await admin.post("/admin/groups/3/members", { name: "Anna", action: "add" })).status, 404);
  C.joinGroup(uid("Anna"), 4);
  assert.equal(db.get("SELECT 1 FROM user_groups WHERE group_id = 4"), undefined);
  assert.equal((await b.Mod.post(`/admin/groups/${id}/members`, { name: "Ben", action: "add" })).status, 403);
  await b.Anna.post(`/groups/${id}/leave`);
  assert.equal(access("Anna").can("view", secret), false);
});

test("Joining openly, on request and by rules", async () => {
  const club = await group("Club", { joining: "open" }), ask = await group("Circle", { joining: "request" });
  db.run("INSERT OR REPLACE INTO permissions VALUES (?, ?, 1, 1, 1, 1)", other, club);
  await b.Ben.post(`/groups/${club}/join`);
  assert.equal(access("Ben").can("reply", other), true);
  assert.equal(access("Ben").can("moderate", other), false, "Nobody makes themselves a moderator");
  assert.equal((await b.Ben.post(`/groups/${ask}/join`, {})).status, 422);
  await b.Ben.post(`/groups/${ask}/join`, { text: "I build boats" });
  assert.equal(C.groupsOf(uid("Ben")).length, 1);
  assert.match(alerts("Boss").at(-1), /Ben would like to join “Circle”/);
  assert.match((await admin.get(`/admin/groups/${ask}`)).text, /I build boats/);
  assert.equal((await b.Ben.post(`/admin/groups/${ask}/members`, { user: String(uid("Ben")), action: "add" })).status, 403);
  await admin.post(`/admin/groups/${ask}/members`, { user: String(uid("Ben")), action: "decline" });
  assert.match(alerts("Ben").at(-1), /declined/);
  await b.Ben.post(`/groups/${ask}/join`, { text: "Again" });
  await admin.post(`/admin/groups/${ask}/members`, { user: String(uid("Ben")), action: "add" });
  assert.equal(C.groupsOf(uid("Ben")).length, 2);
  assert.equal(db.all("SELECT * FROM group_requests").length, 0);

  assert.equal((await admin.post(`/admin/groups/${club}`, { name: "Club", joining: "auto" })).status, 422);
  const auto = await group("Veterans", { joining: "auto", posts: "2", reactions: "1" });
  assert.equal((await b.Cara.post(`/groups/${auto}/join`)).status, 404);
  const t = start("Cara", "Hello there"), p = reply(t, "Cara");
  C.promote();
  assert.equal(C.groupsOf(uid("Cara")).length, 0);
  F.react(db.get("SELECT * FROM posts WHERE id = ?", p)!, uid("Ben"), "thanks");
  C.promote();
  assert.deepEqual(C.groupsOf(uid("Cara")).map((g) => g.name), ["Veterans"]);
  await b.Cara.post(`/groups/${auto}/leave`);
  assert.equal(C.groupsOf(uid("Cara")).length, 1, "The rules decide");
  F.setTopicDeleted(topic(t), true);
  C.promote();
  assert.equal(C.groupsOf(uid("Cara")).length, 0);
});

test("Following and muting", async () => {
  const wood = label("Wood");
  await b.Dora.post("/watch", { kind: "forum", ref: String(open), level: "1", back: "/" });
  await b.Dora.post("/watch", { kind: "label", ref: String(wood), level: "1" });
  await b.Dora.post("/watch", { kind: "member", ref: String(uid("Ben")), level: "1" });
  assert.equal((await b.Dora.post("/watch", { kind: "forum", ref: String(secret), level: "1" })).status, 404);
  assert.equal((await b.Dora.post("/watch", { kind: "member", ref: String(uid("Dora")), level: "1" })).status, 404);
  assert.match((await guest.post("/watch", { kind: "forum", ref: String(open), level: "1" })).location, /login/);
  const told = () => F.notices(access("Dora")).filter((n) => n.type === "topic").map((n) => n.title);
  start("Anna", "In a followed forum"); start("Anna", "With a label", other, { labelIds: [wood] }); start("Ben", "By a followed member", other); start("Anna", "Nothing special", other);
  assert.deepEqual(told().sort(), ["By a followed member", "In a followed forum", "With a label"]);
  start("Boss", "Behind closed doors", secret, { labelIds: [wood] });
  assert.equal(told().length, 3);
  assert.match((await b.Dora.get("/following")).text, /Wood/);

  // Muting wins over following, but not over topics somebody follows on purpose
  C.watch(uid("Dora"), "member", uid("Anna"), -1);
  const quiet = start("Anna", "Muted person");
  assert.equal(told().length, 3);
  const news = async () => (await b.Dora.get("/new")).text;
  assert.doesNotMatch(await news(), /Muted person/);
  assert.match((await b.Dora.get(`/forum/${open}`)).text, /Muted person/, "The forum itself stays complete");
  F.follow(uid("Dora"), quiet, true);
  assert.match(await news(), /Muted person/);
  const before = F.unreadNotices(access("Dora"));
  reply(quiet, "Anna");
  assert.equal(F.unreadNotices(access("Dora")), before, "No news about replies by a muted member");
  reply(quiet, "Ben");
  assert.equal(F.unreadNotices(access("Dora")), before + 1);
  db.run("DELETE FROM watches");
});

test("Bookmarks and reminders", async () => {
  const t = start("Anna", "Worth keeping"), p = topic(t).first_post_id, hidden = topic(start("Boss", "Hidden thing", secret)).first_post_id;
  await b.Ben.post(`/post/${p}/bookmark`, { note: "For later", remind: "1d" });
  assert.equal((await b.Ben.post(`/post/${hidden}/bookmark`, {})).status, 404);
  assert.match((await b.Ben.get("/bookmarks")).text, /For later/);
  assert.doesNotMatch((await b.Cara.get("/bookmarks")).text, /For later/);
  C.remindDue();
  assert.equal(alerts("Ben").filter((a) => a.startsWith("Reminder")).length, 0);
  await b.Ben.post(`/post/${p}/bookmark`, { note: "Changed", remind: "keep" });
  C.remindDue(Date.now() + 25 * HOUR); C.remindDue(Date.now() + 26 * HOUR);
  assert.deepEqual(alerts("Ben").filter((a) => a.startsWith("Reminder")), ["Reminder: Worth keeping (Changed)"]);
  const a = db.get("SELECT * FROM alerts WHERE text LIKE 'Reminder%'")!;
  assert.equal((await b.Cara.get(`/alert/${a.id}`)).status, 404);
  assert.equal((await b.Ben.get(`/alert/${a.id}`)).location, `/post/${p}`);
  // No reminder for something that is no longer visible
  C.bookmark(uid("Cara"), p, "", 1);
  F.setTopicDeleted(topic(t), true);
  C.remindDue();
  assert.equal(alerts("Cara").filter((x) => x.startsWith("Reminder")).length, 0);
  assert.doesNotMatch((await b.Ben.get("/bookmarks")).text, /Worth keeping/);
});

test("Badges, ranks and profile fields", async () => {
  C.awardBadges(); C.awardBadges();
  assert.deepEqual(C.badgesOf(uid("Anna")).map((x) => x.title), ["First words"]);
  assert.equal((await b.Anna.post(`/member/${uid("Anna")}/badge`, { badge: "4" })).status, 403);
  await b.Mod.post(`/member/${uid("Anna")}/badge`, { badge: "4", reason: "Great <b>guides</b>" });
  const page = (await guest.get(`/member/${uid("Anna")}`)).text;
  assert.match(page, /Expert/); assert.match(page, /Great &lt;b&gt;guides/);
  assert.equal((await b.Mod.get("/admin/badges")).status, 403);
  assert.equal((await admin.post("/admin/ranks", { ranks: "many Beginner" })).status, 422);
  await admin.post("/admin/ranks", { ranks: "1 Apprentice\n1000 Master" });
  assert.match((await guest.get(`/member/${uid("Anna")}`)).text, /Apprentice/);

  for (const [title, kind, audience, x] of [["Workshop", "text", "all", {}], ["Homepage", "link", "members", {}], ["Phone", "text", "staff", {}], ["Level", "choice", "all", { choices: "Beginner\nPro", in_posts: "on" }]] as const) await admin.post("/admin/fields", { title, kind, audience, ...x });
  const id = (t: string) => db.value("SELECT id FROM profile_fields WHERE title = ?", t);
  const save = (v: Record<string, string>) => b.Anna.post("/account", Object.fromEntries(Object.entries(v).map(([k, x]) => [`pf-${id(k)}`, x])));
  assert.equal((await save({ Homepage: "javascript:alert(1)" })).status, 422);
  assert.equal((await save({ Level: "God" })).status, 422);
  assert.equal((await save({ Workshop: "Garage", Homepage: "https://anna.example/", Phone: "555-0100", Level: "Pro" })).status, 303);
  const seen = async (x: Browser) => { const t = (await x.get(`/member/${uid("Anna")}`)).text; return ["Garage", "anna.example", "555-0100", "Pro<"].map((v) => t.includes(v)); };
  assert.deepEqual(await seen(guest), [true, false, false, true]);
  assert.deepEqual(await seen(b.Ben), [true, true, false, true]);
  assert.deepEqual(await seen(b.Mod), [true, true, true, true]);
  assert.deepEqual(await seen(b.Anna), [true, true, true, true]);
  assert.match((await guest.get(`/topic/${start("Anna", "Fields beside posts")}`)).text, /<dt>Level<\/dt><dd>Pro<\/dd>/);
  // A field that becomes a link later must not turn old text into a dangerous one
  C.setValue(uid("Anna"), id("Workshop"), "javascript:alert(1)");
  db.run("UPDATE profile_fields SET kind = 'link' WHERE title = 'Workshop'");
  assert.doesNotMatch((await guest.get(`/member/${uid("Anna")}`)).text, /href="javascript/);
});

test("Cover pictures", async () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  assert.equal((await b.Anna.send("POST", "/account/cover", Buffer.from("<svg>"))).status, 422);
  assert.equal((await b.Anna.send("POST", "/account/cover", png)).status, 200);
  assert.equal((await guest.get(`/cover/${uid("Anna")}`)).headers["content-type"], "image/png");
  await b.Anna.post("/account/cover/remove");
  assert.equal((await guest.get(`/cover/${uid("Anna")}`)).status, 404);
});

test("Invitations and forums only for invited people", async () => {
  assert.equal((await b.Anna.get("/invites")).status, 403);
  saveSettings({ registration: "invite", invites: "members" });
  const join = (token: string, name: string) => { clear(); const x = new Browser(); return x.post("/register", { username: name, email: `${name}@mail.example`, password: PW, ...(token ? { invite: token } : {}) }); };
  assert.equal((await guest.get("/register")).status, 403);
  assert.equal((await join("", "Stranger")).status, 403);
  assert.equal((await join("x".repeat(24), "Stranger")).status, 404);
  const club = db.value("SELECT id FROM groups WHERE name = 'Club'") as number;
  await b.Anna.post("/invites", { note: "Friend", days: "7", uses: "50", group: String(club) });
  const i = db.get("SELECT * FROM invites ORDER BY id DESC LIMIT 1")!;
  assert.deepEqual([i.max_uses, i.group_id], [1, null], "Members can't invite many people or give away groups");
  assert.match((await guest.get(`/invite/${i.token}`)).text, /Anna<\/b> has invited you/);
  assert.equal((await join(i.token, "x")).status, 422);
  assert.equal(db.value("SELECT uses FROM invites WHERE id = ?", i.id), 0, "A typing mistake doesn't use up the invitation");
  assert.equal((await join(i.token, "Frida")).status, 303);
  assert.equal(user("Frida").invited_by, uid("Anna"));
  assert.equal((await join(i.token, "Second")).status, 404);
  assert.match(alerts("Anna").at(-1), /Frida accepted/);
  assert.match((await b.Mod.get(`/member/${uid("Frida")}`)).text, /Invited by/);
  assert.doesNotMatch((await b.Ben.get(`/member/${uid("Frida")}`)).text, /Invited by/);

  await admin.post("/invites", { note: "Team", days: "30", uses: "2", group: String(club) });
  const many = db.get("SELECT * FROM invites ORDER BY id DESC LIMIT 1")!;
  await join(many.token, "Gina");
  assert.deepEqual(C.groupsOf(uid("Gina")).map((g) => g.name), ["Club"]);
  db.run("UPDATE invites SET expires_at = 1 WHERE id = ?", many.id);
  assert.equal((await join(many.token, "Hugo")).status, 404);
  for (let n = 0; n < 5; n++) await b.Ben.post("/invites", { days: "7" });
  assert.equal((await b.Ben.post("/invites", { days: "7" })).status, 422);
  const bens = db.get("SELECT * FROM invites WHERE user_id = ?", uid("Ben"))!;
  await b.Cara.post(`/invites/${bens.id}/delete`);
  assert.ok(db.get("SELECT 1 FROM invites WHERE id = ?", bens.id), "Only the owner can withdraw it");
  db.run("UPDATE users SET banned_at = 1 WHERE username = 'Ben'");
  assert.equal(C.invite(bens.token), undefined, "Invitations by banned members stop working");
  db.run("UPDATE users SET banned_at = NULL WHERE username = 'Ben'");
  saveSettings({ registration: "0" });
  assert.equal((await guest.get(`/invite/${bens.token}`)).status, 404);
  saveSettings({ registration: "1", invites: "staff" });
});

test("Several labels and voting for ideas", async () => {
  const ids = ["One", "Two", "Three", "Four"].map(label);
  const send = (list: number[], extra = "") => b.Anna.send("POST", "/new-topic", Buffer.from(`forum=${open}&title=Labelled&body=Text&labels=1${extra}${list.map((l) => `&label=${l}`).join("")}`));
  assert.equal((await send(ids)).status, 422);
  const id = Number(/\/topic\/(\d+)/.exec((await send(ids.slice(0, 3))).location)![1]);
  assert.deepEqual(F.labelsOf(id).map((l) => l.name), ["One", "Three", "Two"]);
  assert.match((await guest.get(`/forum/${open}?label=${ids[1]}`)).text, /Labelled/);
  assert.doesNotMatch((await guest.get(`/forum/${open}?label=${ids[1]}`)).text, /In a followed forum/);
  await b.Anna.post(`/post/${topic(id).first_post_id}/edit`, { title: "Labelled", body: "Text", labels: "1", label: String(ids[3]) });
  assert.deepEqual(F.labelsOf(id).map((l) => l.name), ["Four"]);
  // Scheduled before the update, with a single label
  db.run("INSERT INTO scheduled (user_id, forum_id, title, body, extras, publish_at) VALUES (?, ?, 'Old entry', 'Text', ?, 1)", uid("Boss"), open, JSON.stringify({ labelId: ids[0] }));
  assert.deepEqual(F.labelsOf(publish(db.get("SELECT * FROM scheduled")!)).map((l) => l.name), ["One"]);

  assert.equal((await b.Ben.post(`/topic/${id}/support`, { on: "1" })).status, 403);
  db.run("UPDATE nodes SET voting = 1 WHERE id = ?", open);
  await b.Ben.post(`/topic/${id}/support`, { on: "1" }); await b.Ben.post(`/topic/${id}/support`, { on: "1" }); await b.Cara.post(`/topic/${id}/support`, { on: "1" });
  assert.equal(topic(id).vote_count, 2);
  assert.match((await guest.post(`/topic/${id}/support`, { on: "1" })).location, /login/);
  await b.Cara.post(`/topic/${id}/support`, { on: "0" });
  assert.equal(topic(id).vote_count, 1);
  const page = (await guest.get(`/forum/${open}?sort=votes`)).text;
  assert.ok(page.indexOf("Labelled") < page.indexOf("Fields beside posts"));
  const twin = start("Cara", "The same idea"); F.voteTopic(uid("Ben"), twin, true); F.voteTopic(uid("Dora"), twin, true);
  F.mergeTopics(topic(twin), topic(id));
  assert.equal(topic(id).vote_count, 2, "Everyone counts once after merging");
  db.run("UPDATE nodes SET voting = 0");
});

test("Unanswered topics, highlights and new people", async () => {
  const lonely = start("Frida", "My very first question"), lively = start("Anna", "Everybody talks here");
  for (const n of ["Ben", "Cara", "Dora"]) reply(lively, n);
  const list = (await guest.get("/unanswered")).text;
  assert.match(list, /My very first question/); assert.doesNotMatch(list, /Everybody talks here|Hidden thing/);
  assert.equal(F.highlights(new Access(null), 7, 5)[0].id, lively);
  assert.match((await guest.get("/highlights?days=30")).text, /Everybody talks here/);
  assert.equal(F.lonely(access("Mod")).length, 0);
  db.run("UPDATE topics SET created_at = ? WHERE id = ?", Date.now() - 13 * HOUR, lonely);
  assert.deepEqual(F.lonely(access("Mod")).map((t) => t.id), [lonely]);
  assert.equal(F.lonely(access("Anna")).length, 0);
  assert.match((await b.Mod.get("/mod")).text, /First topics without a reply/);
  assert.match((await guest.get(`/topic/${lonely}`)).text, /New here/);
  assert.match((await b.Anna.get("/")).text, /Welcome, Anna!/);
  await b.Anna.post("/welcome/close");
  assert.doesNotMatch((await b.Anna.get("/")).text, /Welcome, Anna!/);
});

test("Reading comfort", async () => {
  const t = start("Anna", "A long read"), ids = Array.from({ length: 45 }, (_, i) => reply(t, i % 2 ? "Anna" : "Ben", `Part ${i + 2}.`));
  await b.Cara.get(`/topic/${t}`);
  await b.Cara.post("/api/position", { post: String(ids[9]) });
  assert.match((await b.Cara.get(`/topic/${t}`)).text, new RegExp(`stopped reading at post 11\\. <a href="/post/${ids[9]}"`));
  assert.doesNotMatch((await b.Dora.get(`/topic/${t}`)).text, /stopped reading/);
  await b.Cara.post("/api/position", { post: String(ids.at(-1)) });
  assert.doesNotMatch((await b.Cara.get(`/topic/${t}`)).text, /stopped reading/);
  const only = (await guest.get(`/topic/${t}?by=${uid("Anna")}`)).text;
  assert.match(only, /Part 3\./); assert.doesNotMatch(only, /Part 2\./); assert.match(only, /aria-label="Link to post 3"/); assert.match(only, /noindex/);
  const print = (await guest.get(`/topic/${t}/print`)).text;
  assert.match(print, /Part 46\./); assert.match(print, /noindex/);
  const hidden = db.value("SELECT id FROM topics WHERE title = 'Hidden thing'");
  assert.equal((await guest.get(`/topic/${hidden}/print`)).status, 404);
  assert.equal((await b.Anna.get(`/api/posts/${hidden}?after=0`)).status, 404);
  await b.Cara.post("/account", { font_size: "xl" });
  assert.match((await b.Cara.get("/")).text, /data-size="xl"/);
  const late = JSON.parse((await b.Cara.get(`/api/posts/${t}?after=${ids[42]}`)).text);
  assert.equal(late.last, ids[44]); assert.equal(late.html.match(/<article/g).length, 2);
});

test("Pages hear about changes at once", async () => {
  const t = start("Anna", "Live topic"), port = (server.address() as AddressInfo).port;
  const hidden = db.value("SELECT id FROM topics WHERE title = 'Hidden thing'");
  assert.match((await guest.get(`/api/live?topic=${t}`)).location, /login/);
  assert.equal((await b.Ben.get(`/api/live?topic=${hidden}`)).status, 404);
  let text = "";
  const req = request({ port, path: `/api/live?topic=${t}`, headers: { cookie: [...b.Ben.jar].map(([k, v]) => `${k}=${v}`).join("; ") } });
  const res = await new Promise<any>((ok) => { req.on("response", ok); req.end(); });
  assert.equal(res.headers["content-type"], "text/event-stream");
  res.setEncoding("utf8").on("data", (d: string) => (text += d));
  const until = async (re: RegExp) => { for (let i = 0; i < 100 && !re.test(text); i++) await new Promise((ok) => setTimeout(ok, 20)); assert.match(text, re); };
  await until(/retry/);
  reply(t, "Cara", "Something @Ben should see, which nobody else reads on the wire");
  await until(/event: posts[\s\S]*event: status|event: status[\s\S]*event: posts/);
  assert.doesNotMatch(text, /wire|Cara/, "Only that something happened, not what");
  req.destroy();
});

test("Messages from the browser", async () => {
  const good = "https://fcm.googleapis.com/fcm/send/abc", gone = "https://updates.push.services.mozilla.com/wpush/v2/def";
  for (const bad of ["http://fcm.googleapis.com/x", "https://127.0.0.1/", "https://fcm.googleapis.com.evil.example/x", "https://evil.example/fcm.googleapis.com/", "https://x@evil.example/", "https://fcm.googleapis.com@evil.example/"]) assert.equal((await b.Dora.post("/account/push", { endpoint: bad })).status, 422, bad);
  assert.equal((await b.Dora.post("/account/push", { endpoint: good })).status, 200);
  await b.Dora.post("/account/push", { endpoint: gone });
  await b.Dora.post("/notifications/read"); news.clear();
  const sent: string[] = [], via: import("../src/push.ts").Send = async (to, headers) => {
    sent.push(to);
    const [, head, body, sig, key] = /^vapid t=(.+)\.(.+)\.(.+), k=(.+)$/.exec(headers.Authorization)!, raw = Buffer.from(key, "base64url");
    const pub = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") } });
    assert.ok(verify("sha256", Buffer.from(`${head}.${body}`), { key: pub, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url")));
    assert.equal(JSON.parse(Buffer.from(body, "base64url").toString()).aud, new URL(to).origin);
    return to === gone ? 410 : 201;
  };
  const t = start("Anna", "Calling Dora");
  reply(t, "Ben", "@Dora look");
  await P.pushDue(Date.now(), via);
  assert.equal(sent.length, 0, "Gives people a moment to see it on the page");
  await P.pushDue(Date.now() + 20_000, via);
  assert.deepEqual(sent.sort(), [good, gone].sort());
  assert.deepEqual(P.devices(uid("Dora")).map((d) => d.endpoint), [good]);
  assert.match(JSON.parse((await b.Dora.get("/api/news")).text).title, /Ben mentioned you in Calling Dora/);
  await b.Dora.post("/notifications/read");
  F.addMessage(F.startConversation(uid("Anna"), [uid("Dora")], "Hi", "Hello"), uid("Anna"), "More");
  db.run("UPDATE conversation_members SET last_read_id = 1e9 WHERE user_id = ?", uid("Dora"));
  await P.pushDue(Date.now() + 200_000, via);
  assert.equal(sent.length, 2, "Nothing is sent for what was read already");
  const id = P.devices(uid("Dora"))[0].id;
  await b.Ben.post(`/account/push/${id}/delete`);
  assert.equal(P.devices(uid("Dora")).length, 1);
  await b.Dora.post(`/account/push/${id}/delete`);
  assert.equal(P.devices(uid("Dora")).length, 0);
  assert.equal((await guest.get("/sw.js")).status, 200);
});

test("Emails about followed things and the weekly letter", async () => {
  db.run("DELETE FROM mail_queue"); db.run("UPDATE notifications SET mailed_at = 1, read_at = 1"); db.run("UPDATE alerts SET mailed_at = 1");
  db.run("UPDATE conversation_members SET mailed_id = 1e9, last_read_id = 1e9");
  C.watch(uid("Dora"), "forum", open, 1);
  start("Anna", "Fresh from the forum"); C.alert(uid("Dora"), () => "Reminder: Something", "/post/1");
  queueDigests(Date.now() + 3 * 60_000);
  const mails = () => db.all("SELECT * FROM mail_queue WHERE user_id = ?", uid("Dora")).map((m) => JSON.stringify(m));
  assert.equal(mails().length, 1);
  assert.match(mails()[0], /Anna started the topic Fresh from the forum/); assert.match(mails()[0], /Reminder: Something/);
  db.run("DELETE FROM mail_queue");
  queueWeekly();
  assert.equal(db.all("SELECT * FROM mail_queue").length, 0, "Nobody gets it without asking");
  await b.Dora.post("/account/notifications", { weekly: "on" });
  assert.deepEqual([user("Dora").mail_weekly, user("Dora").mail_replies], [1, 0]);
  queueWeekly();
  assert.equal(mails().length, 0);
  db.run("UPDATE users SET weekly_at = ? WHERE username = 'Dora'", Date.now() - 8 * DAY);
  queueWeekly(); queueWeekly();
  assert.equal(mails().length, 1);
  assert.match(mails()[0], /Everybody talks here/); assert.doesNotMatch(mails()[0], /Hidden thing/);
  await guest.post(`/unsubscribe/${user("Dora").mail_token}`);
  assert.equal(user("Dora").mail_weekly, 0);
});

test("Export and deletion include everything new", async () => {
  C.joinGroup(uid("Dora"), db.value("SELECT id FROM groups WHERE name = 'Club'")); C.setValue(uid("Dora"), db.value("SELECT id FROM profile_fields WHERE title = 'Phone'"), "555-0199");
  C.bookmark(uid("Dora"), topic(start("Dora", "Mine")).first_post_id, "Private note", null); C.watch(uid("Ben"), "member", uid("Dora"), 1);
  db.run("INSERT INTO covers VALUES (?, 'image/png', x'00')", uid("Dora")); P.addDevice(uid("Dora"), "https://fcm.googleapis.com/x", "Test");
  C.alert(uid("Boss"), () => "Dora would like to join “Circle”", "/admin/groups/1");
  C.awardBadges();
  const data = JSON.stringify(exportUser(user("Dora")));
  for (const x of ["Club", "555-0199", "Private note", "First words", "following"]) assert.ok(data.includes(x), x);
  const id = uid("Dora");
  await deleteUser(user("Dora"), false);
  for (const t of ["user_groups", "group_requests", "covers", "profile_values", "user_badges", "watches", "bookmarks", "alerts", "push_devices", "invites"]) assert.equal(db.value(`SELECT COUNT(*) FROM ${t} WHERE user_id = ?`, id), 0, t);
  assert.equal(db.value("SELECT COUNT(*) FROM watches WHERE kind = 'member' AND ref = ?", id), 0);
  assert.equal(db.value("SELECT COUNT(*) FROM alerts WHERE text LIKE 'Dora %'"), 0);
  assert.equal(db.all("PRAGMA foreign_key_check").length, 0);
});

test("A new group sees no more than members, and one of the team no more than moderators", async () => {
  const forum = db.run("INSERT INTO nodes (type, title) VALUES ('forum', 'Administrators only')").id;
  for (const g of [1, 2, 3]) db.run("INSERT INTO permissions VALUES (?, ?, 0, 0, 0, 0)", forum, g);
  await admin.post("/admin/groups", { name: "New team", staff: "on" }); await admin.post("/admin/groups", { name: "New members" });
  for (const name of ["New team", "New members"]) assert.equal(db.value("SELECT p.view FROM permissions p JOIN groups g ON g.id = p.group_id WHERE g.name = ? AND p.node_id = ?", name, forum), 0, name);
});
