/**
 * Pictures from other sites through this server, so that those sites don't learn who reads here.
 * Posts keep the original addresses. Only pages show others, signed by this server, so nobody can use it to fetch whatever they like.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { config } from "./config.ts";
import { db, type Row } from "./db.ts";
import { fetchFile, type FetchRules } from "./fetch.ts";
import { esc } from "./html.ts";
import { readImage } from "./images.ts";
import { saveSettings, settings } from "./settings.ts";
import { DAY, MIN } from "./util.ts";

export const MAX_BYTES = 10_000_000;
const MAX_PIXELS = 60_000_000, UNUSED = 30 * DAY, REFRESH = 30 * DAY;
export const isOn = () => settings().outsidePictures === "1";
/** Tests reach their own small server this way. */
export const rules: FetchRules = {};

/* ---------- Addresses ---------- */

/** Made when it is first needed. Whoever knows it could let this server fetch any picture. */
function secret(): string {
  const s = settings().pictureSecret;
  if (s) return s;
  const fresh = randomBytes(32).toString("base64url");
  saveSettings({ pictureSecret: fresh });
  return fresh;
}
const sign = (url: string, key: string) => createHmac("sha256", key).update(url).digest().subarray(0, 18);
export const signed = (url: string, key = secret()) => `/picture/${sign(url, key).toString("base64url")}/${Buffer.from(url).toString("base64url")}`;
/** The original address, or nothing if this server didn't sign it. */
export function original(signature: string, coded: string): string {
  const url = Buffer.from(coded, "base64url").toString("utf8"), a = Buffer.from(signature, "base64url"), b = sign(url, secret());
  return a.length === b.length && timingSafeEqual(a, b) ? url : "";
}
const isOwn = (url: string) => url.startsWith(config.siteUrl + "/");
const plain = (s: string) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, n) => (({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" }) as Record<string, string>)[n]);
/** For everything that a browser shows. Feeds, emails, exports and the API keep the original addresses. */
export function throughUs(markup: string): string {
  if (!markup.includes('src="https://') || !isOn()) return markup;
  const key = secret();
  return markup.replace(/(<img\s(?:[^>]{0,500}?\s)?src=")(https:\/\/[^"]{1,2500})"/g, (all, before, url) => { const u = plain(url); return isOwn(u) ? all : `${before}${esc(signed(u, key))}"`; });
}
/** Browsers then load no picture from elsewhere, not even by mistake. Only what the administration's own CSS names stays possible. */
export function imageSources(): string {
  const s = settings();
  if (s.outsidePictures !== "1") return "'self' https: data: blob:";
  const hosts = new Set([...s.css.matchAll(/https:\/\/([a-z0-9.-]{1,200}(?::\d{1,5})?)(?=[\/"')\s])/gi)].map((m) => `https://${m[1].toLowerCase()}`));
  return ["'self' data: blob:", ...[...hosts].slice(0, 20)].join(" ");
}

/* ---------- Copies ---------- */

const folder = config.dbPath === ":memory:" ? join(config.filesDir, "outside") : join(dirname(config.dbPath), "pictures");
const NAME = /^([\w-]{43})\.(jpg|png|gif|webp)$/;
const file = (hash: string, ext: string) => join(folder, hash.slice(0, 2).toLowerCase(), `${hash}.${ext}`);
const MIME: Record<string, string> = { jpg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp" };
const maxBytes = () => Math.max(10, Number(settings().pictureCache) || 500) * 1_000_000;
export const used = () => db.get("SELECT COUNT(*) n, COALESCE(SUM(size), 0) size FROM outside_pictures WHERE ext <> ''") as { n: number; size: number };

function drop(x: Row) { if (x.ext) rmSync(file(x.hash, x.ext), { force: true }); db.run("DELETE FROM outside_pictures WHERE hash = ?", x.hash); }
/** Makes room, the longest unused first. */
function makeRoom(limit = maxBytes()) {
  let size = used().size;
  while (size > limit) for (const x of db.all("SELECT * FROM outside_pictures WHERE ext <> '' ORDER BY used_at LIMIT 50")) { if (size <= limit * 0.9) return; drop(x); size -= x.size; }
}
export function cleanUp(now = Date.now()) {
  for (const x of db.all("SELECT * FROM outside_pictures WHERE used_at < ? LIMIT 1000", now - (isOn() ? UNUSED : DAY))) drop(x);
  makeRoom();
}
export const empty = () => { for (const x of db.all("SELECT * FROM outside_pictures")) drop(x); };
/** Files nobody knows, for example after a backup was restored. */
export function reconcile() {
  if (!existsSync(folder)) return;
  for (const part of readdirSync(folder)) if (/^[\w-]{2}$/.test(part)) for (const name of readdirSync(join(folder, part))) {
    const m = NAME.exec(name);
    if ((m && !db.get("SELECT 1 FROM outside_pictures WHERE hash = ? AND ext = ?", m[1], m[2])) || (name.endsWith(".part") && statSync(join(folder, part, name)).mtimeMs < Date.now() - 10 * MIN)) rmSync(join(folder, part, name), { force: true });
  }
}

/* ---------- Fetching ---------- */

export class Busy extends Error {}
const PARALLEL = 6, WAITING = 60;
let active = 0;
const queue: (() => void)[] = [], underway = new Map<string, Promise<Row>>();
async function turn<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= PARALLEL) {
    if (queue.length >= WAITING) throw new Busy("Too many pictures at once");
    await new Promise<void>((ok) => queue.push(ok)); // the place is handed over, not given back
  } else active++;
  try { return await fn(); } finally { const next = queue.shift(); if (next) next(); else active--; }
}
async function load(url: string, hash: string, old?: Row): Promise<Row> {
  let status = 0;
  try {
    const r = await fetchFile(url, { ...rules, max: MAX_BYTES, headers: { Accept: "image/webp,image/png,image/jpeg,image/gif" } });
    status = r.status;
    if (r.status !== 200) throw new Error(`Status ${r.status}`);
    // What it is, the content decides, never the other server. Place and time of a photo are removed on the way.
    const image = readImage(r.body);
    if (!image || image.width * image.height > MAX_PIXELS || !MIME[image.ext]) throw new Error("Not a picture");
    const to = file(hash, image.ext), temp = `${to}.${randomBytes(4).toString("hex")}.part`;
    mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
    await writeFile(temp, image.data, { mode: 0o600 });
    await rename(temp, to);
    if (old?.ext && old.ext !== image.ext) rmSync(file(hash, old.ext), { force: true });
    const now = Date.now();
    db.run("INSERT INTO outside_pictures VALUES (?1, ?2, ?3, ?4, ?4, 0) ON CONFLICT DO UPDATE SET ext = ?2, size = ?3, fetched_at = ?4, used_at = ?4, fails = 0", hash, image.ext, image.data.length, now);
    makeRoom();
  } catch {
    // A copy survives if the other site is only out of order, but not if the picture was removed there
    if (old?.ext && status !== 404 && status !== 410) db.run("UPDATE outside_pictures SET fetched_at = ? WHERE hash = ?", Date.now() - REFRESH + DAY, hash);
    else {
      if (old?.ext) rmSync(file(hash, old.ext), { force: true });
      db.run("INSERT INTO outside_pictures VALUES (?1, '', 0, ?2, ?2, 1) ON CONFLICT DO UPDATE SET ext = '', size = 0, fetched_at = ?2, used_at = ?2, fails = fails + 1", hash, Date.now());
    }
  }
  return db.get("SELECT * FROM outside_pictures WHERE hash = ?", hash) ?? { hash, ext: "" };
}
const fetchOnce = (url: string, hash: string, old?: Row): Promise<Row> => {
  let p = underway.get(hash);
  if (!p) { p = turn(() => load(url, hash, old)).finally(() => underway.delete(hash)); underway.set(hash, p); }
  return p;
};
export interface Picture { hash: string; mime: string; data: Buffer }
/** `may` is asked before something has to be fetched, to limit how much a visitor can cause. */
export async function picture(url: string, may: () => boolean = () => true): Promise<Picture | null> {
  const hash = createHash("sha256").update(url).digest("base64url"), now = Date.now();
  for (let i = 0; i < 2; i++) {
    let x = db.get("SELECT * FROM outside_pictures WHERE hash = ?", hash);
    // What failed is tried again after 10 minutes, then less and less often
    if (!x || (!x.ext && now > x.fetched_at + Math.min(DAY, 10 * MIN * 2 ** Math.min(x.fails - 1, 8)))) { if (!may()) throw new Busy("Too many pictures"); x = await fetchOnce(url, hash, x); }
    else if (x.ext && now > x.fetched_at + REFRESH) void fetchOnce(url, hash, x).catch(() => {});
    if (!x.ext) return null;
    if (now > x.used_at + DAY) db.run("UPDATE outside_pictures SET used_at = ? WHERE hash = ?", now, hash);
    try { return { hash, mime: MIME[x.ext], data: await readFile(file(hash, x.ext)) }; }
    catch { db.run("DELETE FROM outside_pictures WHERE hash = ?", hash); } // the file is gone: once more from the start
  }
  return null;
}
