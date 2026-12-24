import { countView } from "./stats.ts";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { config } from "./config.ts";
import { Raw } from "./html.ts";
import type { Row } from "./db.ts";
import { Access } from "./access.ts";
import { areasAt } from "./admin-menu.ts";
import { confirmed, sessionUser } from "./auth.ts";
import { keyUser } from "./keys.ts";
import { logError } from "./errors.ts";
import { guard } from "./guard.ts";
import { newPlace } from "./old-links.ts";
import { network } from "./util.ts";
import { fromBrowser, inLanguage, languages, tr } from "./i18n.ts";
import { imageSources, throughUs } from "./pictures.ts";
import { settings } from "./settings.ts";
import { errorPage } from "./views/layout.ts";

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
/** Aborts the request and redirects, e.g. to the login page. */
export class Redirect extends Error {
  readonly to: string;
  constructor(to: string) { super("redirect"); this.to = to; }
}
/** The administration asks for the password first. What was sent waits meanwhile, see routes/confirm.ts. */
export class Unconfirmed extends Error {}
const asking: { page?: (c: Ctx) => Promise<Res> } = {};
export const onUnconfirmed = (page: (c: Ctx) => Promise<Res>) => { asking.page = page; };
export const notFound = (what = "This page doesn't exist.") => new HttpError(404, what);
export const forbidden = (why = "You don't have permission to do that.") => new HttpError(403, why);

export interface Res { status: number; headers: Record<string, string>; body: string | Uint8Array;
  /** Keeps the connection open and writes to it later. */
  stream?: (res: ServerResponse) => void }

export class Ctx {
  readonly req: IncomingMessage;
  readonly url: URL;
  readonly user: Row | null;
  readonly access: Access;
  params: Record<string, string> = {};
  flash = "";
  language = "en";
  /** The pattern that matched, e.g. /reset/:token. Safe to log, unlike the address. */
  route = "";
  /** Requests to the API identify themselves with a key and never with cookies, so other sites can't misuse a login. */
  readonly api: boolean;
  readonly badKey: boolean = false;
  /** Only the content of an administration page is wanted, without anything around it: for the search in there. */
  bare = false;
  /** Set by pages whose editor belongs to a forum where this member can't attach files. */
  noFiles = false;
  private outCookies: string[] = [];
  private sent?: Buffer;
  private readonly inCookies: Map<string, string>;

  constructor(req: IncomingMessage) {
    this.req = req;
    this.url = new URL(req.url ?? "/", "http://local");
    this.inCookies = new Map((req.headers.cookie ?? "").split(";").map((c) => {
      const i = c.indexOf("=");
      return [c.slice(0, i).trim(), c.slice(i + 1).trim()];
    }));
    this.api = /^\/api\/v1(\/|$)/.test(this.path);
    if (this.api) {
      const given = req.headers.authorization, k = given ? keyUser(/^Bearer (\S+)$/i.exec(given)?.[1] ?? "") : undefined;
      this.badKey = !!given && !k;
      this.user = k?.user ?? null;
      this.access = new Access(this.user, k?.scopes ?? new Set());
      return;
    }
    this.user = sessionUser(this.cookie("sid"));
    const chosen = this.cookie("lang");
    this.language = this.user?.language || (this.user ? "" : languages.has(chosen) ? chosen : fromBrowser(req.headers["accept-language"])) || settings().language;
    this.access = new Access(this.user);
    const flash = this.cookie("flash");
    if (flash) {
      try { this.flash = decodeURIComponent(flash).slice(0, 300); } catch { /* ignore a broken cookie */ }
    }
  }

  get path() { return this.url.pathname; }
  get id() { return Number(this.params.id); }
  get ip() {
    const fwd = config.trustProxy ? String(this.req.headers["x-forwarded-for"] ?? "").split(",").pop()?.trim() : "";
    return fwd || this.req.socket.remoteAddress || "?";
  }
  q(name: string) { return (this.url.searchParams.get(name) ?? "").trim(); }
  get page() { return Math.min(Math.max(1, parseInt(this.q("page")) || 1), 1_000_000); }

  cookie(name: string) { return this.inCookies.get(name) ?? ""; }
  setCookie(name: string, value: string, maxAge: number) {
    const secure = config.baseUrl.startsWith("https:") ? "; Secure" : "";
    this.outCookies.push(`${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`);
  }
  get cookies() { return this.outCookies; }
  /** The connection for limits: with IPv6, one visitor has far more than one address. */
  get net() { return network(this.ip); }

  /** The signed-in member, or a redirect to the login page. */
  need(): Row {
    if (this.user) return this.user;
    if (this.api) throw new HttpError(401, "This needs an API key.");
    const back = this.req.method === "GET" ? this.path + this.url.search : "/";
    throw new Redirect(`/login?next=${encodeURIComponent(back)}`);
  }
  /** Signed in and, if required, with a confirmed email address. */
  needConfirmed(): Row {
    const u = this.need();
    if (this.access.mustConfirm) throw forbidden("Confirm your email address first. You'll find the link in the email we sent you.");
    if (this.access.mustAgree) { if (this.api) throw forbidden("The rules have changed. Read them on the forum and agree first."); throw new Redirect("/rules"); }
    return u;
  }
  needStaff(): Row {
    const u = this.need();
    if (this.access.paused) throw new Redirect("/account/security");
    if (!this.access.isStaff) throw forbidden();
    return u;
  }
  /** May administer the page at this address, or the given areas, without having been asked for the password. */
  needArea(areas: readonly string[] = areasAt(this.path)): Row {
    const u = this.need();
    if (this.access.paused) throw new Redirect("/account/security");
    if (!this.access.mayAdmin(areas)) throw forbidden(this.access.areas.size ? "You administer other areas of this forum. Ask a full administrator." : undefined);
    return u;
  }
  /**
   * For everything in the administration. The address decides which area it is, see admin-menu.ts.
   * Also asks for the password if that wasn't done lately.
   */
  needAdmin(areas?: readonly string[]): Row {
    const u = this.needArea(areas);
    if (!confirmed(u, this.cookie("sid"))) throw new Unconfirmed();
    return u;
  }

  async raw(limit: number): Promise<Buffer> {
    if (this.sent) return this.sent;
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of this.req) {
      size += c.length;
      if (size > limit) throw new HttpError(413, "That is too large.");
      chunks.push(c as Buffer);
    }
    return this.sent = Buffer.concat(chunks);
  }
  async form(): Promise<Form> { return new Form((await this.raw(400_000)).toString("utf8")); }

  html(body: Raw, status = 200): Res {
    return { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" }, body: "<!doctype html>" + throughUs(body.s) };
  }
  json(data: unknown, status = 200): Res {
    return { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(data) };
  }
  redirect(to: string, flash = ""): Res {
    if (flash) this.setCookie("flash", encodeURIComponent(tr(flash)), 60);
    return { status: 303, headers: { Location: to }, body: "" };
  }
}

export const oneLine = (s: string, max = 200) => s.replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]+/gu, " ").trim().slice(0, max);
export const lines = (s: string) => s.replace(/\r\n?/g, "\n").trim();

export class Form {
  private readonly data: URLSearchParams;
  constructor(body: string) { this.data = new URLSearchParams(body); }
  /** Single-line, trimmed value without control characters. */
  str(name: string, max = 200) { return oneLine(this.data.get(name) ?? "", max); }
  /** Multi-line text, not truncated, so that overlong input can be reported. */
  text(name: string) { return lines(this.data.get(name) ?? ""); }
  secret(name: string) { return this.data.get(name) ?? ""; }
  int(name: string) { return parseInt(this.data.get(name) ?? "") || 0; }
  has(name: string) { return this.data.has(name); }
  all(name: string) { return this.data.getAll(name); }
  ints(name: string) { return this.data.getAll(name).map(Number).filter(Number.isInteger); }
}

/** Only allow targets on this site. */
export function safePath(p: string): string {
  if (!/^\/(?![/\\])/.test(p)) return "/";
  try {
    const u = new URL(p, "http://local");
    return u.host === "local" ? u.pathname + u.search + u.hash : "/";
  } catch { return "/"; }
}

type Handler = (c: Ctx) => Res | Promise<Res>;
interface Route { pattern: string; method: string; re: RegExp; keys: string[]; fn: Handler; crossSite: boolean }
const routes: Route[] = [];
function add(method: string, pattern: string, fn: Handler, crossSite = false): () => void {
  const keys: string[] = [];
  const re = pattern.replace(/:(\w+)/g, (_, k) => {
    keys.push(k);
    return k === "id" ? String.raw`(\d{1,15})(?:-[^/]*)?` : "([^/]+)";
  });
  const route = { pattern, method, re: new RegExp(`^${re}$`), keys, fn, crossSite };
  routes.push(route);
  return () => { const i = routes.indexOf(route); if (i >= 0) routes.splice(i, 1); };
}
export const get = (p: string, fn: Handler) => add("GET", p, fn);
/** `crossSite` skips the CSRF check. Only for actions that prove themselves with a secret token. */
export const post = (p: string, fn: Handler, o: { crossSite?: boolean } = {}) => add("POST", p, fn, o.crossSite);

/** For the API, whose requests carry a key instead of cookies. */
export const api = (method: string, p: string, fn: Handler) => add(method, p, fn, true);

/**
 * CSRF protection: POST requests must come from this site.
 * Browsers set Sec-Fetch-Site and Origin themselves; scripts can't forge them.
 */
function sameOrigin(req: IncomingMessage): boolean {
  const site = req.headers["sec-fetch-site"];
  if (site) return site === "same-origin";
  const origin = req.headers.origin;
  if (!origin) return false;
  if (config.baseUrl && origin === new URL(config.baseUrl).origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

const MIME: Record<string, string> = { ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const STATIC = /^\/static\/([\w-]+\.(?:css|js|svg|png|woff2))$/;

const SECURITY = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https: data: blob:; font-src 'self'; manifest-src 'self'; worker-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; frame-src https://www.youtube-nocookie.com https://player.vimeo.com",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
};

/** Browsers then never ask without encryption, not even for the first page. Counts for half a year after every visit. */
const HTTPS = config.baseUrl.startsWith("https:");

async function dispatch(c: Ctx): Promise<Res> {
  const method = c.req.method === "HEAD" ? "GET" : c.req.method;
  const file = STATIC.exec(c.path);
  if (file && method === "GET") {
    try {
      const body = await readFile(config.publicDir + file[1]);
      return { status: 200, headers: { "Content-Type": MIME[extname(file[1])], "Cache-Control": config.production ? "public, max-age=3600" : "no-cache" }, body };
    } catch { throw notFound(); }
  }
  if (c.api && method === "OPTIONS") return { status: 204, headers: { "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Max-Age": "86400" }, body: "" };
  const stop = guard(c);
  if (stop) return stop;
  if (method !== "GET" && !sameOrigin(c.req) && !routes.some((r) => r.crossSite && r.re.test(c.path))) throw new HttpError(403, "The request didn't come from this site. Reload the page and try again.");
  let pathExists = false;
  for (const r of routes) {
    const m = r.re.exec(c.path);
    if (!m) continue;
    pathExists = true;
    if (r.method !== method) continue;
    c.route = r.pattern;
    c.params = Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]]));
    return await r.fn(c);
  }
  const moved = !pathExists && method === "GET" && !c.api ? newPlace(c.path, c.url.searchParams) : "";
  if (moved) return { status: 301, headers: { Location: moved, "Cache-Control": "public, max-age=3600" }, body: "" };
  throw pathExists ? new HttpError(405, "This address can't be called that way.") : notFound();
}

/** What a page of this site shows to the same person, without its frame. */
export async function inside(c: Ctx, address: string): Promise<string> {
  const url = new URL(address, "http://local"), own = (value: unknown) => ({ value, writable: true }), r = routes.find((x) => x.method === "GET" && x.re.test(url.pathname));
  if (!r) return "";
  const m = r.re.exec(url.pathname)!, x: Ctx = Object.create(c, { url: own(url), bare: own(true), flash: own(""), route: own(r.pattern), params: own(Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]]))) });
  const out = await r.fn(x);
  return out.status === 200 && typeof out.body === "string" ? out.body : "";
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  let c: Ctx | undefined;
  let out: Res;
  try {
    const now = c = new Ctx(req);
    out = await inLanguage(now.language, () => dispatch(now));
  } catch (e) {
    if (e instanceof Redirect && c) out = c.redirect(e.to);
    else if (e instanceof Unconfirmed && c && asking.page) { const now = c; out = await inLanguage(now.language, () => asking.page!(now)); }
    else {
      const status = e instanceof HttpError ? e.status : 500;
      const text = e instanceof HttpError ? e.message : "Something went wrong. Try again in a moment.", message = c ? inLanguage(c.language, () => tr(text)) : text;
      if (status === 500 && !(e instanceof HttpError)) logError(`${req.method} ${c?.route || "unknown page"}`, e);
      if (!c) out = { status: status === 500 ? 400 : status, headers: { "Content-Type": "text/plain; charset=utf-8" }, body: message };
      else if (c.api || req.headers.accept?.includes("application/json")) out = c.json({ error: message }, status);
      else { const now = c; out = inLanguage(now.language, () => c!.html(errorPage(now, status, message), status)); }
    }
  }
  if (c && !c.api && req.method === "GET" && out.status === 200 && !c.path.startsWith("/admin") && String(out.headers["Content-Type"]).startsWith("text/html")) countView(!!c.user, String(req.headers["user-agent"] ?? ""));
  const page = String(out.headers["Content-Type"]).startsWith("text/html") ? { "Content-Security-Policy": SECURITY["Content-Security-Policy"].replace("'self' https: data: blob:", imageSources()) } : {};
  const headers: Record<string, string | string[]> = { ...SECURITY, ...page, ...(HTTPS ? { "Strict-Transport-Security": "max-age=15552000" } : {}), ...out.headers };
  if (c?.api) headers["Access-Control-Allow-Origin"] = "*";
  if (c?.api && out.status === 401) headers["WWW-Authenticate"] = "Bearer";
  const cookies = c?.cookies ?? [];
  if (c?.flash && String(out.headers["Content-Type"]).startsWith("text/html")) c.setCookie("flash", "", 0);
  if (cookies.length) headers["Set-Cookie"] = cookies;
  if (!req.complete) headers.Connection = "close"; // rejected upload: stop accepting the rest
  res.writeHead(out.status, headers);
  if (out.stream && req.method !== "HEAD") return out.stream(res);
  res.end(req.method === "HEAD" ? undefined : out.body);
}

export const server = createServer((req, res) => {
  handle(req, res).catch((e) => {
    console.error(e);
    if (res.headersSent) return res.destroy();
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" }).end("Something went wrong. Try again in a moment.");
  });
});
server.requestTimeout = 180_000; // large files over slow connections
