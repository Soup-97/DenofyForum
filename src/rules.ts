/** Rules by the administration: words and links in texts, and who may sign up or visit. */
import { BlockList, isIP } from "node:net";
import { db, type Row } from "./db.ts";

export type Kind = "word" | "link" | "email" | "name" | "ip";
export const KINDS: Record<Kind, { label: string; hint: string; actions: Record<string, string> }> = {
  word: { label: "Word or phrase", hint: "Whole words, upper or lower case. A * stands for any letters, for example casino*", actions: { hold: "Review posts first", refuse: "Refuse" } },
  link: { label: "Link", hint: "A domain, for example example.com. Applies to its subdomains, too", actions: { hold: "Review posts first", refuse: "Refuse" } },
  email: { label: "Email domain", hint: "For example example.com. Applies to its subdomains, too", actions: { refuse: "Refuse sign-up" } },
  name: { label: "Reserved name", hint: "For example admin or *support*", actions: { refuse: "Refuse sign-up" } },
  ip: { label: "IP address or range", hint: "For example 203.0.113.7 or 2001:db8::/32", actions: { refuse: "Refuse sign-up", block: "Refuse everything without login" } },
};

/** Letters that look different but are written to get around rules. */
const plain = (s: string) => s.normalize("NFKC").replace(/[\u00AD\u200B-\u200F\u2060\uFEFF]/g, "").toLowerCase();
const wild = (p: string, any: string) => p.split("*").map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ +/g, "\\s+")).join(any);
const HOST = /^(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+[\p{L}\p{N}-]{2,}$/u;

/** Cleans up what was entered. Returns an error message or the pattern to store. */
export function parse(kind: Kind, input: string): { pattern?: string; error?: string } {
  let p = plain(input).trim();
  if (kind === "word" || kind === "name") {
    p = p.replace(/\*+/g, "*");
    if (p.replace(/[\s*]/g, "").length < 2 || p.length > 80) return { error: "Enter 2 to 80 letters, not counting *." };
    if (p.split("*").length > 3) return { error: "Use at most two *." };
    return { pattern: p };
  }
  if (kind === "ip") {
    const m = /^([\da-f.:]+)(?:\/(\d{1,3}))?$/.exec(p), v = m ? isIP(m[1]) : 0;
    if (!v) return { error: "This is not an IP address or range." };
    const bits = m![2] === undefined ? v === 4 ? 32 : 128 : Number(m![2]);
    if (bits > (v === 4 ? 32 : 128)) return { error: "This is not an IP address or range." };
    if (bits < (v === 4 ? 8 : 16)) return { error: "This range is too large. It would lock out whole countries." };
    return { pattern: `${m![1]}/${bits}` };
  }
  p = p.replace(/^https?:\/\//, "").replace(/^(?:\*\.|www\.|@)/, "").replace(/[/?#].*$/, "");
  return HOST.test(p) ? { pattern: new URL(`http://${p}`).hostname } : { error: "Enter a domain, for example example.com." };
}

interface Compiled { row: Row; re?: RegExp; net?: BlockList }
let cache: Compiled[] | undefined;
export const changed = () => { cache = undefined; };
function compiled(kind: Kind): Compiled[] {
  cache ??= db.all("SELECT * FROM rules").map((row): Compiled => {
    if (row.kind === "word") return { row, re: new RegExp(`(?<![\\p{L}\\p{N}])${wild(row.pattern, "[\\p{L}\\p{N}]*")}(?![\\p{L}\\p{N}])`, "u") };
    if (row.kind === "name") return { row, re: new RegExp(`^${wild(row.pattern, ".*")}$`, "u") };
    if (row.kind !== "ip") return { row };
    const net = new BlockList(), [ip, bits] = row.pattern.split("/");
    net.addSubnet(ip, Number(bits), isIP(ip) === 4 ? "ipv4" : "ipv6");
    return { row, net };
  });
  return cache.filter((c) => c.row.kind === kind);
}
const hit = (c: Compiled) => { db.run("UPDATE rules SET hits = hits + 1 WHERE id = ?", c.row.id); return c.row.action as string; };
const within = (host: string, domain: string) => host === domain || host.endsWith("." + domain);

/** All hosts a text links to, also without http in front. */
function hosts(text: string): string[] {
  return (plain(text).match(/(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,62})\.)+[\p{L}]{2,24}/gu) ?? []).slice(0, 500).flatMap((h) => { try { return [new URL(`http://${h}`).hostname]; } catch { return []; } });
}

/** The strictest rule a text breaks: refuse, hold or nothing. */
export function checkText(text: string): "refuse" | "hold" | "" {
  const words = compiled("word"), links = compiled("link");
  if (!words.length && !links.length) return "";
  const t = plain(text), h = links.length ? hosts(text) : [];
  const found = [...words.filter((c) => c.re!.test(t)), ...links.filter((c) => h.some((x) => within(x, c.row.pattern)))].map(hit);
  return found.includes("refuse") ? "refuse" : found.length ? "hold" : "";
}
export const REFUSED = "This text contains something the administration doesn't allow here. Change it and try again.";

/** Returns an error message or an empty string. */
export function checkReserved(name: string): string {
  const n = compiled("name").find((c) => c.re!.test(plain(name)));
  if (n) hit(n);
  return n ? "This name is reserved. Choose another one." : "";
}
export function checkSignup(name: string, email: string, ip: string): string {
  return checkReserved(name) || checkMail(email) || (addressRule(ip) ? "Sign-up isn't possible from your connection. If you think this is a mistake, use the contact form." : "");
}
export function checkMail(email: string): string {
  const host = plain(email).split("@")[1] ?? "";
  const e = compiled("email").find((c) => within(host, c.row.pattern));
  if (!e) return "";
  hit(e);
  return "Addresses from this email provider aren't accepted here. Use another one.";
}
export function matches(pattern: string, ip: string): boolean {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1] ?? ip, net = new BlockList(), [a, bits] = pattern.split("/");
  net.addSubnet(a, Number(bits), isIP(a) === 4 ? "ipv4" : "ipv6");
  return isIP(v4) > 0 && net.check(v4, isIP(v4) === 4 ? "ipv4" : "ipv6");
}
function addressRule(ip: string, action = ""): boolean {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1] ?? ip;
  if (!isIP(v4)) return false;
  const c = compiled("ip").find((x) => (!action || x.row.action === action) && x.net!.check(v4, isIP(v4) === 4 ? "ipv4" : "ipv6"));
  if (c) hit(c);
  return !!c;
}
export const isBlocked = (ip: string) => addressRule(ip, "block");
