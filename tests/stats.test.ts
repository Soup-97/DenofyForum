import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { Browser, listen } from "./browser.ts";

process.env.FORUM_DB = ":memory:";
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const S = await import("../src/stats.ts");

const PW = "a-long-test-password", admin = new Browser(), anna = new Browser(), guest = new Browser(), HOUR = 3600_000, DAY = 24 * HOUR;
const UA = { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0" };
const today = () => { S.flush(); return db.get("SELECT * FROM stats_days WHERE day = ?", S.dayKey(Date.now())) ?? { active: 0, views: 0, guest_views: 0 }; };

before(async () => {
  await listen(server);
  await admin.post("/setup", { username: "Boss", email: "boss@mail.example", password: PW });
  await anna.post("/register", { username: "Anna", email: "anna@mail.example", password: PW });
});
after(() => server.close());

test("Pages are counted for members and guests, but not for programs, admin pages and errors", async () => {
  const a = today();
  await guest.send("GET", "/", undefined, UA);
  await guest.send("GET", "/", undefined, { "user-agent": "Examplebot/1.0" });
  await guest.send("GET", "/no-such-page", undefined, UA);
  await guest.send("GET", "/style.css", undefined, UA);
  await anna.get("/");
  await admin.get("/admin");
  const b = today();
  assert.deepEqual([b.guest_views - a.guest_views, b.views - a.views], [1, 1]);
});

test("A member counts as active once a day", async () => {
  const a = today().active;
  assert.equal(a, 2, "both signed up today");
  db.run("UPDATE users SET last_seen_at = ? WHERE username = 'Anna'", Date.now() - 2 * DAY);
  await anna.get("/");
  db.run("UPDATE users SET last_seen_at = ? WHERE username = 'Anna'", Math.max(S.midnight(Date.now()), Date.now() - 5 * 60_000));
  await anna.get("/");
  assert.equal(today().active, a + 1);
});

test("Only totals are stored", () => {
  assert.deepEqual(db.all("SELECT name FROM pragma_table_info('stats_days')").map((r) => r.name), ["day", "active", "views", "guest_views"]);
});

test("Periods end today and have no gaps", () => {
  const now = new Date(2026, 2, 30, 15).getTime(); // the day after the clocks change in Europe
  for (const [range, n] of [["30", 30], ["90", 13], ["365", 12]] as const) {
    const e = S.edges(range, now);
    assert.equal(e.length, n + 1);
    assert.ok(e.at(-2)! <= now && e.at(-1)! > now);
    for (const x of e) assert.equal(new Date(x).getHours(), 0);
  }
});

test("Replies, waiting time and members who stayed", () => {
  const now = Date.now(), boss = db.value("SELECT id FROM users WHERE username = 'Boss'"), forum = db.run("INSERT INTO nodes (type, title, position) VALUES ('forum', 'Help', 1)").id;
  db.run("UPDATE topics SET deleted_at = 1"); db.run("UPDATE posts SET deleted_at = 1");
  const user = (name: string, created: number, seen: number, posts: number) => db.run("INSERT INTO users (username, username_key, email, pass_hash, group_id, created_at, last_seen_at, read_all_id, post_count) SELECT ?, ?, ?, 'x', group_id, ?, ?, 0, ? FROM users WHERE username = 'Anna'", name, name, `${name}@mail.example`, created, seen, posts).id;
  const eva = user("eva", now - 10 * DAY, now - DAY, 3);
  user("max", now - 10 * DAY, now - 9 * DAY, 0);
  const topic = (at: number, replies: [number, number][]) => {
    const t = db.run("INSERT INTO topics (forum_id, user_id, title, created_at, last_post_at) VALUES (?, ?, 'Question', ?, ?)", forum, eva, at, at).id;
    const post = (u: number, when: number) => db.run("INSERT INTO posts (topic_id, user_id, body, html, created_at) VALUES (?, ?, 'x', 'x', ?)", t, u, when).id;
    db.run("UPDATE topics SET first_post_id = ? WHERE id = ?", post(eva, at), t);
    for (const [u, when] of replies) post(u, when);
  };
  topic(now - 5 * DAY, [[eva, now - 5 * DAY + HOUR], [boss, now - 5 * DAY + 2 * HOUR]]); // her own reply is no answer
  topic(now - 4 * DAY, [[boss, now - 4 * DAY + 50 * HOUR]]);
  topic(now - 3 * DAY, []);
  topic(now - HOUR, []); // too new to count as unanswered
  const s = S.read("30", now), sum = (l: number[]) => l.reduce((a, b) => a + b, 0);
  assert.deepEqual([s.answered, s.asked, s.wait], [1, 3, 2 * HOUR]);
  assert.deepEqual([sum(s.topics), sum(s.posts)], [4, 7]);
  assert.deepEqual([s.joined, s.wrote, s.week, s.stayed], [4, 1, 2, 1]);
  assert.deepEqual(s.forums.map((f) => [f.id, f.topics, f.posts]), [[forum, 4, 7]]);
});

test("Only administrators see the page", async () => {
  for (const r of ["30", "90", "365", "nonsense"]) assert.equal((await admin.get(`/admin/stats?range=${r}`)).status, 200);
  assert.match((await admin.get("/admin/stats")).text, /33 %[\s\S]*1 of 3/);
  assert.equal((await anna.get("/admin/stats")).status, 403);
  assert.notEqual((await guest.get("/admin/stats")).status, 200);
});
