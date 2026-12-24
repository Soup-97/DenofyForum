/** Releases: versions, the signed description, and unpacking. Knows neither the database nor the settings, because the updater uses it as root. */
import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { REASONS, type Reason } from "./update-texts.ts";

export const RELEASES_URL = "https://github.com/Soup-97/DenofyForum/releases";
export const MAX_ARCHIVE = 100_000_000, MAX_UNPACKED = 400_000_000;

/** `code` is for people, `detail` for the log. */
export class Refusal extends Error {
  readonly code: Reason; readonly detail: string;
  constructor(code: Reason, detail = "") { super(REASONS[code]); this.code = code; this.detail = detail; }
}

const VERSION = /^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/;
export const isVersion = (v: unknown): v is string => typeof v === "string" && VERSION.test(v);
/** Below 0 if `a` is older, 0 if both are the same. */
export function compare(a: string, b: string): number {
  const [x, y] = [a, b].map((v) => { const m = VERSION.exec(v); if (!m) throw new Error(`“${v}” is not a version.`); return m.slice(1).map(Number); });
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

export interface Notes { title: string; items: string[] }
export interface Manifest {
  version: string; date: string; security: boolean; minNode: string; file: string; size: number; sha256: string; unpacked: number; notes: Notes[];
  /** The Node.js this release was made with, with the hashes of the official archives. */
  node?: { version: string; "linux-x64": string; "linux-arm64": string };
}
const HASH = /^[0-9a-f]{64}$/;
/** Reads a description whose signature has been checked. Strict all the same. */
export function parseManifest(text: string): Manifest {
  let x: any;
  try { x = JSON.parse(text); } catch { throw new Refusal("manifest", "not JSON"); }
  const bad = (what: string) => new Refusal("manifest", what), line = (s: unknown, max: number) => String(s).replace(/\p{Cc}+/gu, " ").slice(0, max);
  if (x?.name !== "denofy" || x.format !== 1) throw bad("made for another program or another version of the updater");
  if (!isVersion(x.version)) throw bad("version");
  if (x.file !== `denofy-${x.version}.tar.gz`) throw bad("file");
  if (!HASH.test(x.sha256) || !Number.isInteger(x.size) || x.size < 1 || x.size > MAX_ARCHIVE || !Number.isInteger(x.unpacked) || x.unpacked < 1 || x.unpacked > MAX_UNPACKED) throw bad("size or hash");
  if (!isVersion(x.minNode)) throw bad("minNode");
  if (typeof x.date !== "string" || !/^\d{4}-\d\d-\d\d$/.test(x.date)) throw bad("date");
  if (x.node !== undefined && !(isVersion(x.node?.version) && HASH.test(x.node["linux-x64"]) && HASH.test(x.node["linux-arm64"]))) throw bad("node");
  const notes: Notes[] = (Array.isArray(x.notes) ? x.notes : []).slice(0, 10).map((n: any) => ({ title: line(n?.title ?? "", 60), items: (Array.isArray(n?.items) ? n.items : []).slice(0, 40).map((i: unknown) => line(i, 500)) }));
  return { version: x.version, date: x.date, security: x.security === true, minNode: x.minNode, file: x.file, size: x.size, sha256: x.sha256, unpacked: x.unpacked, notes, ...(x.node ? { node: { version: x.node.version, "linux-x64": x.node["linux-x64"], "linux-arm64": x.node["linux-arm64"] } } : {}) };
}

/** Throws unless one of the keys signed exactly these bytes. No key means no. */
export function checkSignature(data: Uint8Array, signature: string, keys: string[]) {
  if (!keys.length) throw new Refusal("unsigned");
  const given = Buffer.from(signature.trim(), "base64");
  const fits = given.length === 64 && keys.some((k) => {
    const raw = Buffer.from(k, "base64");
    if (raw.length !== 32) return false;
    const key = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), raw]), format: "der", type: "spki" });
    return verifySignature(null, data, key, given);
  });
  if (!fits) throw new Refusal("signature");
}

type Get = (address: string, o?: { max?: number; minutes?: number }) => Promise<Buffer>;
/** The newest release. The signature is always fetched for the version named in the description, so both fit while a new one appears. */
export async function newest(base: string, keys: string[], get: Get): Promise<Manifest> {
  if (!keys.length) throw new Refusal("unsigned"); // before anything leaves this server
  const data = await get(`${base}/latest/download/release.json`, { max: 200_000 });
  let version: unknown;
  try { version = JSON.parse(data.toString("utf8")).version; } catch { /* below */ }
  if (!isVersion(version)) throw new Refusal("manifest", "version");
  checkSignature(data, (await get(`${base}/download/v${version}/release.json.sig`, { max: 1000 })).toString("utf8"), keys);
  return parseManifest(data.toString("utf8"));
}
export function checkArchive(m: { size?: number; sha256: string }, data: Uint8Array) {
  if (m.size !== undefined && data.length !== m.size) throw new Refusal("hash", `${data.length} bytes instead of ${m.size}`);
  const is = createHash("sha256").update(data).digest("hex");
  if (is !== m.sha256) throw new Refusal("hash", `${is} instead of ${m.sha256}`);
}

/* ---------- Archives ---------- */

export interface Entry { path: string; data: Buffer; exec: boolean }
/**
 * Reads a .tar.gz made by tools/release.ts. Everything has to be a plain file or folder below `top`.
 * Links, devices, absolute paths, “..”, names given twice and extensions of the format are refused, not skipped.
 */
export function readArchive(gz: Uint8Array, top: string, max = MAX_UNPACKED): Entry[] {
  const no = (why: string) => new Refusal("archive", why);
  let tar: Buffer;
  try { tar = gunzipSync(gz, { maxOutputLength: max + 20_000_000 }); } catch (e) { throw no(e instanceof Error ? e.message : "gzip"); }
  const out: Entry[] = [], files = new Set<string>(), folders = new Set<string>();
  let at = 0, total = 0;
  for (;;) {
    if (at + 512 > tar.length) throw no("the end is missing");
    const h = tar.subarray(at, at + 512);
    if (h.every((b) => b === 0)) break;
    const text = (from: number, n: number) => { const s = h.subarray(from, from + n), end = s.indexOf(0); return s.subarray(0, end < 0 ? n : end).toString("latin1"); };
    const number = (from: number, n: number) => { const s = text(from, n).trim(); if (!/^[0-7]{1,12}$/.test(s)) throw no("a number"); return parseInt(s, 8); };
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
    if (sum !== number(148, 8)) throw no("a checksum");
    const type = text(156, 1) || "0", size = number(124, 12), prefix = text(345, 155), full = (prefix ? `${prefix}/` : "") + text(0, 100);
    if (type !== "0" && type !== "5") throw no(`type ${JSON.stringify(type)}: ${JSON.stringify(full)}`);
    const parts = (type === "5" ? full.replace(/\/$/, "") : full).split("/");
    if (parts[0] !== top || parts.some((p) => !/^[A-Za-z0-9._-]+$/.test(p) || p === "." || p === "..")) throw no(JSON.stringify(full));
    const path = parts.slice(1).join("/"), key = path.toLowerCase();
    if (type === "5") { if (size) throw no(full); }
    else {
      if (!path || files.has(key)) throw no(`twice: ${full}`);
      if (at + 512 + size > tar.length) throw no("cut off");
      if ((total += size) > max || files.size > 20_000) throw no("too much");
      files.add(key);
      out.push({ path, data: tar.subarray(at + 512, at + 512 + size), exec: (number(100, 8) & 0o100) !== 0 });
    }
    for (let i = parts.length - 1; i > 1; i--) folders.add(parts.slice(1, i).join("/").toLowerCase());
    at += 512 + Math.ceil(size / 512) * 512;
  }
  for (const f of files) if (folders.has(f)) throw no(`file and folder: ${f}`);
  return out;
}
/** Writes into a new folder. It must not exist yet, so nothing can be waiting in it. */
export function unpack(entries: Entry[], folder: string) {
  mkdirSync(folder, { mode: 0o755 });
  for (const e of entries) {
    const to = join(folder, e.path);
    mkdirSync(dirname(to), { recursive: true, mode: 0o755 });
    writeFileSync(to, e.data, { flag: "wx", mode: e.exec ? 0o755 : 0o644 });
  }
}
