/** Atom feeds, sitemap and robots.txt. Always shows what a guest may see, whoever asks. */
import { language, tr } from "../i18n.ts";
import { createHash } from "node:crypto";
import { get, notFound, type Ctx, type Res } from "../http.ts";
import { esc } from "../html.ts";
import { db, type Row } from "../db.ts";
import { AI_AGENTS } from "../agents.ts";
import { all as allPages, front, href as pageHref } from "../own-pages.ts";
import { itemsOf, versionOf } from "../attached.ts";
import { href, isImage, maySeePage } from "../files.ts";
import { published } from "../pages.ts";
import { absolute, guest } from "../seo.ts";
import { settings } from "../settings.ts";
import { url } from "../util.ts";

/** Readers ask often. If nothing changed, the answer is empty. */
function cached(c: Ctx, type: string, body: string): Res {
  const etag = `"${createHash("sha256").update(body).digest("base64url").slice(0, 22)}"`;
  const headers = { "Content-Type": type, "Cache-Control": "public, max-age=300", ETag: etag };
  const known = String(c.req.headers["if-none-match"] ?? "").replaceAll("W/", "").split(/\s*,\s*/);
  return known.includes(etag) ? { status: 304, headers, body: "" } : { status: 200, headers, body };
}

/* ---------- Feeds ---------- */

// Control characters are not allowed in XML, not even escaped.
const xml = (s: unknown) => esc(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "").toWellFormed();
const iso = (t: number) => new Date(t).toISOString();
/** Links within the forum need the domain when read elsewhere. */
const content = (html: string) => html.replace(/(href|src)="\/(?!\/)/g, `$1="${esc(absolute("/"))}`);

/** Those of albums. Files of versions are to download, and not for everybody. */
const pictures = (postId: number) => (versionOf(postId) ? [] : itemsOf(postId)).filter(isImage).map((f) => `<figure><img src="${href(f)}" alt="${esc(f.note)}">${f.note ? `<figcaption>${esc(f.note)}</figcaption>` : ""}</figure>`).join("");

const POSTS = "SELECT p.id, p.html, p.created_at, p.edited_at, u.username, t.id topic_id, t.title, t.last_post_at, CASE WHEN p.id = t.first_post_id THEN t.summary ELSE '' END summary FROM posts p JOIN topics t ON t.id = p.topic_id JOIN users u ON u.id = p.user_id WHERE p.deleted_at IS NULL AND t.deleted_at IS NULL";
const NEWEST = " ORDER BY p.id DESC LIMIT 30";

function feed(c: Ctx, title: string, page: string, posts: Row[], entryTitle: (p: Row) => string): Res {
  const updated = Math.max(0, ...posts.map((p) => p.edited_at ?? p.created_at));
  return cached(c, "application/atom+xml; charset=utf-8", `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="${language()}">
<title>${xml(title)}</title><id>${xml(absolute(c.path))}</id><updated>${iso(updated)}</updated>
<link rel="self" href="${xml(absolute(c.path))}"/><link rel="alternate" type="text/html" href="${xml(absolute(page))}"/>
${posts.map((p) => `<entry><title>${xml(entryTitle(p))}</title><id>${xml(absolute(`/post/${p.id}`))}</id><link rel="alternate" type="text/html" href="${xml(absolute(`/post/${p.id}`))}"/>
<published>${iso(p.created_at)}</published><updated>${iso(p.edited_at ?? p.created_at)}</updated><author><name>${xml(p.username)}</name></author>
${p.summary ? `<summary>${xml(p.summary)}</summary>` : ""}<content type="html">${xml(content(p.html + pictures(p.id)))}</content></entry>`).join("\n")}
</feed>`);
}

get("/feed", (c) => feed(c, tr`New topics in ${settings().name}`, "/",
  db.all(`${POSTS} AND p.id = t.first_post_id AND ${guest().topics}${NEWEST}`), (p) => p.title));
get("/forum/:id/feed", (c) => {
  const a = guest(), n = a.nodes.get(c.id);
  if (!n || !a.seesAll(c.id)) throw notFound("There is no public feed for this forum.");
  return feed(c, tr`${n.title}: new topics in ${settings().name}`, url("forum", n.id, n.title), db.all(`${POSTS} AND p.id = t.first_post_id AND t.forum_id = ?${NEWEST}`, n.id), (p) => p.title);
});
get("/topic/:id/feed", (c) => {
  const t = db.get("SELECT * FROM topics WHERE id = ? AND deleted_at IS NULL", c.id);
  if (!t || !guest().sees(t)) throw notFound("There is no public feed for this topic.");
  return feed(c, `${t.title} – ${settings().name}`, url("topic", t.id, t.title), db.all(`${POSTS} AND t.id = ?${NEWEST}`, t.id), (p) => `${p.username} in ${p.title}`);
});

/* ---------- Search engines ---------- */

/** Pages that are useless in a search result, or different for everyone. */
const PRIVATE = ["/search", "/new", "/new-topic", "/api/", "/post/", "/messages", "/notifications", "/account", "/login", "/register", "/forgot", "/reset/", "/invite/", "/invites", "/bookmarks", "/following", "/watch", "/alert/", "/confirm/", "/unsubscribe/", "/objection/", "/case/", "/report", "/mod", "/admin", "/member"];
get("/robots.txt", (c) => {
  const s = settings();
  const all = s.indexing === "1" ? [...PRIVATE.map((p) => `Disallow: ${p}`), "", `Sitemap: ${absolute("/sitemap.xml")}`] : ["Disallow: /"];
  const ai = s.blockAi === "1" ? [...AI_AGENTS.map((a) => `User-agent: ${a}`), "Disallow: /", ""] : [];
  return cached(c, "text/plain; charset=utf-8", [...ai, "User-agent: *", ...all, ""].join("\n"));
});

const PER_FILE = 20_000;
const topicsIn = () => `FROM topics t WHERE t.deleted_at IS NULL AND ${guest().topics}`;
const XML = "application/xml; charset=utf-8", NS = 'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"';
const entry = (path: string, changed?: number) => `<url><loc>${xml(absolute(path))}</loc>${changed ? `<lastmod>${iso(changed)}</lastmod>` : ""}</url>`;
const listed = () => { if (settings().indexing !== "1") throw notFound(); };
/** One file for forums and pages (0), then one for every 20,000 topics. */
get("/sitemap.xml", (c) => {
  listed();
  const files = 1 + Math.ceil(db.value(`SELECT COUNT(*) ${topicsIn()}`) / PER_FILE);
  return cached(c, XML, `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex ${NS}>${Array.from({ length: files }, (_, i) => `<sitemap><loc>${xml(absolute(`/sitemap/${i}`))}</loc></sitemap>`).join("")}</sitemapindex>`);
});
get("/sitemap/:id", (c) => {
  listed();
  const a = guest();
  const rows = c.id === 0
    ? [entry("/"), ...a.forums().filter((id) => a.seesAll(id)).map((id) => a.nodes.get(id)!).map((n) => entry(url("forum", n.id, n.title))), ...["rules", "privacy", "imprint"].filter((p) => published().has(p)).map((p) => entry(`/${p}`)), entry("/contact"),
      ...(front(a) ? [entry("/forums")] : []), ...allPages().filter((p) => p.live && p.id !== front(a)?.id && maySeePage(a, p)).map((p) => entry(pageHref(p), p.updated_at))]
    : db.all(`SELECT id, title, last_post_at ${topicsIn()} ORDER BY id LIMIT ? OFFSET ?`, PER_FILE, (c.id - 1) * PER_FILE).map((t) => entry(url("topic", t.id, t.title), t.last_post_at));
  if (!rows.length) throw notFound();
  return cached(c, XML, `<?xml version="1.0" encoding="UTF-8"?>\n<urlset ${NS}>${rows.join("\n")}</urlset>`);
});
