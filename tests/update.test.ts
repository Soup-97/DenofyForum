import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrations } from "../src/migrations.ts";
import { hashPassword } from "../src/util.ts";

/** Versions of Denofy and the step of the database they came with. Everything since 0.3 can be updated directly. */
const RELEASES: [version: string, step: number][] = [["0.3", 5], ["0.4", 6], ["0.5", 7], ["0.6", 8], ["0.7", 9], ["0.8, first languages", 10], ["0.8", 11], ["0.9, new design", 12], ["0.9", 13], ["1.1", 14], ["1.2, first part", 15], ["1.2, second part", 16], ["1.2", 17], ["1.3", 18]];

const dir = mkdtempSync(join(tmpdir(), "denofy-update-")), hash = await hashPassword("a-long-test-password"), now = Date.now() - 86_400_000;
after(() => rmSync(dir, { recursive: true, force: true }));

/** What the database looks like, without the order of columns and the spelling of the SQL. */
const shape = (d: DatabaseSync) => (d.prepare("SELECT type, name, tbl_name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all() as Record<string, string>[]).map((x) =>
  `${x.type} ${x.name} on ${x.tbl_name}: ${(d.prepare(`PRAGMA ${x.type === "index" ? "index_xinfo" : "table_info"}("${x.name}")`).all() as any[]).map((c) => `${c.name} ${c.type ?? ""} ${c.notnull ?? ""} ${c.dflt_value ?? ""}`).sort().join(", ")}`);

function old(step: number, file: string) {
  const d = new DatabaseSync(file), run = (sql: string, ...p: any[]) => d.prepare(sql).run(...p);
  d.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON");
  for (const sql of migrations.slice(0, step)) d.exec(sql);
  d.exec(`PRAGMA user_version = ${step}`);
  // Only what every version since 0.3 has
  [["Boss", 4], ["Anna", 2], ["Ben", 3]].forEach(([n, g]) => run("INSERT INTO users (username, username_key, email, pass_hash, group_id, created_at, last_seen_at, email_verified_at, post_count) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1)", n, String(n).toLowerCase(), `${n}@mail.example`.toLowerCase(), hash, g, now, now));
  run("INSERT INTO nodes (parent_id, type, title) VALUES (NULL, 'category', 'Workshop')");
  for (const title of ["Tools", "Team only"]) run("INSERT INTO nodes (parent_id, type, title, topic_count, post_count, last_topic_id) VALUES (1, 'forum', ?, 1, 2, 1)", title);
  for (const [node, group, view, write, mod] of [[2, 1, 1, 0, 0], [2, 2, 1, 1, 0], [2, 3, 1, 1, 1], [3, 1, 0, 0, 0], [3, 2, 0, 0, 0], [3, 3, 1, 1, 1]]) run("INSERT INTO permissions VALUES (?, ?, ?, ?, ?, ?)", node, group, view, write, write, mod);
  run("INSERT INTO labels (name, color) VALUES ('Guide', 2)");
  const text = [["Which hammer do I need?", 2], ["The small one", 1]] as const;
  run("INSERT INTO topics (forum_id, user_id, title, created_at, last_post_at, last_user_id, reply_count) VALUES (2, 2, 'Which hammer?', ?, ?, 1, 1)", now, now);
  if ((d.prepare("SELECT COUNT(*) n FROM pragma_table_info('topics') WHERE name = 'label_id'").get() as any).n) run("UPDATE topics SET label_id = 1");
  else run("INSERT INTO topic_labels (topic_id, label_id) VALUES (1, 1)");
  text.forEach(([body, user], i) => {
    run("INSERT INTO posts (topic_id, user_id, body, html, created_at) VALUES (1, ?, ?, ?, ?)", user, body, `<p>${body}</p>`, now + i);
    run("INSERT INTO posts_fts (rowid, title, body) VALUES (?, ?, ?)", i + 1, i ? "" : "Which hammer?", body);
  });
  run("UPDATE topics SET first_post_id = 1, last_post_id = 2, solution_id = 2");
  run("INSERT INTO polls (topic_id, question) VALUES (1, 'Which one?')");
  for (const t of ["Big", "Small"]) run("INSERT INTO poll_options (topic_id, text) VALUES (1, ?)", t);
  run("INSERT INTO poll_votes VALUES (2, 2)");
  run("INSERT INTO reactions VALUES (2, 2, 'like', ?)", now);
  run("INSERT INTO notifications (user_id, actor_id, type, post_id, created_at) VALUES (2, 1, 'reply', 2, ?)", now);
  run("INSERT INTO conversations (title, last_message_id) VALUES ('Hello', 1)");
  for (const u of [1, 2]) run("INSERT INTO conversation_members (conversation_id, user_id) VALUES (1, ?)", u);
  run("INSERT INTO messages (conversation_id, user_id, html, created_at) VALUES (1, 1, '<p>Hi Anna</p>', ?)", now);
  run("INSERT INTO reports (post_id, user_id, reason, created_at) VALUES (2, 2, 'Rude', ?)", now);
  run("INSERT INTO decisions (token, user_id, by_id, kind, reason, points, created_at) VALUES ('t', 2, 1, 'warning', 'Too loud', 1, ?)", now);
  run("INSERT INTO mod_log (user_id, forum_id, action, target, created_at) VALUES (1, 2, 'locked', 'Which hammer?', ?)", now);
  run("INSERT INTO errors VALUES ('h', 'Old error', 'x', 'x', 1, ?, ?)", now, now);
  run("INSERT INTO settings VALUES ('name', 'Old forum')");
  d.close();
}
const visit = (file: string) => new Promise<any>((ok, fail) => execFile(process.execPath, ["--disable-warning=ExperimentalWarning", join(import.meta.dirname, "update-visit.ts")],
  { env: { ...process.env, FORUM_DB: file, GUEST_LIMIT: "0" }, encoding: "utf8", timeout: 60_000 }, (e, out, err) => e ? fail(new Error(`${e.message}\n${out}\n${err}`)) : ok(JSON.parse(out.trim().split("\n").at(-1)!))));

const fresh = new DatabaseSync(":memory:");
for (const sql of migrations) fresh.exec(sql);
const wanted = shape(fresh);

test("The newest step belongs to a version in the list", () => assert.equal(RELEASES.at(-1)![1], migrations.length));

for (const [version, step] of RELEASES) test(`Updating from ${version} keeps everything`, async () => {
  const folder = join(dir, String(step)), file = join(mkdtempSync(folder), "forum.db");
  old(step, file);
  const r = await visit(file);
  assert.deepEqual(r.logins, [303, 303]);
  assert.deepEqual(Object.entries(r.pages).filter(([, s]) => s !== 200), []);
  assert.deepEqual([r.reply, r.shows, r.found, r.errors], [303, [], true, []]);
  assert.equal(r.hidden, 404, "the forum of the team stays hidden");
  const d = new DatabaseSync(file, { readOnly: true });
  assert.deepEqual(shape(d), wanted, "the same tables as in a new forum");
  assert.deepEqual(d.prepare("PRAGMA foreign_key_check").all(), []);
  assert.equal(Object.values(d.prepare("PRAGMA integrity_check").get()!)[0], "ok");
  assert.equal((d.prepare("SELECT value FROM settings WHERE key = 'name'").get() as any).value, "Old forum");
  assert.deepEqual((d.prepare("SELECT (SELECT COUNT(*) FROM poll_votes) v, (SELECT COUNT(*) FROM messages) m, (SELECT COUNT(*) FROM decisions) w, (SELECT COUNT(*) FROM reports) r").get()), Object.assign(Object.create(null), { v: 1, m: 1, w: 1, r: 1 }));
  d.close();
  const copies = readdirSync(join(file, ".."), { recursive: true }).filter((f) => String(f).includes(`before-update-${step}`));
  assert.equal(copies.length, step === migrations.length ? 0 : 1, "a copy of the old database");
});
