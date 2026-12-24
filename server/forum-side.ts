/** Runs as the user of the forum and tells the updater about the database, which root doesn't touch itself. */
import { existsSync, mkdirSync, statfsSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "../src/config.ts";

const size = (p: string) => existsSync(p) ? statSync(p).size : 0, free = (dir: string) => { mkdirSync(dir, { recursive: true, mode: 0o700 }); const s = statfsSync(dir); return s.bavail * s.bsize; };
let step = 0;
if (existsSync(config.dbPath)) {
  const d = new DatabaseSync(config.dbPath);
  try { step = Number(Object.values(d.prepare("PRAGMA user_version").get() as object)[0]); } finally { d.close(); }
}
const data = dirname(config.dbPath);
console.log(`\n${JSON.stringify({ step, size: size(config.dbPath) + size(`${config.dbPath}-wal`), free: Math.min(free(data), free(config.backupDir || data)), port: config.port, host: config.host })}`);
