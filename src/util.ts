import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { counted, language, tr } from "./i18n.ts";
import { isOld, verifyOld } from "./old-passwords.ts";

export const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");

const N = 32768;
function derive(password: string, salt: Buffer, n: number): Promise<Buffer> {
  return new Promise((ok, fail) =>
    scrypt(password.normalize("NFKC"), salt, 32, { N: n, r: 8, p: 1, maxmem: 256 * n * 8 }, (e, k) => (e ? fail(e) : ok(k))));
}
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${N}$${salt.toString("base64")}$${(await derive(password, salt, N)).toString("base64")}`;
}
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (isOld(stored)) return verifyOld(password, stored);
  if (!stored.startsWith("scrypt$")) return false; // imported without a password we could check
  const [, n, salt, key] = stored.split("$");
  const expected = Buffer.from(key, "base64");
  return timingSafeEqual(expected, await derive(password, Buffer.from(salt, "base64"), Number(n)));
}

export function slug(s: string): string {
  const map: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue", ß: "ss" };
  return s.toLowerCase().replace(/[äöüß]/g, (c) => map[c]).normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");
}
/** /topic/12-my-title */
export const url = (kind: "forum" | "topic" | "member", id: number, title = "") => {
  const s = slug(title);
  return `/${kind}/${id}${s ? "-" + s : ""}`;
};

const formats = new Map<string, Intl.NumberFormat | Intl.DateTimeFormat>();
/** English dates in the British order, everything else as usual in the language. */
const format = <T extends Intl.NumberFormat | Intl.DateTimeFormat>(kind: string, make: (locale: string) => T): T => {
  const code = language(), key = kind + code;
  if (!formats.has(key)) formats.set(key, make(code === "en" ? "en-GB" : code));
  return formats.get(key) as T;
};
/** With one decimal, like 4.5. */
export const fmt1 = (n: number) => format("number1", (l) => new Intl.NumberFormat(l, { minimumFractionDigits: 1, maximumFractionDigits: 1 })).format(n);
export const fmt = (n: number) => format("number", (l) => new Intl.NumberFormat(l)).format(n);
export const plural = (n: number, one: string, many: string) => `${fmt(n)} ${counted(n, one, many)}`;

const time = (t: number) => format("time", (l) => new Intl.DateTimeFormat(l, { hour: "2-digit", minute: "2-digit" })).format(t);
export const fullDate = (t: number) => format("full", (l) => new Intl.DateTimeFormat(l, { dateStyle: "long", timeStyle: "short" })).format(t);
export const longDate = (t: number) => format("long", (l) => new Intl.DateTimeFormat(l, { dateStyle: "long" })).format(t);
export const shortDate = (t: number) => format("date", (l) => new Intl.DateTimeFormat(l, { day: "numeric", month: "short", year: "numeric" })).format(t);
export const numericDate = (t: number) => format("numeric", (l) => new Intl.DateTimeFormat(l)).format(t);
export function ago(t: number, now = Date.now()): string {
  const d = now - t;
  if (d < MIN) return tr("just now");
  if (d < HOUR) return tr`${Math.floor(d / MIN)} min ago`;
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  if (t >= midnight) return tr`today, ${time(t)}`;
  if (t >= midnight - DAY) return tr`yesterday, ${time(t)}`;
  return shortDate(t);
}

/** One IPv6 connection owns a whole /64 network, so that is what counts. */
export function network(ip: string): string {
  const v4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (v4 || !ip.includes(":")) return v4?.[1] ?? ip;
  const [front, back] = ip.split("%")[0].toLowerCase().split("::");
  const a = front ? front.split(":") : [], b = back ? back.split(":") : [];
  const all = back === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b];
  return all.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

/** Counts events per key in a time window (in memory, single process). */
export class Limiter {
  private hits = new Map<string, number[]>();
  readonly max: number;
  readonly windowMs: number;
  constructor(max: number, windowMs: number) { this.max = max; this.windowMs = windowMs; }
  private recent(key: string) {
    const since = Date.now() - this.windowMs;
    return (this.hits.get(key) ?? []).filter((t) => t > since);
  }
  blocked(key: string) { return this.recent(key).length >= this.max; }
  hit(key: string) {
    if (this.hits.size > 10_000) for (const k of this.hits.keys()) if (!this.recent(k).length) this.hits.delete(k);
    this.hits.set(key, [...this.recent(key), Date.now()]);
  }
  clear(key: string) { this.hits.delete(key); }
}
