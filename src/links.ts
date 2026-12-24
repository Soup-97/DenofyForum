/** Titles for links that stand alone on a line. Fetched by the server, once, and only for posts everybody can read. */
import { request as http } from "node:http";
import { request as https } from "node:https";
import { isIP } from "node:net";
import { Access } from "./access.ts";
import { config } from "./config.ts";
import { db, type Row } from "./db.ts";
import { guarded, publicAddress } from "./fetch.ts";
import { settings } from "./settings.ts";

/* ---------- Pages ---------- */

const MAX = 1536 * 1024;
export interface Fetching { allowed?: (ip: string) => boolean; ports?: string[] }
export function fetchPage(address: string, o: Fetching = {}, hops = 3): Promise<string> {
  const allowed = o.allowed ?? publicAddress;
  return new Promise((ok, fail) => {
    const u = new URL(address);
    const host = u.hostname.replace(/^\[|\]$/g, "");
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || !(o.ports ?? ["", "80", "443"]).includes(u.port)) return fail(new Error("Address not allowed"));
    if (isIP(host) && !allowed(host)) return fail(new Error("Address not allowed"));
    const req = (u.protocol === "https:" ? https : http)(u, {
      lookup: guarded(allowed), agent: false, signal: AbortSignal.timeout(6000),
      headers: { "User-Agent": "Mozilla/5.0 (compatible; DenofyPreview/1.0)", Accept: "text/html", "Accept-Encoding": "identity", "Accept-Language": "en" },
    }, (res) => {
      const { statusCode = 0, headers } = res;
      if (statusCode >= 300 && statusCode < 400 && headers.location) {
        res.destroy();
        if (!hops) return fail(new Error("Too many redirects"));
        try { fetchPage(new URL(headers.location, u).href, o, hops - 1).then(ok, fail); } catch (e) { fail(e); }
        return;
      }
      if (statusCode !== 200 || !/^text\/html|^application\/xhtml/i.test(headers["content-type"] ?? "")) { res.destroy(); return fail(new Error(`No page (${statusCode})`)); }
      const chunks: Buffer[] = [];
      let size = 0;
      const finish = () => {
        const all = Buffer.concat(chunks);
        const charset = /charset=["']?([\w-]+)/i.exec((headers["content-type"] ?? "") + all.toString("latin1", 0, 2000))?.[1] ?? "utf-8";
        try { ok(new TextDecoder(charset).decode(all)); } catch { ok(all.toString("utf8")); }
      };
      res.on("data", (d: Buffer) => { chunks.push(d); size += d.length; if (size > MAX) { finish(); res.destroy(); } });
      res.on("end", finish).on("error", fail);
    });
    req.on("error", fail).end();
  });
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", auml: "ä", ouml: "ö", uuml: "ü", szlig: "ß" };
const text = (s = "", max = 200) => {
  const t = s.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w{2,8}));/gi, (all, d, x, n) => {
    const code = d ? Number(d) : x ? parseInt(x, 16) : 0;
    return n ? NAMED[n.toLowerCase()] ?? all : code > 31 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
  }).replace(/[\p{Cc}\s\u202A-\u202E\u2066-\u2069]+/gu, " ").trim().toWellFormed();
  return t.length > max ? t.slice(0, max - 1).trimEnd().toWellFormed() + "…" : t;
};
export function describe(page: string): { title: string; description: string; site: string } {
  const meta = new Map<string, string>();
  for (const { index } of [...page.slice(0, MAX).matchAll(/<meta\s/gi)].slice(0, 300)) {
    const tag = /^<meta(?:"[^"]*"|'[^']*'|[^>"'])*>/i.exec(page.slice(index, index + 3000))?.[0];
    if (!tag) continue;
    const at = (n: string) => { const m = new RegExp(`\\s${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag); return m?.[1] ?? m?.[2] ?? m?.[3]; };
    const key = (at("property") ?? at("name"))?.toLowerCase(), value = at("content");
    if (key && value && !meta.has(key)) meta.set(key, value);
  }
  return {
    title: text(meta.get("og:title") || /<title[^>]{0,200}>([^<]{1,500})/i.exec(page)?.[1], 150),
    description: text(meta.get("og:description") || meta.get("description"), 220), site: text(meta.get("og:site_name"), 60),
  };
}

/* ---------- Queue ---------- */

/** Notes the links of a post that everybody can read. */
export function queueLinks(postId: number, forumId: number, urls: string[]) {
  db.run("DELETE FROM link_posts WHERE post_id = ?", postId);
  if (settings().linkPreviews !== "1" || !urls.length || !new Access(null).can("view", forumId)) return;
  for (const url of new Set(urls.slice(0, 5))) {
    db.run("INSERT OR IGNORE INTO links (url, created_at) VALUES (?, ?)", url, Date.now());
    db.run("INSERT INTO link_posts VALUES (?, ?)", url, postId);
  }
}
export const cardOf = (url: string) => (settings().linkPreviews === "1" ? db.get("SELECT title, description, site FROM links WHERE url = ? AND state = 1", url) : undefined) as { title: string; description: string; site: string } | undefined;

/** Title of a public topic of this forum, for links to it. */
export function ownTitle(url: string): string {
  if (!url.startsWith(config.siteUrl + "/")) return "";
  const m = /^\/(topic|post)\/(\d{1,15})/.exec(url.slice(config.siteUrl.length));
  const t = m && db.get(`SELECT t.title, t.forum_id FROM topics t WHERE t.deleted_at IS NULL AND t.id = ${m[1] === "topic" ? "?" : "(SELECT topic_id FROM posts WHERE id = ? AND deleted_at IS NULL)"}`, Number(m[2]));
  return t && new Access(null).can("view", t.forum_id) ? t.title : "";
}

let busy = false;
/** Fetches a few waiting links and calls `changed` for every post that can now show more. */
export async function fetchLinks(changed: (postId: number) => void, o: Fetching = {}) {
  if (busy || settings().linkPreviews !== "1") return;
  busy = true;
  try {
    for (const { url } of db.all("SELECT url FROM links WHERE state = 0 AND EXISTS (SELECT 1 FROM link_posts p WHERE p.url = links.url) ORDER BY created_at LIMIT 5")) {
      let d = { title: "", description: "", site: "" };
      try { d = describe(await fetchPage(url, o)); } catch { /* no preview then */ }
      db.run("UPDATE links SET state = ?, title = ?, description = ?, site = ? WHERE url = ?", d.title ? 1 : 2, d.title, d.description, d.site, url);
      if (d.title) for (const p of db.all("SELECT post_id FROM link_posts WHERE url = ?", url)) changed(p.post_id);
    }
  } finally { busy = false; }
}
export const cleanUp = () => db.run("DELETE FROM links WHERE NOT EXISTS (SELECT 1 FROM link_posts p WHERE p.url = links.url)");
