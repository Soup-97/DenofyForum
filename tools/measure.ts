/**
 * Measures the forum with a lot of content. Creates its own database and never touches yours.
 * node tools/measure.ts <folder> [posts]   fills <folder>/forum.db once, then measures the pages
 */
import { existsSync, mkdirSync, statSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

const folder = process.argv[2], POSTS = Number(process.argv[3] ?? 1_000_000);
if (!folder) { console.error("Usage: node tools/measure.ts <folder> [posts]"); process.exit(1); }
mkdirSync(folder, { recursive: true });
process.env.FORUM_DB = join(folder, "forum.db"); process.env.BACKUP_DIR = "off"; process.env.GUEST_LIMIT = "0";
const fresh = !existsSync(process.env.FORUM_DB);
const { db } = await import("../src/db.ts");
const F = await import("../src/forum.ts");
const { render } = F;
const MEMBERS = Math.max(100, Math.round(POSTS / 20)), FORUMS = 30;

// The same numbers in every run
let seed = 42;
const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
/** Few items are common, most are rare, as in real forums and languages. */
const skewed = (n: number) => Math.floor(n * random() ** 3);

if (fresh) {
  const start = performance.now(), syllables = "ba be bi bo bu da de di do du ka ke ki ko ku la le li lo lu ma me mi mo mu na ne ni no nu ra re ri ro ru sa se si so su ta te ti to tu".split(" ");
  const words = Array.from({ length: 40_000 }, (_, i) => { let w = "", n = i + 45; while (n) { w += syllables[n % 45]; n = Math.floor(n / 45); } return w; });
  const text = (n: number) => Array.from({ length: n }, () => words[skewed(words.length)]).join(" ");
  const began = Date.now() - 5 * 365 * 86_400_000, time = (i: number) => Math.round(began + (i / POSTS) * 5 * 365 * 86_400_000);
  db.exec("PRAGMA synchronous = OFF");
  db.tx(() => {
    for (let i = 1; i <= MEMBERS; i++) db.run("INSERT INTO users (username, username_key, email, pass_hash, group_id, created_at, last_seen_at, email_verified_at) VALUES (?, ?, ?, 'x', ?, ?, ?, 1)", `Member${i}`, `member${i}`, `m${i}@mail.example`, i === 1 ? 4 : 2, began, i < 200 ? Date.now() : began);
    for (let i = 1; i <= FORUMS; i++) {
      db.run("INSERT INTO nodes (parent_id, type, title, position) VALUES (?, ?, ?, ?)", i % 6 === 1 ? null : i - ((i - 1) % 6), i % 6 === 1 ? "category" : "forum", `Forum ${i}`, i);
      if (i % 6 !== 1) for (const g of [1, 2]) db.run("INSERT INTO permissions (node_id, group_id, view, topic, reply, moderate) VALUES (?, ?, 1, ?, ?, 0)", i, g, g - 1, g - 1);
    }
    for (let i = 1; i <= 5; i++) db.run("INSERT INTO labels (name, color) VALUES (?, ?)", `Label ${i}`, i);
  });
  const forums = db.all("SELECT id FROM nodes WHERE type = 'forum'").map((r) => r.id as number);
  const topics: { id: number; first: number; last: number; at: number; user: number; count: number }[] = [];
  for (let i = 0; i < POSTS; i += 20_000) db.tx(() => {
    for (let k = i; k < Math.min(POSTS, i + 20_000); k++) {
      const user = 1 + skewed(MEMBERS), at = time(k), body = `${text(8 + Math.floor(random() * 50))}\n\n${text(20)}`, isNew = k === 0 || random() < 0.08;
      let t = isNew ? undefined : topics[Math.max(0, topics.length - 1 - (random() < 0.003 ? 0 : skewed(Math.min(topics.length, 5000))))], title = "";
      if (random() < 0.1 && !isNew) t = topics[0]; // one very long topic
      if (!t) {
        title = text(5);
        t = { id: db.run("INSERT INTO topics (forum_id, user_id, title, created_at, last_post_at) VALUES (?, ?, ?, ?, ?)", forums[skewed(forums.length)], user, title, at, at).id, first: 0, last: 0, at, user, count: -1 };
        topics.push(t);
        if (random() < 0.3) db.run("INSERT INTO topic_labels (topic_id, label_id) VALUES (?, ?)", t.id, 1 + Math.floor(random() * 5));
      }
      const id = db.run("INSERT INTO posts (topic_id, user_id, body, html, created_at) VALUES (?, ?, ?, ?, ?)", t.id, user, body, render(body).html, at).id;
      db.run("INSERT INTO posts_fts (rowid, title, body) VALUES (?, ?, ?)", id, title, body);
      if (!t.first) t.first = id;
      t.last = id; t.at = at; t.user = user; t.count++;
    }
    process.stdout.write(`\r${Math.min(POSTS, i + 20_000).toLocaleString("en")} posts`);
  });
  db.tx(() => { for (const t of topics) db.run("UPDATE topics SET first_post_id = ?, last_post_id = ?, last_post_at = ?, last_user_id = ?, reply_count = ?, solution_id = ? WHERE id = ?", t.first, t.last, t.at, t.user, t.count, t.count > 2 && t.id % 4 === 0 ? t.last : null, t.id); });
  console.log(`\nFilled in ${Math.round((performance.now() - start) / 1000)} s`);
}

const { server } = await import("../src/app.ts");
await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const { startSession } = await import("../src/auth.ts");
const long = db.get("SELECT id, reply_count FROM topics ORDER BY reply_count DESC LIMIT 1")!, busy = db.value("SELECT forum_id FROM topics GROUP BY forum_id ORDER BY COUNT(*) DESC LIMIT 1");
const recent = db.value("SELECT id FROM topics ORDER BY last_post_id DESC LIMIT 1"), author = db.value("SELECT u.username FROM posts p JOIN users u ON u.id = p.user_id GROUP BY p.user_id ORDER BY COUNT(*) DESC LIMIT 1");
const word = (at: number) => { let n = at + 45, w = ""; const y = "ba be bi bo bu da de di do du ka ke ki ko ku la le li lo lu ma me mi mo mu na ne ni no nu ra re ri ro ru sa se si so su ta te ti to tu".split(" "); while (n) { w += y[n % 45]; n = Math.floor(n / 45); } return w; };
const pages: [string, string][] = [
  ["First page", "/"], ["Forum", `/forum/${busy}`], ["Forum, page 200", `/forum/${busy}?page=200`], ["Topic", `/topic/${recent}`], ["Longest topic", `/topic/${long.id}`], ["Longest topic, last page", `/topic/${long.id}?page=${Math.ceil((long.reply_count + 1) / 20)}`],
  ["Latest", "/new"], ["Members", "/members"], ["Profile", "/member/1"],
  ["Search, rare word", `/search?q=${word(30_000)}`], ["Search, common word", `/search?q=${word(0)}`], ["Search, two common words", `/search?q=${word(0)}+${word(1)}`], ["Search, common word, newest", `/search?q=${word(0)}&sort=new`],
  ["Search, all filters", `/search?q=${word(0)}&author=${author}&label=1&state=solved&from=2020-01-01`], ["Search, author only", `/search?author=${author}`],
];
const forAdmins: [string, string][] = [["Statistics, 30 days", "/admin/stats"], ["Statistics, 12 months", "/admin/stats?range=365"]];
const cookies = [["guest", ""], ["member", `sid=${startSession(2)}`], ["administrator", `sid=${startSession(1)}`]];
console.log(`\n${db.value("SELECT COUNT(*) FROM posts").toLocaleString("en")} posts, ${db.value("SELECT COUNT(*) FROM topics").toLocaleString("en")} topics, ${db.value("SELECT COUNT(*) FROM users").toLocaleString("en")} members, database ${(statSync(process.env.FORUM_DB).size / 1e9).toFixed(1)} GB, longest topic ${long.reply_count.toLocaleString("en")} replies`);
console.log(`Node ${process.version}, ${cpus()[0].model}\n\n| Page | Who | First | Median | Slowest of the rest |\n| --- | --- | ---: | ---: | ---: |`);
for (const [who, cookie] of cookies) for (const [name, path] of who === "administrator" ? [...pages, ...forAdmins] : pages) {
  const times: number[] = []; let status = 0;
  for (let i = 0; i < 7; i++) { const s = performance.now(), r = await fetch(base + path, { headers: cookie ? { cookie } : {} }); await r.text(); times.push(performance.now() - s); status = r.status; if (times.reduce((a, b) => a + b) > 1500) break; }
  const rest = times.slice(1).sort((a, b) => a - b), ms = (n: number | undefined) => n === undefined ? "" : `${n < 10 ? n.toFixed(1) : Math.round(n)} ms`;
  console.log(`| ${name}${status === 200 ? "" : ` (${status})`} | ${who} | ${ms(times[0])} | ${ms(rest[Math.floor(rest.length / 2)])} | ${ms(rest.at(-1))} |`);
}
server.close(); server.closeAllConnections(); db.close(); process.exit(0);
