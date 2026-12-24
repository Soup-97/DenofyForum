/** Forums where members see only their own topics: nothing about the others may get out through any door. */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { Browser, listen } from "./browser.ts";

process.env.FORUM_DB = ":memory:"; process.env.MAIL_DIR = "unused"; // emails stay in the queue
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const F = await import("../src/forum.ts");
const M = await import("../src/moderation.ts");
const files = await import("../src/files.ts");
const { Access } = await import("../src/access.ts");
const { explain } = await import("../src/explain.ts");
const { signups } = await import("../src/auth.ts");
const { saveSettings } = await import("../src/settings.ts");
const { exportUser } = await import("../src/privacy.ts");
const { queueDigests, queueWeekly } = await import("../src/mails.ts");
const { remindDue } = await import("../src/community.ts");
const { calls } = await import("../src/routes/api.ts");

const PW = "a-long-test-password", names = ["Mod", "Elsewhere", "Anna", "Ben"] as const;
type Name = "guest" | "Boss" | (typeof names)[number];
const all = Object.fromEntries(["guest", "Boss", ...names].map((n) => [n, new Browser()])) as Record<Name, Browser>, boss = all.Boss;
const uid = (n: string) => db.value("SELECT id FROM users WHERE username = ?", n) as number;
const access = (n: Name) => new Access(n === "guest" ? null : db.get("SELECT * FROM users WHERE username = ?", n)!);
const topic = (id: number) => db.get("SELECT * FROM topics WHERE id = ?", id)!;
const keys: Partial<Record<Name, string>> = {};
/** Anna's secret topic and everything that belongs to it. */
const SECRET = /zirconium|quicksilver|palladium/i;
let help = 0, open = 0, secret = 0, reply = 0, bens = 0, file = "", label = 0;

const rights = (list: string[]) => Object.fromEntries(list.map((r) => [`r-${r}`, "on"]));
const ALL = ["1-view", "2-view", "2-topic", "2-reply", "3-view", "3-topic", "3-reply", "3-moderate", "5-view", "5-topic", "5-reply"];
const area = async (title: string, x = {}, on = ALL) => { const r = await boss.post("/admin/forums/new", { type: "forum", title, ...rights(on), ...x }); assert.equal(r.status, 303, r.text); return db.value("SELECT MAX(id) FROM nodes") as number; };
const save = (id: number, title: string, x = {}, on = ALL) => boss.post(`/admin/forums/${id}`, { type: "forum", title, ...rights(on), ...x });

before(async () => {
  await listen(server);
  await boss.post("/setup", { username: "Boss", email: "boss@x.example", password: PW });
  for (const n of names) { await all[n].post("/register", { username: n, email: `${n}@x.example`, password: PW }); signups.clear("127.0.0.1"); }
  db.run("UPDATE users SET email_verified_at = 1, mail_weekly = 1, mail_replies = 1, mail_mentions = 1");
  db.run("INSERT INTO groups (id, name, is_staff) VALUES (5, 'Other team', 1)");
  db.run("UPDATE users SET group_id = 3 WHERE username = 'Mod'"); db.run("UPDATE users SET group_id = 5 WHERE username = 'Elsewhere'");
  saveSettings({ holdLinks: "0" });
  open = await area("Open", {}, [...ALL, "5-moderate"]);
  help = await area("Support", { private: "on" });
  label = db.run("INSERT INTO labels (name, color) VALUES ('Urgent', 'red')").id;
  for (const n of ["Boss", ...names] as const) {
    const r = await all[n].send("POST", "/account/keys", Buffer.from(new URLSearchParams([["name", "Test"], ["days", "0"], ["current", PW], ...["read", "write", "moderate"].map((s) => ["scope", s])]).toString()));
    keys[n] = /dnf_[\w-]+/.exec(r.text)![0];
  }
  db.run("INSERT INTO webhooks (name, url, secret, events, reach, created_at) VALUES ('Public', 'https://hook.example/', 's', 'topic.created post.created post.edited topic.solved report.created', 'public', 1)");
  // Ben, Elsewhere watch the forum and are mentioned: they must hear nothing
  for (const n of ["Ben", "Elsewhere"]) db.run("INSERT INTO watches (user_id, kind, ref, level) VALUES (?, 'forum', ?, 1)", uid(n), help);
  const f = await files.store(access("Anna"), "palladium.txt", Buffer.from("palladium inside")) as Record<string, string>;
  file = `/file/${f.key}${f.ext ? "." + f.ext : ""}`;
  const r = await all.Anna.post("/new-topic", { forum: String(help), title: "Zirconium flugelhorn is broken", body: `Look, @Ben and @Elsewhere: quicksilver flugelhorn ran out. [palladium.txt](${file})`, label: String(label) });
  assert.equal(r.status, 303, r.text);
  secret = db.value("SELECT MAX(id) FROM topics"); F.setLabels(secret, [label]);
  reply = F.createReply(topic(secret), uid("Mod"), "We have more quicksilver and flugelhorn");
  bens = F.createTopic(help, uid("Ben"), "Ben needs help", "Something else");
  F.createTopic(open, uid("Ben"), "An open topic", `See http://localhost:8000/topic/${secret} and http://localhost:8000/post/${reply}`);
  // Traces from when the topic was somewhere else
  for (const n of ["Ben", "Elsewhere"]) {
    db.run("INSERT OR IGNORE INTO follows VALUES (?, ?)", uid(n), secret); db.run("INSERT INTO bookmarks (user_id, post_id, note, created_at, remind_at) VALUES (?, ?, '', 1, 2)", uid(n), reply);
    db.run("INSERT INTO notifications (user_id, actor_id, type, post_id, created_at) VALUES (?, ?, 'reply', ?, ?)", uid(n), uid("Mod"), reply, Date.now() - 3600_000);
    db.run("INSERT INTO reports (post_id, user_id, reason, created_at, outcome, handled_at) VALUES (?, ?, 'spam', 1, 'kept', 2)", reply, uid(n));
  }
});
after(() => { server.close(); server.closeAllConnections(); });

const MAY: Record<Name, boolean> = { guest: false, Ben: false, Elsewhere: false, Anna: true, Mod: true, Boss: true };
const actors = Object.keys(MAY) as Name[];
const api = (n: Name, method: string, path: string, x?: unknown) => new Browser().send(method, "/api/v1" + path, x === undefined ? undefined : Buffer.from(JSON.stringify(x)), keys[n] ? { authorization: `Bearer ${keys[n]}` } : {});

test("Every page and every call of the API: nothing about it for others", async () => {
  // All addresses there are, read from the source, so that new ones are checked, too
  const paths = new Set<string>();
  for (const f of readdirSync("src/routes")) for (const m of readFileSync(`src/routes/${f}`, "utf8").matchAll(/^\s*get\("([^"]+)"/gm)) paths.add(m[1]);
  assert.ok(paths.size > 80);
  const ids = { topic: [secret, bens], post: [topic(secret).first_post_id, reply], forum: [help, open], member: [uid("Anna"), uid("Mod")] };
  const fill = (p: string): string[] => {
    const m = /^\/(?:api\/|admin\/|topics|quote)?(\w+?)s?\//.exec(p), kind = /forum/.test(p) ? "forum" : /topic/.test(p) ? "topic" : /post|quote/.test(p) ? "post" : /member|avatar|cover/.test(p) ? "member" : "";
    const list = kind ? ids[kind] : [1, 2, 3];
    return m && p.includes(":id") ? list.map((i) => p.replace(":id", String(i))) : [p.replace(/:\w+/g, "1")];
  };
  const extra = [`/search?q=flugelhorn`, "/search?q=flugelhorn", "/search?q=flugel", `/search?q=flugelhorn&forum=${help}`, `/search?forum=${help}`, "/search?by=Mod", "/search?q=flugelhorn&sort=new", `/search?q=flugelhorn&order=new&in=title`, "/search?by=Anna",
    `/forum/${help}?label=${label}`, `/forum/${help}?page=2`, `/api/similar?title=Flugelhorn+is+broken`, `/api/similar?q=Flugelhorn+is+broken`, `/api/live?topic=${secret}`, `/topic/${secret}?new=1`, `/topic/${secret}?by=${uid("Mod")}`, `/api/status?topic=${secret}`, `/api/status?topic=${secret}&after=1`, `/new-topic?forum=${help}`, `/new-topic?from=${reply}`, `/new-topic?quote=${reply}`, `/messages/new?post=${reply}`, `/member/${uid("Ben")}/warn?post=${reply}`, `/report?post=${reply}`, `/report?url=http://localhost:8000/post/${reply}`, `${file}?download=1`, file, `/feed?forum=${help}`];
  for (const n of actors) {
    let seen = 0;
    for (const path of [...new Set([...paths].filter((p) => p !== "/api/live").flatMap(fill)), ...(n === "guest" ? extra : extra.filter((p) => !p.startsWith("/api/live") || !MAY[n]))]) {
      const r = await all[n].get(path);
      assert.notEqual(r.status, 500, `${n} ${path}`);
      const text = r.text;
      if (SECRET.test(text)) { seen++; if (!MAY[n]) assert.fail(`${n} ${path}: ${text.slice(Math.max(0, text.search(SECRET) - 150), text.search(SECRET) + 60)}`); }
    }
    for (const c of calls.filter((c) => c.method === "GET")) for (const path of [...fill(c.path), ...(c.path === "/search" ? ["/search?q=flugelhorn", `/search?forum=${help}&q=flugelhorn`] : c.path === "/topics" ? [`/topics?forum=${help}`, `/topics?author=${uid("Anna")}`] : [])]) {
      const r = await api(n, "GET", path);
      assert.notEqual(r.status, 500, `${n} ${path}`);
      if (SECRET.test(r.text)) { seen++; if (!MAY[n]) assert.fail(`${n} API ${path}`); }
    }
    if (MAY[n]) assert.ok(seen > 5, `${n} should see it, saw it ${seen} times`); else assert.equal(seen, 0);
  }
});

test("The topic itself: who may open it, and that others can't even tell that it exists", async () => {
  for (const n of actors) {
    const a = await all[n].get(`/topic/${secret}`), nothing = await all[n].get("/topic/99999");
    assert.equal(a.status, MAY[n] ? 200 : 404, n);
    if (!MAY[n]) assert.equal(/<main.*<\/main>/s.exec(a.text)?.[0], /<main.*<\/main>/s.exec(nothing.text)?.[0], n);
    assert.equal((await all[n].get(file)).status, MAY[n] ? 200 : 404, `${n} file`);
    assert.equal((await all[n].get(`/post/${reply}`)).status, MAY[n] ? 303 : 404, `${n} post`);
  }
  assert.match((await all.Anna.get(`/topic/${secret}`)).text, /Private<\/span>/);
});

test("The explanation of a permission says it", async () => {
  const said = (n: Name) => JSON.stringify(explain(n === "guest" ? null : db.get("SELECT * FROM users WHERE username = ?", n)!, help, "view"));
  assert.match(said("Ben"), /they see only their own/); assert.match(said("Mod"), /because they moderate/);
});

test("Writing doors are closed, too", async () => {
  const before = [db.value("SELECT COUNT(*) FROM posts"), db.value("SELECT COUNT(*) FROM reactions"), topic(secret).title];
  for (const n of ["guest", "Ben", "Elsewhere"] as const) {
    for (const [path, x] of [[`/topic/${secret}/reply`, { body: "Let me in" }], [`/post/${reply}/react`, { type: "thanks" }], [`/post/${reply}/report`, { reason: "spam", kind: "spam" }], [`/post/${reply}/bookmark`, {}], [`/topic/${secret}/follow`, {}], [`/topic/${secret}/moderate`, { action: "move", forum: String(open) }], [`/topic/${secret}/merge`, { to: String(bens) }], [`/post/${reply}/edit`, { body: "Changed" }], [`/post/${reply}/solution`, {}], [`/topic/${secret}/vote`, {}]] as const) {
      const r = await all[n].post(path, x as Record<string, string>); assert.ok([303, 403, 404].includes(r.status) && (r.status !== 303 || /login/.test(r.location)), `${n} ${path} ${r.status} ${r.location}`); assert.doesNotMatch(r.text, SECRET);
    }
    for (const [m, path, x] of [["POST", `/topics/${secret}/posts`, { text: "Let me in" }], ["PATCH", `/topics/${secret}`, { title: "Changed title" }], ["PUT", `/posts/${reply}/reaction`, { type: "thanks" }], ["DELETE", `/posts/${reply}`, {}], ["PUT", `/topics/${secret}/follow`, {}]] as const) assert.ok([401, 404].includes((await api(n, m, path, x)).status), `${n} ${m} ${path}`);
  }
  assert.deepEqual([db.value("SELECT COUNT(*) FROM posts"), db.value("SELECT COUNT(*) FROM reactions"), topic(secret).title], before);
  // Bulk actions of a moderator from elsewhere
  await all.Elsewhere.post("/mod/topics", { topic: String(secret), action: "move", forum: String(open) });
  assert.equal(topic(secret).forum_id, help);
});

test("Numbers and the latest topic of the forum are the visitor's own", async () => {
  const of = (n: Name) => { const x = access(n).nodes.get(help)!; return [x.topic_count, x.post_count, x.last_topic_id]; };
  assert.deepEqual(actors.map((n) => [n, ...of(n)]), [["guest", 0, 0, null], ["Ben", 1, 1, bens], ["Elsewhere", 0, 0, null], ["Anna", 1, 2, secret], ["Mod", 2, 3, bens], ["Boss", 2, 3, bens]]);
  assert.match((await all.guest.get(`/forum/${help}`)).text, /Log in to see your own/);
});

test("A key without the right to moderate, and a team member whose rights are on hold, see only their own", async () => {
  assert.equal(new Access(db.get("SELECT * FROM users WHERE username = 'Mod'")!, new Set(["read", "write"])).sees(topic(secret)), false);
  assert.equal(new Access(db.get("SELECT * FROM users WHERE username = 'Mod'")!, new Set(["read", "moderate"])).sees(topic(secret)), true);
  saveSettings({ staff2fa: "1" });
  try { assert.equal(access("Mod").sees(topic(secret)), false); } finally { saveSettings({ staff2fa: "0" }); }
});

test("Notifications, reminders, emails, the weekly letter, hooks, feeds and exports", async () => {
  const told = (n: string) => db.value("SELECT COUNT(*) FROM notifications WHERE user_id = ? AND created_at > ?", uid(n), Date.now() - 1800_000);
  assert.deepEqual([told("Ben"), told("Elsewhere"), told("Anna") > 0], [0, 0, true]);
  assert.deepEqual([F.notices(access("Ben")).length, F.unreadNotices(access("Ben")) - 1, F.notices(access("Elsewhere")).length], [0, 0, 0]); // 1: the report
  assert.equal(F.unreadNoticesToMail(access("Ben"), 0, Date.now()).length, 0);
  remindDue(); queueWeekly(Date.now() + 8 * 86400_000);
  queueDigests(Date.now() + 3600_000);
  assert.ok(db.value("SELECT COUNT(*) FROM mail_queue WHERE recipient = 'Anna@x.example' COLLATE NOCASE") > 0, "emails were written at all");
  for (const m of db.all("SELECT * FROM mail_queue WHERE recipient IN ('Ben@x.example', 'Elsewhere@x.example', 'ben@x.example', 'elsewhere@x.example')")) assert.doesNotMatch(m.subject + m.body, SECRET);
  for (const x of db.all("SELECT * FROM alerts WHERE user_id IN (?, ?)", uid("Ben"), uid("Elsewhere"))) assert.doesNotMatch(JSON.stringify(x), SECRET);
  assert.doesNotMatch(JSON.stringify(db.all("SELECT body FROM deliveries")), SECRET); assert.match(JSON.stringify(db.all("SELECT body FROM deliveries")), /An open topic/);
  assert.equal((await all.Anna.get(`/forum/${help}/feed`)).status, 404); assert.equal((await all.Anna.get(`/topic/${secret}/feed`)).status, 404);
  assert.doesNotMatch((await all.guest.get("/sitemap/1")).text, new RegExp(`/topic/${secret}|/forum/${help}-`));
  assert.doesNotMatch(JSON.stringify(await exportUser(db.get("SELECT * FROM users WHERE username = 'Ben'")!)), SECRET);
  assert.match(JSON.stringify(await exportUser(db.get("SELECT * FROM users WHERE username = 'Anna'")!)), SECRET);
  assert.doesNotMatch(db.value("SELECT html FROM posts WHERE topic_id = (SELECT id FROM topics WHERE title = 'An open topic')"), SECRET);
});

test("A warning about a post shows its text only to those who may read it", async () => {
  await all.Mod.post(`/member/${uid("Anna")}/warn`, { post: String(topic(secret).first_post_id), type: String(db.value("SELECT MIN(id) FROM warning_types")), points: "1", days: "1", reason: "Please be nice" });
  const d = db.get("SELECT * FROM decisions ORDER BY id DESC LIMIT 1")!;
  assert.equal(d.post_id, topic(secret).first_post_id);
  db.run("UPDATE decisions SET objection = 'I disagree', objected_at = 1 WHERE id = ?", d.id);
  assert.doesNotMatch(JSON.stringify(M.objections(access("Elsewhere"))), SECRET); assert.match(JSON.stringify(M.objections(access("Mod"))), SECRET);
});

test("Moving, merging and splitting into the open needs a clear yes", async () => {
  const own = F.createTopic(help, uid("Anna"), "Second of mine", "Text one"), r = F.createReply(topic(own), uid("Anna"), "Text two");
  assert.equal((await all.Mod.post(`/topic/${own}/moderate`, { action: "move", forum: String(open) })).status, 422);
  assert.equal((await api("Mod", "PATCH", `/topics/${own}`, { forum: open })).status, 422);
  assert.equal((await all.Mod.post("/mod/topics", { topic: String(own), action: "move", forum: String(open) })).status, 422);
  assert.equal((await all.Mod.post(`/topic/${own}/merge`, { to: String(bens) })).status, 422, "Ben would read Anna's text");
  assert.equal((await all.Mod.post(`/topic/${own}/posts`, { post: String(r), action: "new", title: "Split off", forum: String(open) })).status, 422);
  assert.equal(topic(own).forum_id, help);
  // Two topics of the same member are no problem, and a topic keeps its owner
  assert.equal((await all.Mod.post(`/topic/${own}/merge`, { to: String(secret) })).status, 303);
  assert.equal(topic(secret).user_id, uid("Anna"));
  const early = F.createTopic(help, uid("Mod"), "Older text of the team", "Older"), late = F.createTopic(help, uid("Anna"), "Hers", "Later");
  F.mergeTopics(topic(early), topic(late));
  assert.equal(topic(late).user_id, uid("Anna"), "she still sees it");
  const x = F.createTopic(help, uid("Anna"), "May go out", "Harmless");
  assert.equal((await all.Mod.post(`/topic/${x}/moderate`, { action: "move", forum: String(open), reveal: "on" })).status, 303);
  assert.equal((await all.guest.get(`/topic/${x}`)).status, 200);
});

test("Switching it on forgets titles shown elsewhere, switching it off shows everything", async () => {
  const other = await area("Was open"), t = F.createTopic(other, uid("Anna"), "Palladium prices", "Text");
  const p = F.createTopic(open, uid("Ben"), "Links to it", `http://localhost:8000/topic/${t}`), text = () => db.value("SELECT html FROM posts WHERE topic_id = ?", p) as string;
  const shown = SECRET.test(text());
  await save(other, "Was open", { private: "on" });
  assert.equal(db.value("SELECT private_topics FROM nodes WHERE id = ?", other), 1);
  if (shown) assert.doesNotMatch(text(), SECRET);
  assert.ok(shown, "the title was shown while it was open");
  assert.equal((await all.Ben.get(`/topic/${t}`)).status, 404);
  await save(other, "Was open");
  assert.equal((await all.guest.get(`/topic/${t}`)).status, 200);
});
