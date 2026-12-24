/** Backup files: naming, checking, tidying up, restoring. Must not import db.ts, which would open the live database. */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "./config.ts";
import { migrations } from "./migrations.ts";
import { DAY } from "./util.ts";

const NAME = /^forum-(\d{4})-(\d\d)-(\d\d)-(\d\d)(\d\d)(\d\d)(-[a-z0-9-]+)?\.db$/;
export interface BackupFile { name: string; path: string; at: number; size: number; note: string }

/** forum-2026-12-24-113000.db, in UTC. `note` says why it was made. */
export const fileName = (at = Date.now(), note = "") => `forum-${new Date(at).toISOString().slice(0, 19).replace("T", "-").replaceAll(":", "")}${note && "-" + note}.db`;

export function list(dir = config.backupDir): BackupFile[] {
  if (!dir || !existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const m = NAME.exec(name);
    if (!m) return [];
    const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
    return [{ name, path: join(dir, name), at: Date.UTC(y, mo - 1, d, h, mi, s), size: statSync(join(dir, name)).size, note: (m[7] ?? "").slice(1) }];
  }).sort((a, b) => b.at - a.at);
}

/** Everything from the last week, then one per calendar week for four more weeks. The newest one always stays, not counting databases someone replaced. */
export function outdated(files: BackupFile[], now = Date.now()): BackupFile[] {
  const weeks = new Set<number>();
  const newest = files.filter((f) => f.note !== "before-restore").sort((a, b) => b.at - a.at)[0];
  return [...files].sort((a, b) => a.at - b.at).filter((f) => {
    const age = now - f.at;
    if (f === newest || age <= 7 * DAY) return false;
    if (age > 35 * DAY) return true;
    // The oldest of a week stays. Its week never changes, so it can't be replaced later.
    const week = Math.floor(f.at / (7 * DAY));
    if (weeks.has(week)) return true;
    weeks.add(week);
    return false;
  });
}
export function tidy(now = Date.now()) { for (const f of outdated(list(), now)) rmSync(f.path, { force: true }); }

/** Opens the copy and checks it from front to back. Throws if it can't be used. */
export function verify(path: string) {
  if (!existsSync(path)) throw new Error(`${path} doesn't exist.`);
  const copy = new DatabaseSync(path, { readOnly: true });
  try {
    const one = (sql: string) => Object.values(copy.prepare(sql).get() as object)[0];
    if (one("PRAGMA integrity_check") !== "ok") throw new Error("The file is damaged.");
    const version = Number(one("PRAGMA user_version"));
    if (!version || !one("SELECT COUNT(*) FROM sqlite_master WHERE name = 'users'")) throw new Error("This is not a Denofy database.");
    if (version > migrations.length) throw new Error("This backup comes from a newer version of Denofy. Update first.");
  } finally { copy.close(); }
}
/** A place for a new backup, readable only by the user running the server. */
export function prepare(note = ""): { temp: string; done: () => string } {
  mkdirSync(config.backupDir, { recursive: true, mode: 0o700 });
  const path = join(config.backupDir, fileName(Date.now(), note)), temp = path + ".part";
  rmSync(temp, { force: true });
  return { temp, done() {
    chmodSync(temp, 0o600);
    const copy = new DatabaseSync(temp);
    copy.exec("PRAGMA journal_mode = DELETE"); // one single file, without -wal and -shm next to it
    copy.close();
    verify(temp);
    renameSync(temp, path);
    return path;
  } };
}

/** The backups may be on another disk, where renaming is not possible. */
function move(from: string, to: string) {
  try { renameSync(from, to); } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
    copyFileSync(from, to); rmSync(from);
  }
}
const locked = (e: unknown) => /locked|busy/i.test(e instanceof Error ? e.message : "");
/**
 * Puts a backup in place of the current database, which is kept next to the backups.
 * Everybody has to log in again, and mail that was waiting back then is not sent.
 * `fresh`: the backup was made a moment ago, and nothing has happened since. Then all of that stays as well.
 */
export function restore(from: string, target = config.dbPath, fresh = false): string {
  verify(from);
  let kept = "";
  if (existsSync(target)) {
    try {
      const live = new DatabaseSync(target);
      try {
        // Only possible while nobody else has the database open. Also merges the -wal file.
        const mode = Object.values(live.prepare("PRAGMA journal_mode = DELETE").get() as object)[0];
        if (mode !== "delete") throw new Error("database is locked");
      } finally { live.close(); }
    } catch (e) {
      if (locked(e)) throw new Error("The forum is still running. Stop it first.");
      console.error("The current database can't be read. It is kept as it is."); // probably why someone restores
    }
  }
  mkdirSync(dirname(target), { recursive: true });
  const temp = join(dirname(target), basename(target) + ".part");
  copyFileSync(from, temp);
  chmodSync(temp, 0o600);
  const copy = new DatabaseSync(temp);
  const has = (t: string) => copy.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  if (!fresh) for (const t of ["sessions", "login_challenges", "password_resets", "email_tokens", "mail_queue"]) if (has(t)) copy.exec(`DELETE FROM ${t}`);
  // Since the backup, more people have got them than it knows. An administrator decides about the rest.
  if (has("mailings")) copy.exec("UPDATE mailings SET state = 'stopped' WHERE state = 'sending'");
  copy.close();
  // Only now touch the live database, when nothing can go wrong with the copy anymore.
  if (existsSync(target)) {
    mkdirSync(config.backupDir || dirname(target), { recursive: true, mode: 0o700 });
    kept = join(config.backupDir || dirname(target), fileName(Date.now(), "before-restore"));
    for (const end of ["", "-wal", "-shm"]) if (existsSync(target + end)) move(target + end, kept + end);
  }
  renameSync(temp, target);
  return kept;
}
