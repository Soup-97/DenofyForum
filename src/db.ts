import { DatabaseSync, backup, type StatementSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { config } from "./config.ts";
import { prepare as prepareBackup } from "./backup-files.ts";
import { migrations } from "./migrations.ts";

export type Row = Record<string, any>;
type Param = string | number | bigint | null | Uint8Array;

if (config.dbPath !== ":memory:") mkdirSync(dirname(config.dbPath), { recursive: true });

const conn = new DatabaseSync(config.dbPath);
conn.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;");

const cache = new Map<string, StatementSync>();
function prepare(sql: string): StatementSync {
  let stmt = cache.get(sql);
  if (!stmt) {
    stmt = conn.prepare(sql);
    cache.set(sql, stmt);
  }
  return stmt;
}

export const db = {
  all: (sql: string, ...params: Param[]): Row[] => prepare(sql).all(...params) as Row[],
  get: (sql: string, ...params: Param[]): Row | undefined => prepare(sql).get(...params) as Row | undefined,
  /** First column of the first row, for COUNT and the like. */
  value: (sql: string, ...params: Param[]): any => Object.values((prepare(sql).get(...params) as Row) ?? {})[0],
  run: (sql: string, ...params: Param[]) => {
    const r = prepare(sql).run(...params);
    return { id: Number(r.lastInsertRowid), changes: Number(r.changes) };
  },
  /** Several statements at once, for creating tables. */
  exec: (sql: string) => conn.exec(sql),
  /** All or nothing. `fn` must be synchronous. */
  tx<T>(fn: () => T): T {
    if (conn.isTransaction) return fn();
    conn.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      conn.exec("COMMIT");
      return result;
    } catch (e) {
      conn.exec("ROLLBACK");
      throw e;
    }
  },
  /** Copies the database while it is in use. */
  backup: (path: string) => backup(conn, path),
  close: () => conn.close(),
};

async function migrate() {
  const current = Number(Object.values(conn.prepare("PRAGMA user_version").get() as Row)[0]);
  if (current > migrations.length) throw new Error("This database was used with a newer version of Denofy. Update Denofy, or restore an older backup.");
  if (current && current < migrations.length && config.backupDir) {
    const file = prepareBackup(`before-update-${current}`);
    await backup(conn, file.temp); // not VACUUM INTO, which Deno only allows with all rights
    console.log(`Updating the database. A copy of the old one is in ${file.done()}`);
  }
  for (let v = current; v < migrations.length; v++) {
    db.tx(() => {
      conn.exec(migrations[v]);
      conn.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
}
await migrate();
