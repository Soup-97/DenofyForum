import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { Browser, listen } from "./browser.ts";

process.env.FORUM_DB = ":memory:";
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const PW = "a-long-test-password";

const guest = new Browser(), admin = new Browser(), mod = new Browser(), anna = new Browser(), ben = new Browser();
const uid = (name: string) => db.value("SELECT id FROM users WHERE username = ?", name) as number;
let open = 0, secret = 0;

async function newTopic(b: Browser, forum: number, title: string, body = "Text") {
  const r = await b.post("/new-topic", { forum: String(forum), title, body });
  assert.equal(r.status, 303, r.text.slice(0, 200));
  return Number(/\/topic\/(\d+)/.exec(r.location)![1]);
}
const firstPost = (t: number) => db.value("SELECT first_post_id FROM topics WHERE id = ?", t) as number;
const lastPost = (t: number) => db.value("SELECT MAX(id) FROM posts WHERE topic_id = ?", t) as number;
const reply = (b: Browser, t: number, body: string) => b.post(`/topic/${t}/reply`, { body });

before(() => listen(server));
after(() => { server.close(); server.closeAllConnections(); });

test("Setup works exactly once and the first account is the administrator", async () => {
  assert.equal((await guest.get("/")).location, "/setup");
  assert.equal((await admin.post("/setup", { username: "Boss", email: "boss@example.org", password: PW })).status, 303);
  assert.equal((await guest.get("/setup")).status, 404);
  assert.equal((await guest.post("/setup", { username: "Second", email: "z@example.org", password: PW })).status, 404);
  assert.equal((await admin.get("/admin")).status, 200);
});

test("Registration validates input and creates ordinary members", async () => {
  assert.equal((await guest.post("/register", { username: "Anna", email: "a@example.org", password: "short" })).status, 422);
  for (const [b, n] of [[anna, "Anna"], [ben, "Ben"], [mod, "Moni"]] as const) {
    assert.equal((await b.post("/register", { username: n, email: `${n}@example.org`, password: PW, group_id: "4" })).status, 303);
  }
  assert.equal((await guest.post("/register", { username: "ANNA", email: "x@example.org", password: PW })).status, 422);
  assert.equal(db.value("SELECT group_id FROM users WHERE username = 'Anna'"), 2);
  assert.equal((await anna.get("/admin")).status, 403);
  assert.equal((await guest.get("/admin")).status, 303);
});

test("Forums and permissions through the admin area", async () => {
  await admin.post("/admin/forums/new", { type: "forum", title: "Open", "r-1-view": "on", "r-2-view": "on", "r-2-topic": "on", "r-2-reply": "on", "r-3-view": "on", "r-3-reply": "on", "r-3-moderate": "on", "r-1-reply": "on" });
  await admin.post("/admin/forums/new", { type: "forum", title: "Secret forum", "r-3-view": "on", "r-3-topic": "on", "r-3-reply": "on", "r-3-moderate": "on" });
  open = db.value("SELECT id FROM nodes WHERE title = 'Open'"); secret = db.value("SELECT id FROM nodes WHERE title = 'Secret forum'");
  assert.equal(db.value("SELECT reply FROM permissions WHERE node_id = ? AND group_id = 1", open), 0);
  assert.equal((await admin.post(`/admin/members/${uid("Moni")}/group`, { group: "3" })).status, 303);
  assert.equal((await admin.post(`/admin/members/${uid("Boss")}/group`, { group: "2" })).status, 403);
  assert.equal((await anna.post(`/admin/members/${uid("Anna")}/group`, { group: "4" })).status, 403);
});

test("Hidden forums don't leak anywhere", async () => {
  const t = await newTopic(mod, secret, "Dragonplan", "Strictly confidential @Anna");
  const p = firstPost(t);
  for (const path of [`/forum/${secret}`, `/topic/${t}`, `/post/${p}`, `/post/${p}/report`, `/api/quote/${p}`]) {
    assert.equal((await anna.get(path)).status, 404, path);
  }
  for (const path of ["/", "/new", "/search?q=confidential", "/search?q=dragonplan", `/member/${uid("Moni")}`, "/notifications"]) {
    assert.doesNotMatch((await anna.get(path)).text.replaceAll('value="dragonplan"', ""), /Dragonplan|Strictly/, path);
  }
  assert.match((await mod.get("/search?q=confidential")).text, /Dragonplan/);
  assert.equal((await reply(anna, t, "x")).status, 404);
  assert.equal((await anna.post("/new-topic", { forum: String(secret), title: "Let me in", body: "x" })).status, 403);
});

test("Replying, mentioning, unread state and following", async () => {
  const t = await newTopic(anna, open, "First question", "Hello <script>alert(1)</script>");
  assert.doesNotMatch((await guest.get(`/topic/${t}`)).text, /<script>alert/);
  assert.match((await ben.get("/new")).text, /First question/);
  await ben.get(`/topic/${t}`);
  assert.doesNotMatch((await ben.get("/new")).text, /First question/);
  assert.equal((await reply(ben, t, "My answer @Moni")).status, 303);
  assert.match((await anna.get("/new")).text, /First question/);
  assert.match((await anna.get("/notifications")).text, /Ben replied/);
  assert.match((await mod.get("/notifications")).text, /Ben mentioned you/);
  await anna.get(`/topic/${t}`);
  assert.equal(JSON.parse((await anna.get("/api/status")).text).notices, 0);
  assert.equal((await reply(guest, t, "x")).location.startsWith("/login"), true);
  assert.equal((await reply(ben, t, "   ")).status, 422);
  assert.equal(db.value("SELECT reply_count FROM topics WHERE id = ?", t), 1);
});

test("Members edit only their own posts and history is kept", async () => {
  const t = await newTopic(anna, open, "Editable", "original wording");
  const p = firstPost(t);
  assert.equal((await ben.get(`/post/${p}/edit`)).status, 403);
  assert.equal((await ben.post(`/post/${p}/edit`, { title: "Hijacked", body: "x" })).status, 403);
  assert.equal((await anna.post(`/post/${p}/edit`, { title: "New title", body: "Damson" })).status, 303);
  assert.match((await guest.get("/search?q=damson")).text, /New title/);
  assert.match((await anna.get(`/post/${p}/history`)).text, /original wording/);
  assert.equal((await ben.get(`/post/${p}/history`)).status, 403);
});

test("Moderation: lock, delete, restore, move", async () => {
  const t = await newTopic(anna, open, "To be moderated");
  await reply(ben, t, "Weeds");
  const p = lastPost(t);
  const act = (b: Browser, action: string, extra = {}) => b.post(`/topic/${t}/moderate`, { action, ...extra });
  assert.equal((await act(anna, "pin")).status, 403);
  assert.equal((await act(mod, "lock")).status, 303);
  assert.equal((await reply(anna, t, "x")).status, 403);
  assert.equal((await reply(mod, t, "Closed.")).status, 303);
  assert.equal((await anna.post(`/post/${p}/delete`)).status, 403);
  assert.equal((await mod.post(`/post/${p}/delete`)).status, 422); // needs a reason
  assert.equal((await mod.post(`/post/${p}/delete`, { reason: "Off topic" })).status, 303);
  assert.doesNotMatch((await guest.get(`/topic/${t}`)).text, /Weeds/);
  assert.doesNotMatch((await guest.get("/search?q=weeds")).text, /\/post\//);
  assert.equal(db.value("SELECT reply_count FROM topics WHERE id = ?", t), 1);
  assert.equal((await mod.post(`/post/${p}/restore`)).status, 303);
  assert.equal((await act(mod, "delete")).status, 422);
  assert.equal((await act(mod, "delete", { reason: "Off topic" })).status, 303);
  assert.equal((await guest.get(`/topic/${t}`)).status, 404);
  assert.equal((await act(mod, "restore")).status, 303);
  assert.equal((await act(mod, "move", { forum: String(secret) })).status, 303);
  assert.equal((await anna.get(`/topic/${t}`)).status, 404);
  assert.match((await mod.get("/mod")).text, /Topic moved/);
});

test("Reactions and solution", async () => {
  const t = await newTopic(admin, open, "Question with solution");
  await reply(ben, t, "This is how");
  const p = lastPost(t);
  assert.equal((await ben.post(`/post/${p}/react`, { type: "thanks" })).status, 403);
  assert.equal((await admin.post(`/post/${p}/react`, { type: "constructor" })).status, 400);
  await admin.post(`/post/${p}/react`, { type: "thanks" });
  await admin.post(`/post/${p}/react`, { type: "haha" });
  assert.equal(db.value("SELECT COUNT(*) FROM reactions WHERE post_id = ?", p), 1);
  await admin.post(`/post/${p}/react`, { type: "haha" });
  assert.equal(db.value("SELECT COUNT(*) FROM reactions WHERE post_id = ?", p), 0);
  assert.equal((await ben.post(`/post/${p}/solution`)).status, 403);
  await admin.post(`/post/${p}/solution`);
  assert.match((await guest.get(`/topic/${t}`)).text, /Solved/);
});

test("Private messages are private", async () => {
  const r = await anna.post("/messages/new", { to: "Ben", title: "Just for you", body: "Psst" });
  assert.equal(r.status, 303);
  assert.match((await ben.get(r.location)).text, /Psst/);
  assert.equal((await admin.get(r.location)).status, 404);
  assert.equal((await admin.post(r.location, { body: "x" })).status, 404);
  assert.equal((await anna.post("/messages/new", { to: "Nobody", title: "Hello", body: "x" })).status, 422);
});

test("Reports reach the moderators", async () => {
  const t = await newTopic(admin, open, "Reportable");
  await ben.post(`/post/${firstPost(t)}/report`, { reason: "This is advertising" });
  assert.match((await mod.get("/mod")).text, /This is advertising/);
  assert.equal((await anna.get("/mod")).status, 403);
  const id = db.value("SELECT MAX(id) FROM reports");
  assert.equal((await anna.post(`/mod/report/${id}`)).status, 404);
  await mod.post(`/mod/report/${id}`);
  assert.match((await mod.get("/mod")).text, /All done/);
});

test("Other sites can't trigger anything (CSRF), no open redirects", async () => {
  assert.equal((await anna.post("/logout", {}, { origin: "https://evil.example" })).status, 403);
  assert.equal((await anna.post("/logout", {}, { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await anna.get("/account")).status, 200);
  for (const next of ["https://evil.example", "//evil.example", "/\\evil.example", "/\t/evil.example"]) {
    const r = await new Browser().post("/login", { name: "Anna", password: PW, next });
    assert.equal(r.status, 303);
    assert.match(r.location, /^\/(?![\/\\])/, next);
  }
});

test("Avatar: real images only", async () => {
  assert.equal((await anna.send("POST", "/account/avatar", Buffer.from("<svg onload=x>"))).status, 422);
  assert.equal((await anna.send("POST", "/account/avatar", Buffer.from("ffd8ffc0000b080001000101011100ffd9", "hex"))).status, 200);
  assert.equal((await guest.get(`/avatar/${uid("Anna")}`)).headers["content-type"], "image/jpeg");
});

test("Bans and password links end existing sessions", async () => {
  assert.equal((await mod.post(`/member/${uid("Boss")}/ban`, { days: "0", reason: "x" })).status, 403);
  assert.equal((await ben.post(`/member/${uid("Anna")}/ban`, { days: "0", reason: "x" })).status, 403);
  assert.equal((await mod.post(`/member/${uid("Ben")}/ban`, { days: "7", reason: "Spam" })).status, 303);
  assert.equal((await ben.get("/account")).status, 303);
  assert.match((await ben.post("/login", { name: "Ben", password: PW })).text, /banned/);
  await mod.post(`/member/${uid("Ben")}/unban`);

  const link = /\/reset\/[\w-]{20,}/.exec((await admin.post(`/admin/members/${uid("Anna")}/link`)).text)![0];
  assert.equal((await guest.post(link, { password: "a-brand-new-password" })).status, 303);
  assert.equal((await guest.get(link)).status, 404);
  assert.equal((await anna.get("/account")).status, 303);
  assert.equal((await anna.post("/login", { name: "anna@EXAMPLE.org", password: "a-brand-new-password" })).status, 303);
});

test("Password guessing is throttled", async () => {
  const b = new Browser();
  for (let i = 0; i < 8; i++) assert.equal((await b.post("/login", { name: "Moni", password: "wrong" + i })).status, 422);
  assert.match((await b.post("/login", { name: "Moni", password: PW })).text, /Too many failed attempts/);
});

test("Labels and polls", async () => {
  await admin.post("/admin/labels", { name: "Guide", color: "3" });
  const label = String(db.value("SELECT id FROM labels"));
  assert.equal((await admin.post("/new-topic", { forum: String(open), title: "Bad poll", body: "x", question: "What?", options: "only one" })).status, 422);
  const r = await admin.post("/new-topic", { forum: String(open), title: "With poll", body: "x", label, question: "Tea or coffee?", options: "Tea\nCoffee\nTea" });
  const t = Number(/\/topic\/(\d+)/.exec(r.location)![1]);
  const [tea, coffee] = db.all("SELECT id FROM poll_options WHERE topic_id = ?", t).map((o) => String(o.id));
  assert.equal(db.value("SELECT COUNT(*) FROM poll_options WHERE topic_id = ?", t), 2);
  assert.match((await guest.get(`/forum/${open}?label=${label}`)).text, /With poll/);
  assert.doesNotMatch((await guest.get(`/forum/${open}?label=${label}`)).text, /New title/);
  assert.equal((await anna.post(`/topic/${t}/vote`, { option: "999" })).status, 422);
  assert.equal((await anna.post(`/topic/${t}/vote`, { option: tea })).status, 303);
  assert.equal((await anna.post(`/topic/${t}/vote`, { option: coffee })).status, 422);
  assert.equal((await guest.post(`/topic/${t}/vote`, { option: tea })).location.startsWith("/login"), true);
  assert.match((await anna.get(`/topic/${t}`)).text, /Your choice/);
  await admin.post(`/admin/labels/${label}/delete`);
  assert.equal((await guest.get(`/topic/${t}`)).status, 200);
});

test("Approval: new content stays hidden until a moderator agrees", async () => {
  await admin.post("/admin", { name: "Denofy", accent: "green", registration: "1", approval: "1" });
  const newbie =  new Browser();
  await newbie.post("/register", { username: "Newbie", email: "newbie@example.org", password: PW });
  const target = db.value("SELECT id FROM topics WHERE title = 'First question'") as number;
  assert.equal((await newbie.post("/new-topic", { forum: String(open), title: "Shopping spree", body: "Cheap watches @Moni" })).location.startsWith("/forum/"), true);
  await reply(newbie, target, "Pending answer");
  const t = db.value("SELECT id FROM topics WHERE title = 'Shopping spree'") as number;
  assert.equal((await guest.get(`/topic/${t}`)).status, 404);
  for (const path of ["/", "/new", `/forum/${open}`, "/search?q=watches", `/topic/${target}`]) assert.doesNotMatch((await anna.get(path)).text, /Shopping spree|Pending answer/, path);
  assert.doesNotMatch((await mod.get("/notifications")).text, /Shopping spree/);
  assert.match((await mod.get("/mod")).text, /Shopping spree[\s\S]*Pending answer/);
  assert.equal((await newbie.post(`/topic/${t}/moderate`, { action: "restore" })).status, 403);
  await mod.post(`/post/${lastPost(target)}/delete`, { reason: "Advertising" });
  await mod.post(`/topic/${t}/moderate`, { action: "restore" });
  assert.doesNotMatch((await mod.get("/mod")).text, /Awaiting approval/);
  assert.equal((await guest.get(`/topic/${t}`)).status, 200);
  assert.match((await mod.get("/notifications")).text, /Newbie mentioned you/);
  await reply(newbie, target, "Visible right away");
  assert.match((await guest.get(`/topic/${target}`)).text, /Visible right away/);
});

test("Data export and account deletion", async () => {
  const newbie =  new Browser();
  assert.equal((await newbie.post("/login", { name: "Newbie", password: PW })).status, 303);
  const data = JSON.parse((await newbie.get("/account/data")).text);
  assert.equal(data.account.email, "newbie@example.org");
  assert.equal(data.posts.length, 3);
  assert.doesNotMatch(JSON.stringify(data), /scrypt/);
  assert.equal((await newbie.post("/account/delete", { confirm: "wrong" })).status, 422);
  assert.equal((await admin.post("/account/delete", { confirm: PW })).status, 422);
  const id = uid("Newbie");
  assert.equal((await newbie.post("/account/delete", { confirm: PW, posts: "on" })).status, 303);
  assert.equal((await newbie.get("/account")).status, 303);
  assert.equal((await guest.get(`/member/${id}`)).status, 404);
  assert.doesNotMatch(JSON.stringify(db.all("SELECT * FROM users WHERE id = ?", id)), /newbie@example|Newbie/);
  assert.equal(db.value("SELECT COUNT(*) FROM posts WHERE body LIKE '%watches%'"), 0);
  assert.doesNotMatch((await guest.get("/search?q=watches")).text, /\/post\//);
});

test("Extensions: switch and word filter", async () => {
  assert.equal((await anna.post("/admin/extensions/word-filter", { on: "1" })).status, 403);
  assert.equal((await admin.post("/admin/extensions/..%2Fsrc", { on: "1" })).status, 404);
  assert.match((await admin.get("/admin/extensions")).text, /Word filter/);
  assert.equal((await admin.post("/admin/extensions/word-filter", { on: "1" })).location, "/admin/extensions/word-filter");
  assert.equal((await anna.get("/admin/extensions/word-filter")).status, 403);
  assert.equal((await anna.post("/admin/extensions/word-filter/settings", { "s-words": "x" })).status, 403);
  await admin.post("/admin/extensions/word-filter/settings", { "s-words": "Rubbish\nc++" });
  await newTopic(admin, open, "What RUBBISH", "Rubbishbin and rubbish and c++");
  assert.equal(db.value("SELECT title FROM topics ORDER BY id DESC LIMIT 1"), "What ＊＊＊＊＊＊＊");
  assert.equal(db.value("SELECT body FROM posts ORDER BY id DESC LIMIT 1"), "Rubbishbin and ＊＊＊＊＊＊＊ and ＊＊＊");
});

test("Served pages: security headers, 404, 405", async () => {
  const r = await guest.get("/");
  assert.match(r.headers["content-security-policy"], /script-src 'self'/);
  assert.equal((await guest.get("/does-not-exist")).status, 404);
  assert.equal((await guest.get("/static/..%2fpackage.json")).status, 404);
  assert.equal((await guest.post("/members")).status, 405);
});

test("Lists of topics: ways to look at them, columns and the last pages of long topics", async () => {
  const sub = (t: string) => /<nav class="sub"[\s\S]*?<\/nav>/.exec(t)?.[0] ?? "", names = (t: string) => [...sub(t).matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(names((await guest.get("/")).text), ["/", "/new", "/unanswered", "/highlights"]);
  assert.deepEqual(names((await anna.get(`/forum/${open}`)).text), ["/", "/new", "/unanswered", "/highlights", "/following", "/bookmarks", "/drafts"]);
  assert.match(sub((await anna.get("/bookmarks")).text), /href="\/bookmarks" aria-current="page"/);
  for (const path of ["/members", "/account", "/messages"]) assert.equal(sub((await anna.get(path)).text), "", path);
  const t = await newTopic(admin, open, "A long one"), row = async () => new RegExp(`<li class="topic(?:(?!</li>)[\\s\\S])*?/topic/${t}(?:(?!</li>)[\\s\\S])*`).exec((await guest.get(`/forum/${open}`)).text)![0];
  assert.doesNotMatch(await row(), /class="jumps"/);
  db.run("UPDATE topics SET reply_count = 119, view_count = 1234 WHERE id = ?", t);
  const long = await row(); assert.match(long, /1,234<\/b> <span class="sr">views/);
  assert.deepEqual([...long.matchAll(/\?page=(\d+)" aria-label="Page \1"/g)].map((m) => Number(m[1])), [2, 3, Math.ceil(120 / 20)]);
  db.run("UPDATE topics SET reply_count = 0 WHERE id = ?", t);
});
