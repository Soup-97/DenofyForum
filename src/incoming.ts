/** Topics from feeds of other sites. */
import { Access } from "./access.ts";
import { needsFiles } from "./areas.ts";
import { isBanned } from "./auth.ts";
import { config } from "./config.ts";
import { db, type Row } from "./db.ts";
import { decodeBytes, feedOfPage, readFeed, toMarkdown, type Entry, type Feed } from "./feed-reader.ts";
import { fetchFile, type FetchRules } from "./fetch.ts";
import { createTopic } from "./forum.ts";
import { inLanguage, tr } from "./i18n.ts";
import { settings } from "./settings.ts";
import { DAY, MIN } from "./util.ts";

const MAX = 3_000_000, PER_RUN = 10, EXCERPT = 600, WHOLE = 15_000;
export const MIN_MINUTES = 10;
/** Tests reach their own small server this way. */
export const rules: FetchRules = {};
/** The administration enters these addresses, so they may be on the own network if the operator allows that. */
const access = (): FetchRules => ({ ...(config.privateNetwork ? { allowed: () => true } : {}), ...rules });

export class PageInstead extends Error { readonly feed: string; constructor(feed: string) { super("This is a web page, not a feed."); this.feed = feed; } }
export interface Got { feed?: Feed; etag: string; modified: string }
export async function load(url: string, etag = "", modified = ""): Promise<Got> {
  const r = await fetchFile(url, { ...access(), max: MAX, time: 15_000, headers: { Accept: "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.5", ...(etag && { "If-None-Match": etag }), ...(modified && { "If-Modified-Since": modified }) } });
  if (r.status === 304) return { etag, modified };
  if (r.status !== 200) throw new Error(`The other server answered with ${r.status}.`);
  const text = decodeBytes(r.body, r.type);
  try { return { feed: readFeed(text, r.url), etag: r.etag.slice(0, 300), modified: r.modified.slice(0, 100) }; }
  catch (e) { const found = feedOfPage(text, r.url); if (found || /html/i.test(r.type)) throw new PageInstead(found); throw e; }
}
/** For the administration, in plain words. */
export const inWords = (error: string) => { const n = /answered with (\d{3})/.exec(error)?.[1]; return n ? tr`The other server answered with the error ${n}.` : tr(error); };
export function explain(e: unknown): string {
  const x = e as Error & { code?: string }, is = (codes: RegExp) => codes.test(`${x.code} ${x.name}`);
  return is(/ENOTFOUND|EAI_AGAIN/) ? "The server with this address can't be found." : is(/EPERM/) || /^Address not/.test(x.message) ? "This address belongs to a private network or is not allowed." : is(/Timeout|Abort|ETIMEDOUT/) ? "The other server takes too long to answer."
    : is(/ECONNREFUSED|ECONNRESET|EHOSTUNREACH/) ? "The other server can't be reached." : is(/CERT|TLS|SSL/) ? "The encryption of the other server is not in order." : String(x.message || x).slice(0, 300);
}

/** Ends between two paragraphs, and closes code that was left open. */
function cut(text: string, max: number): string {
  if (text.length <= max * 1.3) return text;
  let out = "";
  for (const p of text.split(/\n{2,}/)) { if (out && out.length + p.length > max) break; out += (out && "\n\n") + p; }
  if (out.length > max * 2) { out = out.slice(0, max); out = out.slice(0, Math.max(out.lastIndexOf(" "), max / 2)).toWellFormed(); }
  return `${out}${(out.match(/^ {0,3}```/gm)?.length ?? 0) % 2 ? "\n```" : ""}\n\n…`;
}
export function asTopic(f: Row, e: Entry): { title: string; body: string } {
  const text = cut(toMarkdown(e.html, e.link || f.url), f.whole ? WHOLE : EXCERPT), prefix = f.prefix ? `${f.prefix} ` : "", from = URL.canParse(e.link) ? new URL(e.link).hostname.replace(/^www\./, "") : "";
  let title = prefix + (e.title || tr("Untitled"));
  if (title.length > 120) title = title.slice(0, 119).trimEnd().toWellFormed() + "…";
  const link = e.link.replace(/[()\s<>"]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
  return { title: title.padEnd(3, "."), body: [text, link && link.length < 1000 ? `${tr("Source:")} [${from}](${link})` : ""].filter(Boolean).join("\n\n") || e.title };
}

/** Empty if this account can start topics there. */
export function whyNot(f: Row): string {
  const u = db.get("SELECT * FROM users WHERE id = ? AND deleted_at IS NULL", f.user_id);
  if (!u || isBanned(u)) return "The account that should write the topics is banned or gone.";
  const a = new Access(u);
  const n = a.nodes.get(f.forum_id);
  if (n?.type !== "forum" || n.kind === "data" || needsFiles(n.kind)) return "Choose a forum. Databases, galleries and downloads don't work, because their entries need more than a text.";
  return a.can("topic", f.forum_id) ? "" : "The account that should write the topics may not start topics in this forum.";
}
const running = new Set<number>();
/** Reads one feed now and returns the number of new topics. The error, if any, is kept for the administration. */
export async function readNow(id: number, now = Date.now()): Promise<number> {
  const f = db.get("SELECT * FROM feeds WHERE id = ?", id);
  if (!f || running.has(id)) return 0;
  running.add(id);
  try {
    const wrong = whyNot(f);
    if (wrong) throw new Error(wrong);
    const got = await load(f.url, f.etag, f.modified);
    let made = 0, more = false;
    if (got.feed) inLanguage(settings().language, () => {
      const known = (e: Entry) => e.keys.some((k) => db.get("SELECT 1 FROM feed_entries WHERE feed_id = ? AND hash = ?", id, k));
      const note = (e: Entry, topic: number | null) => { for (const k of e.keys) db.run("INSERT INTO feed_entries VALUES (?1, ?2, ?3, ?4) ON CONFLICT DO UPDATE SET seen_at = ?4, topic_id = COALESCE(topic_id, ?3)", id, k, topic, now); };
      const fresh: Entry[] = [], here = new Set<string>();
      for (const e of got.feed!.entries) {
        const twice = e.keys.some((k) => here.has(k));
        for (const k of e.keys) here.add(k);
        if (known(e)) note(e, null); else if (!twice) fresh.push(e);
      }
      // Of what was there before the feed was added, only the newest few become topics
      const old = f.read_at === null ? fresh.splice(f.first) : [];
      db.tx(() => { for (const e of old) note(e, null); });
      more = fresh.length > PER_RUN;
      for (const e of fresh.reverse().slice(0, PER_RUN)) {
        const t = asTopic(f, e);
        // Together, so that a crash in between can't lead to a second topic
        db.tx(() => note(e, createTopic(f.forum_id, f.user_id, t.title, t.body)));
        made++;
      }
      db.run("DELETE FROM feed_entries WHERE feed_id = ? AND seen_at < ?", id, now - 90 * DAY);
    });
    // With more waiting, the next time must not be answered with “nothing new”
    db.run("UPDATE feeds SET read_at = ?, next_at = ?, error = '', fails = 0, etag = ?, modified = ? WHERE id = ?", now, now + f.minutes * MIN, more ? "" : got.etag, more ? "" : got.modified, id);
    return made;
  } catch (e) {
    // Slower and slower, but never less than once a day
    db.run("UPDATE feeds SET error = ?, fails = fails + 1, next_at = ? WHERE id = ?", explain(e), now + Math.min(DAY, f.minutes * MIN * 2 ** Math.min(f.fails, 8)), id);
    throw e;
  } finally { running.delete(id); }
}
let busy = false;
export async function readDue(now = Date.now()) {
  if (busy) return;
  busy = true;
  try { for (const f of db.all("SELECT id FROM feeds WHERE active = 1 AND next_at <= ? ORDER BY next_at LIMIT 5", now)) await readNow(f.id, now).catch(() => {}); } finally { busy = false; }
}
