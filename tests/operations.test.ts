import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Browser, listen } from "./browser.ts";

const dir = mkdtempSync(join(tmpdir(), "denofy-"));
const file = join(dir, "forum.db"), backups = join(dir, "backups");
Object.assign(process.env, { FORUM_DB: file, TRUST_PROXY: "1", GUEST_LIMIT: "10" });
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const { get } = await import("../src/http.ts");
const { emit, on } = await import("../src/hooks.ts");
const { backup, dailyBackup } = await import("../src/backup.ts");
const files = await import("../src/backup-files.ts");
const { migrations } = await import("../src/migrations.ts");
const { errors, expireErrors } = await import("../src/errors.ts");
const { network, state } = await import("../src/guard.ts");

const PW = "a-long-test-password", DAY = 86400_000;
const guest = new Browser(), admin = new Browser(), anna = new Browser();
let ip = 1;
const from = (n: number | string = ip++, more = {}) => ({ "x-forwarded-for": typeof n === "string" ? n : `198.51.100.${n}`, ...more });
const visit = (path: string, headers = from()) => guest.send("GET", path, undefined, headers);
const run = (script: string, args: string[] = [], env = {}) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", `src/${script}`, ...args], { encoding: "utf8", env: { ...process.env, ...env } });

get("/broken/:token", () => { throw new Error("Boom 42"); });

before(async () => {
  await listen(server);
  await admin.post("/setup", { username: "Boss", email: "boss@mail.example", password: PW }, from());
  await anna.post("/register", { username: "Anna", email: "anna@mail.example", password: PW }, from());
});
after(() => { server.close(); server.closeAllConnections(); try { db.close(); } catch { /* closed by a test */ } rmSync(dir, { recursive: true, force: true }); });

test("Health check works without an account and says nothing more", async () => {
  assert.equal((await visit("/health")).text, '{"ok":true}');
});

test("Errors are logged once, without secrets, for administrators only", async () => {
  const log = console.error; console.error = () => {};
  for (const token of ["secret-1", "secret-2"]) {
    const r = await visit(`/broken/${token}`);
    assert.equal(r.status, 500);
    assert.doesNotMatch(r.text, /Boom/);
  }
  on("user.registered", () => { throw new Error("Extension fails"); });
  emit("user.registered", { userId: 1 });
  await new Promise((ok) => setTimeout(ok, 10));
  console.error = log;
  const list = errors();
  assert.equal(list.length, 2);
  const e = list.find((x) => x.place === "GET /broken/:token")!;
  assert.equal(e.count, 2);
  assert.doesNotMatch(JSON.stringify(list), /secret-/);
  assert.equal((await anna.get("/admin/system")).status, 403);
  assert.match((await admin.get("/admin/system")).text, /Boom 42/);
  assert.equal(expireErrors(Date.now() + 31 * DAY).changes, 2);
});

test("Maintenance: administrators work on, everybody else waits", async () => {
  assert.equal((await anna.post("/admin/system/maintenance", { on: "1" })).status, 403);
  await admin.post("/admin/system/maintenance", { on: "1", text: "Moving <house>" });
  for (const r of [await visit("/"), await anna.get("/"), await anna.post("/new/read")]) {
    assert.equal(r.status, 503);
    assert.equal(r.headers["retry-after"], "600");
    assert.match(r.text, /Moving &lt;house&gt;/);
  }
  for (const path of ["/health", "/robots.txt", "/login", "/static/style.css"]) assert.equal((await visit(path)).status, 200, path);
  assert.match((await admin.get("/")).text, /Maintenance mode is on/);
  const again = new Browser();
  assert.equal((await again.post("/login", { name: "Boss", password: PW }, from())).status, 303);
  assert.equal((await again.get("/")).status, 200);
  db.run("INSERT OR REPLACE INTO settings VALUES ('staff2fa', '1')"); // rights on hold, but not locked out
  assert.equal((await again.get("/account/security")).status, 200);
  db.run("DELETE FROM settings WHERE key = 'staff2fa'");
  await admin.post("/admin/system/maintenance", { on: "0" });
  assert.equal((await anna.get("/")).status, 200);
});

test("Crawlers: names, speed and overload", async () => {
  const bot = "Mozilla/5.0 (compatible; GPTBot/1.2)";
  assert.equal((await visit("/", from(ip++, { "user-agent": bot }))).status, 403);
  assert.equal((await visit("/robots.txt", from(ip++, { "user-agent": bot }))).status, 200);
  assert.equal((await visit("/", from(ip++, { "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1)" }))).status, 200);
  await admin.post("/admin", { name: "F", blockAi: "0", indexing: "1", blockedAgents: "NastyBot\nab" });
  assert.equal((await visit("/", from(ip++, { "user-agent": bot }))).status, 200);
  assert.equal((await visit("/", from(ip++, { "user-agent": "nastybot 3" }))).status, 403);
  assert.equal((await visit("/", from(ip++, { "user-agent": "absolutely normal" }))).status, 200); // too short to be meant

  for (let i = 0; i < 10; i++) assert.equal((await visit("/login", from("203.0.113.9"))).status, 200);
  const r = await visit("/login", from("203.0.113.9"));
  assert.equal(r.status, 429);
  assert.equal(r.headers["retry-after"], "60");
  assert.equal((await visit("/login", from("203.0.113.10"))).status, 200);
  for (let i = 0; i < 12; i++) assert.equal((await anna.send("GET", "/", undefined, from("203.0.113.9"))).status, 200); // members have no limit
  assert.equal((await guest.send("GET", "/", undefined, { ...from("203.0.113.9"), cookie: "sid=made-up" })).status, 429);

  assert.equal(network("2001:db8:0:1::5"), network("2001:DB8:0000:0001:ffff:1:2:3"));
  assert.notEqual(network("2001:db8:0:1::5"), network("2001:db8:0:2::5"));
  assert.equal(network("::ffff:192.0.2.1"), "192.0.2.1");

  state.overloaded = true;
  assert.equal((await visit("/")).status, 503);
  assert.equal((await visit("/login")).status, 200);
  assert.equal((await anna.get("/")).status, 200);
  state.overloaded = false;
});

test("Backups: made while running, complete, private, and only once a day", async () => {
  assert.equal(await dailyBackup(), true);
  assert.equal(await dailyBackup(), false);
  const [f] = files.list();
  assert.equal(statSync(f.path).mode & 0o777, 0o600);
  const copy = new DatabaseSync(f.path, { readOnly: true });
  assert.equal((copy.prepare("SELECT COUNT(*) n FROM users").get() as any).n, 2);
  copy.close();
  assert.equal((await admin.post("/admin/system/backup")).status, 303);
  assert.equal((await anna.post("/admin/system/backup")).status, 403);
  assert.equal(readdirSync(backups).filter((n) => !/^forum-[\w-]+\.db$/.test(n)).length, 0);
  assert.equal(await dailyBackup(Date.now() + 25 * 3600_000), true);
});

test("Old backups: a week in full, then one per week, never the last one", () => {
  const start = Date.UTC(2026, 0, 1);
  let kept: any[] = [];
  for (let d = 0; d < 120; d++) {
    const at = start + d * DAY;
    kept.push({ name: String(d), path: "", at, size: 0, note: "" });
    const old = new Set(files.outdated(kept, at));
    kept = kept.filter((f) => !old.has(f));
  }
  const ages = kept.map((f) => (start + 119 * DAY - f.at) / DAY);
  assert.deepEqual(ages.filter((a) => a <= 7).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.ok(ages.filter((a) => a > 7).length >= 4 && ages.every((a) => a <= 35), String(ages));
  assert.equal(files.outdated([kept[0]], start + 999 * DAY).length, 0);
});

test("Restoring: refuses while running, brings everything back, logs everyone out", async () => {
  db.run("INSERT INTO mailings (by_id, way, kind, title, body, state, created_at) VALUES (1, 'message', 'news', 'Half sent', 'x', 'sending', 1)");
  const saved = await backup();
  await anna.post("/account", { title: "Changed afterwards" });
  const busy = run("restore.ts", [saved]);
  assert.equal(busy.status, 1);
  assert.match(busy.stderr, /still running/);
  assert.equal(db.value("SELECT title FROM users WHERE username = 'Anna'"), "Changed afterwards");
  db.close();

  const junk = join(dir, "junk.db");
  writeFileSync(junk, "not a database at all, just some text that is long enough");
  assert.equal(run("restore.ts", [junk]).status, 1);
  const newer = join(dir, "newer.db");
  copyFileSync(saved, newer);
  const n = new DatabaseSync(newer); n.exec("PRAGMA user_version = 999"); n.close();
  assert.match(run("restore.ts", [newer]).stderr, /newer version/);

  const r = run("restore.ts", [saved.split("/").at(-1)!]); // the name is enough
  assert.equal(r.status, 0, r.stderr);
  const live = new DatabaseSync(file);
  assert.equal((live.prepare("SELECT title FROM users WHERE username = 'Anna'").get() as any).title, "");
  assert.equal((live.prepare("SELECT COUNT(*) n FROM sessions").get() as any).n, 0);
  assert.equal((live.prepare("SELECT state FROM mailings").get() as any).state, "stopped", "an old list of recipients must not start again by itself");
  live.close();
  const before = files.list().find((f) => f.note === "before-restore")!;
  const old = new DatabaseSync(before.path, { readOnly: true });
  assert.equal((old.prepare("SELECT title FROM users WHERE username = 'Anna'").get() as any).title, "Changed afterwards");
  old.close();

  // A broken live database is exactly when a backup is needed
  writeFileSync(file, "garbage ".repeat(500));
  assert.equal(run("restore.ts", [saved]).status, 0);
  assert.equal(run("make-backup.ts").status, 0);
});

test("Updates: a copy is made first, and newer databases are refused", () => {
  const old = join(dir, "old", "forum.db");
  files.restore(files.list().find((f) => !f.note)!.path, old);
  const d = new DatabaseSync(old);
  for (const t of d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'posts_fts%'").all() as any[]) { d.exec("PRAGMA foreign_keys = OFF"); d.exec(`DROP TABLE "${t.name}"`); }
  d.exec("DROP TABLE posts_fts");
  for (const m of migrations.slice(0, 4)) d.exec(m);
  d.exec("PRAGMA user_version = 4; INSERT INTO settings VALUES ('name', 'Old forum')");
  d.close();
  const r = run("make-backup.ts", [], { FORUM_DB: old, BACKUP_DIR: "" });
  assert.equal(r.status, 0, r.stderr);
  const copies = files.list(join(dir, "old", "backups"));
  assert.ok(copies.some((f) => f.note === "before-update-4"));
  const now = new DatabaseSync(old);
  assert.equal((now.prepare("PRAGMA user_version").get() as any).user_version, migrations.length);
  assert.equal((now.prepare("SELECT value FROM settings WHERE key = 'name'").get() as any).value, "Old forum");
  now.exec("PRAGMA user_version = 999"); now.close();
  assert.match(run("make-backup.ts", [], { FORUM_DB: old }).stderr, /newer version/);
  assert.ok(existsSync(old));
});
