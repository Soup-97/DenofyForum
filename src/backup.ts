/** Makes backups while the forum is running. */
import { config } from "./config.ts";
import { db } from "./db.ts";
import { list, prepare, tidy } from "./backup-files.ts";
import { DAY, HOUR } from "./util.ts";

let running: Promise<string> | undefined;
export function backup(note = ""): Promise<string> {
  if (!config.backupDir) return Promise.reject(new Error("Backups are turned off."));
  return running ??= (async () => {
    const file = prepare(note);
    await db.backup(file.temp);
    const path = file.done();
    tidy();
    return path;
  })().finally(() => { running = undefined; });
}

let retryAt = 0;
/** Once a day, counted from the last backup, so that restarts don't matter. */
export async function dailyBackup(now = Date.now()): Promise<boolean> {
  if (!config.backupDir || now < retryAt || now - (list().find((f) => !f.note)?.at ?? 0) < DAY) return false;
  retryAt = now + HOUR; // after a failure
  await backup();
  retryAt = 0;
  return true;
}
