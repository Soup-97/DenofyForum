/** Stands before every page: maintenance mode, unwanted programs, and limits for visitors who aren't logged in. */
import { language, tr } from "./i18n.ts";
import { performance } from "node:perf_hooks";
import type { Ctx, Res } from "./http.ts";
import { AI_AGENTS } from "./agents.ts";
import { config } from "./config.ts";
import { db } from "./db.ts";
import { html } from "./html.ts";
import { isBlocked } from "./rules.ts";
import { settings } from "./settings.ts";
import { MIN } from "./util.ts";

export const state = {
  /** The server can't keep up. Members come first then. */
  overloaded: false,
  /** Requests come through a proxy, but TRUST_PROXY isn't set. */
  unknownProxy: false,
};

function notice(status: number, title: string, text: string, retry: number): Res {
  return {
    status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...(retry ? { "Retry-After": String(retry) } : {}) },
    body: "<!doctype html>" + html`<html lang="${language()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
      <link rel="stylesheet" href="/static/style.css"></head><body><main class="wrap narrow"><h1>${title}</h1><p class="pre">${text}</p></main></body></html>`.s,
  };
}

/* ---------- Counting visitors ---------- */

/** One IPv6 connection owns a whole /64 network, so that is what counts. */
export function network(ip: string): string {
  const v4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (v4 || !ip.includes(":")) return v4?.[1] ?? ip;
  const [front, back] = ip.split("%")[0].toLowerCase().split("::");
  const a = front ? front.split(":") : [], b = back ? back.split(":") : [];
  const all = back === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b];
  return all.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}
const LOCAL = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0:0:0:0::|f[cd]|fe80)/;

let counts = new Map<string, number>();
let windowEnd = 0;
function tooFast(c: Ctx): boolean {
  if (!config.guestLimit) return false;
  const who = network(c.ip);
  if (!config.trustProxy && LOCAL.test(who)) {
    // Behind an unknown proxy everybody seems to be the same person. Better no limit than locking all of them out.
    if (c.req.headers["x-forwarded-for"]) state.unknownProxy = true;
    return false;
  }
  const now = Date.now();
  if (now > windowEnd) { counts = new Map(); windowEnd = now + MIN; }
  const n = (counts.get(who) ?? 0) + 1;
  counts.set(who, n);
  return n > config.guestLimit;
}

/** Watches how busy the process is. Two busy samples in a row count as overload. */
export function watchLoad() {
  let last = performance.eventLoopUtilization(), before = false;
  setInterval(() => {
    const now = performance.eventLoopUtilization();
    const busy = performance.eventLoopUtilization(now, last).utilization > 0.95;
    state.overloaded = busy && before;
    before = busy; last = now;
  }, 3000).unref();
}

/* ---------- The checks ---------- */

const ALWAYS = new Set(["/health", "/robots.txt", "/style.css", "/manifest.webmanifest", "/sw.js", "/offline"]);
/** Administrators must be able to log in, and the legal pages stay reachable. */
const DURING_MAINTENANCE = new Set(["/login", "/login/code", "/logout", "/imprint", "/privacy"]);
const refused = (s: ReturnType<typeof settings>) => [...(s.blockAi === "1" ? AI_AGENTS : []), ...s.blockedAgents.split("\n").filter(Boolean)].map((a) => a.toLowerCase());

/** Returns an answer if the request shall not reach the forum. */
export function guard(c: Ctx): Res | undefined {
  if (ALWAYS.has(c.path) || c.path.startsWith("/asset/") || c.path.startsWith("/ext/")) return undefined;
  const s = settings();
  if (!c.user) {
    const agent = String(c.req.headers["user-agent"] ?? "").toLowerCase();
    if (agent && refused(s).some((a) => agent.includes(a))) return notice(403, "Not allowed", "This forum doesn't allow automated reading by this program. See /robots.txt.", 0);
    if (!/^\/(avatar|file|oauth)\//.test(c.path) && tooFast(c)) return notice(429, "Too many pages", "You're opening pages very fast. Wait a minute and try again. Members who are logged in don't have this limit.", 60);
    if (isBlocked(c.ip) && !DURING_MAINTENANCE.has(c.path) && !/^\/(contact|report|objection\/|case\/|static\/|reset\/|forgot)/.test(c.path)) return notice(403, "Not allowed", "This forum isn't available from your connection. Members can log in at /login. If you think this is a mistake, write to us at /contact.", 0);
    if (state.overloaded && !DURING_MAINTENANCE.has(c.path)) return notice(503, "Very busy right now", "Please try again in a minute.", 60);
  }
  if (s.maintenance === "1" && !DURING_MAINTENANCE.has(c.path)) {
    // Not c.access.isAdmin: an administrator who still has to set up two-factor login must get in, too.
    if (c.user && db.get("SELECT 1 FROM groups WHERE id = ? AND is_admin = 1", c.user.group_id)) return undefined;
    if (c.req.headers.accept?.includes("application/json")) return { status: 503, headers: { "Content-Type": "application/json", "Retry-After": "600" }, body: '{"error":"Maintenance"}' };
    return notice(503, tr`${s.name} is being worked on`, s.maintenanceText || "We'll be back soon.", 600);
  }
}
