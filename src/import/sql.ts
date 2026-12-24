/** Reads SQL dumps from MySQL, MariaDB and PostgreSQL into a temporary database, without needing either of them. */
import { createReadStream } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { createGunzip } from "node:zlib";
import type { Row } from "../db.ts";

type Value = string | number | null;
const ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", 0: "\0", b: "\b", Z: "\x1a" };
const COPY_ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v" };
const column = (c: string) => c.endsWith("#") ? `"${c.slice(0, -1)}" INTEGER` : `"${c}"`;
const plain = (name: string) => name.trim().replace(/^.*\./, "").replace(/^[`"]|[`"]$/g, "");

/** Splits the dump into statements without comments. After `COPY … FROM stdin` it hands out the lines with the data. */
export async function* statements(path: string): AsyncGenerator<{ sql?: string; copy?: string; postgres: boolean }> {
  const file = createReadStream(path), input = path.endsWith(".gz") ? file.pipe(createGunzip()) : file;
  file.on("error", (e) => input.destroy(e));
  const decoder = new TextDecoder("utf-8");
  let rest = "", at = 0, from = 0, parts = "", quote = "", copying = false, postgres = false, first = true;
  for await (const chunk of input) {
    rest += decoder.decode(chunk, { stream: true });
    if (first && rest.length > 200) { postgres = /PostgreSQL database dump/.test(rest.slice(0, 2000)); first = false; }
    for (;;) {
      if (copying) {
        const end = rest.indexOf("\n", at);
        if (end < 0) break;
        const line = rest.slice(at, end).replace(/\r$/, "");
        at = from = end + 1;
        if (line === "\\.") copying = false; else yield { copy: line, postgres };
        continue;
      }
      // Two characters are kept back, because they may only make sense together with the next part.
      if (at >= rest.length - 2) break;
      const c = rest[at];
      if (quote) {
        if (c === "\\" && !postgres && quote !== "`") at += 2;
        else { if (c === quote) quote = ""; at++; }
      } else if (c === "'" || c === '"' || c === "`") { quote = c; at++; }
      else if ((c === "-" && rest[at + 1] === "-" && /\s/.test(rest[at + 2])) || (c === "#" && !postgres)) {
        const end = rest.indexOf("\n", at);
        if (end < 0) break;
        parts += rest.slice(from, at); at = from = end + 1;
      } else if (c === "/" && rest[at + 1] === "*") {
        const end = rest.indexOf("*/", at + 2);
        if (end < 0) break;
        parts += rest.slice(from, at); at = from = end + 2;
      } else if (c === ";") {
        const sql = (parts + rest.slice(from, at)).trim();
        parts = ""; from = ++at;
        if (!sql) continue;
        if (/^COPY\s[\s\S]*\sFROM\s+stdin/i.test(sql)) { copying = true; const end = rest.indexOf("\n", at); if (end >= 0) at = from = end + 1; else { rest += "\n"; at = from = rest.length; } }
        yield { sql, postgres };
      } else at++;
    }
    if (from > 0) { rest = rest.slice(from); at -= from; from = 0; }
    if (rest.length > 400_000_000) throw new Error("A single statement in this file is larger than 400 MB. Export it with smaller statements.");
  }
  const end = (parts + rest.slice(from)).trim().replace(/;$/, "");
  if (end && !copying) yield { sql: end, postgres };
}

/** Reads `(1,'text',NULL),(2,…)` from position `at`. */
export function* rows(sql: string, at: number, postgres: boolean): Generator<Value[]> {
  const n = sql.length;
  for (;;) {
    while (at < n && sql[at] !== "(") { if (!/[\s,]/.test(sql[at])) return; at++; }
    if (at++ >= n) return;
    const row: Value[] = [];
    for (;;) {
      while (/\s/.test(sql[at])) at++;
      const word = /^(?:_binary|E|_utf8\w*)\s*(?=')/i.exec(sql.slice(at, at + 12))?.[0] ?? "";
      at += word.length;
      if (sql[at] === "'") {
        const slashes = !postgres || /^E/i.test(word);
        let text = "", from = ++at;
        for (;; at++) {
          const c = sql[at];
          if (c === undefined) throw new Error("The file ends in the middle of a value.");
          if (c === "\\" && slashes) { text += sql.slice(from, at) + (ESCAPES[sql[at + 1]] ?? sql[at + 1]); from = ++at + 1; }
          else if (c === "'") { if (sql[at + 1] !== "'") break; text += sql.slice(from, at + 1); from = ++at + 1; }
        }
        row.push(text + sql.slice(from, at++));
        while (at < n && sql[at] !== "," && sql[at] !== ")") at++; // casts such as ::text
      } else {
        const from = at;
        for (let depth = 0; at < n && (depth || (sql[at] !== "," && sql[at] !== ")")); at++) depth += sql[at] === "(" ? 1 : sql[at] === ")" ? -1 : 0;
        const v = sql.slice(from, at).trim();
        row.push(/^null$/i.test(v) ? null : /^true$/i.test(v) ? 1 : /^false$/i.test(v) ? 0 : /^0x[0-9a-f]+$/i.test(v) ? Buffer.from(v.slice(2), "hex").toString("utf8")
          : /^b'[01]+'$/i.test(v) ? parseInt(v.slice(2, -1), 2) : v !== "" && Number.isFinite(Number(v)) && Number.isSafeInteger(Math.trunc(Number(v))) ? Number(v) : v);
      }
      if (sql[at++] !== ",") break;
    }
    yield row;
  }
}
const copyRow = (line: string): Value[] => line.split("\t").map((v) => v === "\\N" ? null
  : v.replace(/\\(?:x([0-9a-fA-F]{1,2})|([0-7]{1,3})|([\s\S]))/g, (_, hex, oct, c) => hex ? String.fromCharCode(parseInt(hex, 16)) : oct ? String.fromCharCode(parseInt(oct, 8)) : COPY_ESCAPES[c] ?? c));

export class Dump {
  readonly db: DatabaseSync;
  prefix = "";
  private tables = new Map<string, string[]>();
  private wanted: Record<string, string>;
  /** `wanted` lists the tables without prefix, each with the columns that are needed. Columns with numbers and yes/no end with #. */
  constructor(path: string, wanted: Record<string, string>) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF");
    this.wanted = wanted;
  }
  /** `core` are tables that every forum of this kind has. They show the prefix. */
  async load(path: string, core: string[], progress: (rows: number) => void = () => {}) {
    const inserts = new Map<string, { run: StatementSync; pick: number[]; number: boolean[] }>(), columns = new Map<string, string[]>();
    const names = Object.keys(this.wanted).sort((a, b) => b.length - a.length);
    const target = (table: string, given?: string[]) => {
      const all = given ?? columns.get(table), key = `${table}|${given?.join() ?? ""}`;
      if (!names.some((n) => table.endsWith(n)) || !all) return undefined;
      let t = inserts.get(key);
      if (!t) {
        const need = [...new Set(names.filter((n) => table.endsWith(n)).flatMap((n) => this.wanted[n].split(" ")))];
        if (!this.tables.has(table)) { this.db.exec(`CREATE TABLE "${table.replaceAll('"', "")}" (${need.map(column).join(", ")})`); this.tables.set(table, need); }
        t = { run: this.db.prepare(`INSERT INTO "${table.replaceAll('"', "")}" VALUES (${need.map(() => "?").join(", ")})`), pick: need.map((c) => all.indexOf(c.replace("#", ""))), number: need.map((c) => c.endsWith("#")) };
        inserts.set(key, t);
      }
      return t;
    };
    let copy: ReturnType<typeof target>, count = 0;
    const put = (t: NonNullable<typeof copy>, row: Value[]) => { t.run.run(...t.pick.map((i, n) => { const v = row[i] ?? null; return t.number[n] ? v === "t" || v === "true" ? 1 : v === "f" || v === "false" ? 0 : v : v === null ? null : String(v); })); if (++count % 50_000 === 0) progress(count); };
    this.db.exec("BEGIN");
    for await (const s of statements(path)) {
      if (s.copy !== undefined) { if (copy) put(copy, copyRow(s.copy)); continue; }
      const sql = s.sql!;
      const create = /^CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([`"\w.$-]+)\s*\(/i.exec(sql);
      if (create) {
        columns.set(plain(create[1]), sql.slice(create[0].length).split(/,\s*\n|\n/).map((l) => /^\s*(?:`([^`]+)`|"([^"]+)"|([a-z_]\w*))\s+\w/i.exec(l)).flatMap((m) => m && !/^(PRIMARY|UNIQUE|KEY|INDEX|CONSTRAINT|FULLTEXT|FOREIGN|CHECK|SPATIAL|EXCLUDE)$/i.test(m[3] ?? "") ? [m[1] ?? m[2] ?? m[3]] : []));
        continue;
      }
      const c = /^COPY\s+([`"\w.$-]+)\s*\(([^)]*)\)/i.exec(sql);
      if (c) { copy = target(plain(c[1]), c[2].split(",").map(plain)); continue; }
      const insert = /^(?:INSERT(?:\s+IGNORE)?|REPLACE)\s+INTO\s+([`"\w.$-]+)\s*(?:\(([^)]*)\)\s*)?VALUES\s*/i.exec(sql.slice(0, 20_000));
      const t = insert && target(plain(insert[1]), insert[2]?.split(",").map(plain));
      if (t) for (const row of rows(sql, insert![0].length, s.postgres)) put(t, row);
    }
    this.db.exec("COMMIT");
    const found = [...this.tables.keys()].filter((t) => t.endsWith(core[0])).map((t) => t.slice(0, -core[0].length)).filter((p) => core.every((c) => this.tables.has(p + c)));
    if (!found.length) throw new Error(`This file doesn't contain the expected tables (${core.map((c) => `…${c}`).join(", ")}).`);
    this.prefix = found.sort((a, b) => a.length - b.length)[0];
    for (const n of names) if (!this.tables.has(this.prefix + n)) { this.db.exec(`CREATE TABLE "${this.prefix}${n}" (${this.wanted[n].split(" ").map(column).join(", ")})`); this.tables.set(this.prefix + n, []); }
  }
  has(table: string) { return !!this.tables.get(this.prefix + table)?.length; }
  /** `{posts}` stands for the table with its prefix. */
  private sql(q: string) { return this.db.prepare(q.replace(/\{(\w+)\}/g, (_, t) => `"${this.prefix}${t}"`)); }
  *each(q: string, ...p: Value[]): Generator<Row> { yield* this.sql(q).iterate(...p) as Iterable<Row>; }
  all(q: string, ...p: Value[]): Row[] { return this.sql(q).all(...p) as Row[]; }
  index(table: string, column: string) { this.db.exec(`CREATE INDEX "i_${table}_${column}" ON "${this.prefix}${table}" ("${column}")`); }
}
