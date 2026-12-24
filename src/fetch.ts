/** Requests of this server to other servers. */
import { lookup as resolve } from "node:dns";
import { request as http } from "node:http";
import { request as https } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { config } from "./config.ts";

/* ---------- Fetching without reaching into the operator's own network ---------- */

const closed = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) closed.addSubnet(net, bits, "ipv4");
// IPv6: only the public range is open. Within it, these wrap IPv4 addresses or are examples.
const open6 = new BlockList(), closed6 = new BlockList();
open6.addSubnet("2000::", 3, "ipv6");
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) closed6.addSubnet(net, bits, "ipv6");
export const publicAddress = (ip: string): boolean => isIP(ip) === 4 ? !closed.check(ip, "ipv4") : isIP(ip) === 6 && open6.check(ip, "ipv6") && !closed6.check(ip, "ipv6");

/** Checks the address that is really used for the connection, so a name can't change its mind in between. */
export const guarded = (allowed: (ip: string) => boolean): LookupFunction => (host, options, done) =>
  resolve(host, { ...options, all: true }, (e, list) => {
    if (e) return done(e, "", 4);
    const bad = !list.length || list.some((x) => !allowed(x.address));
    if (bad) return done(Object.assign(new Error("Address not allowed"), { code: "EPERM" }), "", 4);
    if ((options as { all?: boolean }).all) (done as any)(null, list); else done(null, list[0].address, list[0].family);
  });

export interface Fetched { status: number; type: string; body: Buffer; url: string; etag: string; modified: string }
export interface FetchRules { allowed?: (ip: string) => boolean; ports?: string[] }
/** Any address, also from strangers: every step of a redirect is checked again, and size and time are limited. */
export async function fetchFile(address: string, o: FetchRules & { max: number; time?: number; headers?: Record<string, string> }): Promise<Fetched> {
  const allowed = o.allowed ?? publicAddress, signal = AbortSignal.timeout(o.time ?? 10_000);
  for (let hops = 0, at = address; hops < 5; hops++) {
    const u = new URL(at), host = u.hostname.replace(/^\[|\]$/g, "");
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || !(o.ports ?? ["", "80", "443"]).includes(u.port) || (isIP(host) && !allowed(host))) throw new Error("Address not allowed");
    const r = await new Promise<Fetched & { to?: string }>((ok, fail) => {
      const req = (u.protocol === "https:" ? https : http)(u, { lookup: guarded(allowed), agent: false, signal, headers: { "User-Agent": "Mozilla/5.0 (compatible; Denofy/1.0)", "Accept-Encoding": "identity", ...o.headers } }, (res) => {
        const { statusCode: status = 0, headers: h } = res, chunks: Buffer[] = [];
        const done = (body: Buffer, to?: string) => ok({ status, type: h["content-type"] ?? "", body, url: u.href, etag: h.etag ?? "", modified: h["last-modified"] ?? "", to });
        const stop = (e: Error) => { fail(e); req.destroy(); };
        if ([301, 302, 303, 307, 308].includes(status) && h.location) { done(Buffer.alloc(0), h.location); req.destroy(); return; }
        if (Number(h["content-length"]) > o.max) return stop(new Error("The answer is too large"));
        if (h["content-encoding"] && h["content-encoding"] !== "identity") return stop(new Error("The answer is compressed in a way that wasn't asked for"));
        let size = 0;
        res.on("data", (d: Buffer) => { size += d.length; if (size > o.max) stop(new Error("The answer is too large")); else chunks.push(d); });
        res.on("end", () => done(Buffer.concat(chunks))).on("error", fail);
      });
      req.on("error", fail).end();
    });
    if (!r.to) return r;
    at = new URL(r.to, u).href;
  }
  throw new Error("Too many redirects");
}

export interface Reply { status: number; body: string }
interface Request { method?: string; headers?: Record<string, string>; body?: string; max?: number; minutes?: number }
/** One request to an address the administration has entered. Never follows redirects. */
export const send = async (address: string, o: Request = {}): Promise<Reply> => { const r = await ask(address, o); return { status: r.status, body: r.body.toString("utf8") }; };
/** A file, also from behind a few redirects. Every one of them is checked like the first address, and the way back to http is closed. */
export async function download(address: string, o: { max?: number; minutes?: number } = {}): Promise<{ status: number; body: Buffer }> {
  for (let left = 5; ; left--) {
    const r = await ask(address, { ...o, headers: { Accept: "*/*" } });
    if (![301, 302, 303, 307, 308].includes(r.status) || !r.location) return r;
    const to = new URL(r.location, address);
    if (!left || (address.startsWith("https:") && to.protocol !== "https:")) throw new Error("Too many redirects, or one without encryption");
    address = to.href;
  }
}
function ask(address: string, o: Request): Promise<{ status: number; body: Buffer; location: string }> {
  const allowed = config.privateNetwork ? () => true : publicAddress;
  return new Promise((ok, fail) => {
    const u = new URL(address), host = u.hostname.replace(/^\[|\]$/g, "");
    if (!/^https?:$/.test(u.protocol)) return fail(new Error("Only http and https addresses are possible"));
    if (isIP(host) && !allowed(host)) return fail(new Error("Address not allowed"));
    const req = (u.protocol === "https:" ? https : http)(u, {
      method: o.method ?? "GET", lookup: guarded(allowed), agent: false, signal: AbortSignal.timeout(o.minutes ? o.minutes * 60_000 : 10_000),
      headers: { "User-Agent": "Denofy", Accept: "application/json", ...o.headers, ...(o.body === undefined ? {} : { "Content-Length": String(Buffer.byteLength(o.body)) }) },
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (d: Buffer) => { size += d.length; if (size > (o.max ?? 500_000)) req.destroy(new Error("The answer is too large")); else chunks.push(d); });
      res.on("end", () => ok({ status: res.statusCode ?? 0, body: Buffer.concat(chunks), location: res.headers.location ?? "" })).on("error", fail);
    });
    req.on("error", fail).end(o.body);
  });
}
