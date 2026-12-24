/**
 * Checks passwords that other forum software has stored, so that members can go on using theirs after a move.
 * After the first login they are replaced by our own, stronger form. Nothing here ever creates a new password.
 */
import { createHash, pbkdf2, timingSafeEqual } from "node:crypto";

const md5 = (s: string | Buffer) => createHash("md5").update(s).digest();
const same = (a: Buffer, b: Buffer) => a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
const ITOA = "./0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE = "./ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** `kind` says how to check, `parts` are the stored values. */
export const wrapOld = (kind: string, ...parts: string[]) => `old$${kind}$${parts.map((p) => Buffer.from(p).toString("base64url")).join("$")}`;
export const isOld = (stored: string) => stored.startsWith("old$");
/** Whether we can check this at all. If not, members choose a new password by email. */
export const readable = (hash: string) => /^\$[PH]\$[./0-9A-Za-z]{31}$/.test(hash) || /^\$2[abxy]\$(0[4-9]|1[0-4])\$[./0-9A-Za-z]{53}$/.test(hash);

export async function verifyOld(password: string, stored: string): Promise<boolean> {
  const [, kind, ...rest] = stored.split("$"), p = rest.map((x) => Buffer.from(x, "base64url").toString());
  // phpBB turned special characters into HTML before it made the hash.
  if (kind === "phpbb") return await check(password, p[0]) || (/[&<>"]/.test(password) && check(password.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"), p[0]));
  if (kind === "hash") return check(password, p[0]);
  if (kind === "mybb") return same(md5(md5(p[1]).toString("hex") + md5(password).toString("hex")), Buffer.from(p[0], "hex"));
  if (kind === "pbkdf2") return new Promise((ok, fail) => pbkdf2(password, p[1], Number(p[2]), 32, "sha256", (e, k) => (e ? fail(e) : ok(same(k, Buffer.from(p[0], "hex"))))));
  return false;
}
const check = async (password: string, hash: string): Promise<boolean> => readable(hash) && (hash.startsWith("$2") ? bcrypt(password, hash) : phpass(password, hash));

/** These checks take up to seconds. Everybody else gets their turn in between. */
const others = () => new Promise<void>((ok) => setImmediate(ok));

export async function phpass(password: string, stored: string): Promise<boolean> {
  const rounds = ITOA.indexOf(stored[3]), pw = Buffer.from(password);
  if (rounds < 7 || rounds > 20) return false;
  let h = md5(Buffer.concat([Buffer.from(stored.slice(4, 12)), pw]));
  for (let i = 2 ** rounds; i > 0; i--) { if (i % 4096 === 0) await others(); h = md5(Buffer.concat([h, pw])); }
  let out = "";
  for (let i = 0; i < 16; i += 3) {
    const v = h[i] | (h[i + 1] ?? 0) << 8 | (h[i + 2] ?? 0) << 16;
    for (let k = 0; k < (i === 15 ? 2 : 4); k++) out += ITOA[v >> 6 * k & 63];
  }
  return same(Buffer.from(out), Buffer.from(stored.slice(12)));
}

/* ---------- bcrypt ---------- */

let start: Int32Array | undefined;
/** Blowfish starts from the digits of pi. Calculating them (Machin's formula) is shorter than listing 4 kB of numbers. */
function pi(): Int32Array {
  if (start) return start;
  const words = 18 + 1024, one = 1n << BigInt(words * 32 + 64);
  const arctan = (x: bigint) => {
    let term = one / x, sum = term;
    for (let n = 3n, plus = false; term; n += 2n, plus = !plus) { term /= x * x; sum += plus ? term / n : -(term / n); }
    return sum;
  };
  const digits = ((16n * arctan(5n) - 4n * arctan(239n) - 3n * one) >> 64n).toString(16).padStart(words * 8, "0");
  return start = Int32Array.from({ length: words }, (_, i) => parseInt(digits.slice(i * 8, i * 8 + 8), 16) | 0);
}
export async function bcrypt(password: string, stored: string): Promise<boolean> {
  const cost = Number(stored.slice(4, 6)), salt = Buffer.alloc(16), key = Buffer.concat([Buffer.from(password), Buffer.from([0])]).subarray(0, 72);
  for (let i = 0, bits = 0, n = 0, at = 0; at < 16; i++) { bits = (bits << 6 | BASE.indexOf(stored[7 + i])) & 0xffff; n += 6; if (n >= 8) { n -= 8; salt[at++] = bits >> n & 255; } }
  const t = pi().slice(); // P: 0–17, S: from 18
  let l = 0, r = 0;
  const encrypt = () => {
    for (let i = 0; i < 16; i += 2) {
      l ^= t[i];
      r ^= ((t[18 + (l >>> 24)] + t[274 + (l >>> 16 & 255)] ^ t[530 + (l >>> 8 & 255)]) + t[786 + (l & 255)]) ^ t[i + 1];
      l ^= (t[18 + (r >>> 24)] + t[274 + (r >>> 16 & 255)] ^ t[530 + (r >>> 8 & 255)]) + t[786 + (r & 255)];
    }
    const x = l; l = r ^ t[17]; r = x ^ t[16];
  };
  const cycle = (b: Buffer) => Int32Array.from({ length: 18 }, (_, i) => b[i * 4 % b.length] << 24 | b[(i * 4 + 1) % b.length] << 16 | b[(i * 4 + 2) % b.length] << 8 | b[(i * 4 + 3) % b.length]);
  const keyWords = cycle(key), saltWords = cycle(salt);
  const expand = (k: Int32Array, s?: Int32Array) => {
    for (let i = 0; i < 18; i++) t[i] ^= k[i];
    l = r = 0;
    for (let i = 0; i < t.length; i += 2) {
      if (s) { l ^= s[i & 3]; r ^= s[(i & 3) + 1]; }
      encrypt();
      t[i] = l; t[i + 1] = r;
    }
  };
  expand(keyWords, saltWords);
  for (let i = 2 ** cost; i > 0; i--) { if (i % 64 === 0) await others(); expand(keyWords); expand(saltWords); }
  const out = Buffer.alloc(24), text = Buffer.from("OrpheanBeholderScryDoubt");
  for (let b = 0; b < 24; b += 8) {
    l = text.readInt32BE(b); r = text.readInt32BE(b + 4);
    for (let i = 0; i < 64; i++) encrypt();
    out.writeInt32BE(l, b); out.writeInt32BE(r, b + 4);
  }
  let s = "";
  for (let i = 0, bits = 0, n = 0; i < 23; i++) { bits = (bits << 8 | out[i]) & 0xffff; n += 8; while (n >= 6) { n -= 6; s += BASE[bits >> n & 63]; } if (i === 22) s += BASE[bits << 6 - n & 63]; }
  return same(Buffer.from(s), Buffer.from(stored.slice(29)));
}
