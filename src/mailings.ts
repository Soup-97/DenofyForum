/** One message to many members: as a private message or an email. Sent in small batches, so that a restart neither loses nor repeats anything. */
import { db, type Row } from "./db.ts";
import { config, mailEnabled } from "./config.ts";
import { render, startConversation } from "./forum.ts";
import { sendMailing } from "./mails.ts";
import { settings } from "./settings.ts";
import { DAY, HOUR } from "./util.ts";

/** Everything is optional. Days and posts as numbers, 0 = doesn't matter. */
export interface Filter { groups: number[]; seenIn: number; notSeen: number; joinedIn: number; memberFor: number; minPosts: number; maxPosts: number | null }
export const NOBODY_LEFT_OUT: Filter = { groups: [], seenIn: 0, notSeen: 0, joinedIn: 0, memberFor: 0, minPosts: 0, maxPosts: null };
export const filterOf = (m: Row): Filter => { try { return { ...NOBODY_LEFT_OUT, ...JSON.parse(m.filter) }; } catch { return NOBODY_LEFT_OUT; } };

/** Who can be reached at all, no matter what was chosen. */
const HERE = "u.deleted_at IS NULL AND u.held = 0 AND (u.banned_at IS NULL OR (u.banned_until IS NOT NULL AND u.banned_until <= ?1)) AND u.id <> ?2";
function fits(f: Filter): string {
  const now = Date.now(), n = (x: number) => String(Math.trunc(Number(x)) || 0), ago = (days: number) => n(now - days * DAY), groups = f.groups.map(n).join(",");
  return [HERE, ...(groups ? [`(u.group_id IN (${groups}) OR EXISTS (SELECT 1 FROM user_groups x WHERE x.user_id = u.id AND x.group_id IN (${groups})))`] : []),
    ...(f.seenIn ? [`u.last_seen_at >= ${ago(f.seenIn)}`] : []), ...(f.notSeen ? [`u.last_seen_at < ${ago(f.notSeen)}`] : []), ...(f.joinedIn ? [`u.created_at >= ${ago(f.joinedIn)}`] : []), ...(f.memberFor ? [`u.created_at < ${ago(f.memberFor)}`] : []),
    ...(f.minPosts ? [`u.post_count >= ${n(f.minPosts)}`] : []), ...(f.maxPosts !== null ? [`u.post_count <= ${n(f.maxPosts)}`] : [])].join(" AND ");
}
/** An email needs a confirmed address, and news need the member's consent on top. */
const reachable = (m: Row) => m.way === "message" ? "1" : m.kind === "news" ? "u.email_verified_at IS NOT NULL AND u.news_at IS NOT NULL" : "u.email_verified_at IS NOT NULL";
export interface Count { fit: number; get: number; unconfirmed: number; noConsent: number }
export function count(m: Row): Count {
  const r = db.get(`SELECT COUNT(*) fit, COALESCE(SUM(${reachable(m)}), 0) get, COALESCE(SUM(u.email_verified_at IS NULL), 0) unconfirmed, COALESCE(SUM(u.email_verified_at IS NOT NULL AND u.news_at IS NULL), 0) no FROM users u WHERE ${fits(filterOf(m))}`, Date.now(), m.by_id)!;
  return { fit: r.fit, get: r.get, unconfirmed: m.way === "email" ? r.unconfirmed : 0, noConsent: m.way === "email" && m.kind === "news" ? r.no : 0 };
}
export const mailing = (id: number) => db.get("SELECT m.*, u.username FROM mailings m JOIN users u ON u.id = m.by_id WHERE m.id = ?", id);
export const mailings = () => db.all("SELECT m.*, u.username, (SELECT COUNT(*) FROM mailing_people p WHERE p.mailing_id = m.id) people, (SELECT COUNT(*) FROM mailing_people p WHERE p.mailing_id = m.id AND p.state = 1) sent FROM mailings m JOIN users u ON u.id = m.by_id ORDER BY m.id DESC LIMIT 100");
export const progress = (id: number): { waiting: number; sent: number; left: number } => {
  const n = new Map(db.all("SELECT state, COUNT(*) n FROM mailing_people WHERE mailing_id = ? GROUP BY state", id).map((r) => [r.state, r.n as number]));
  return { waiting: n.get(0) ?? 0, sent: n.get(1) ?? 0, left: n.get(2) ?? 0 };
};

/** Writes down who gets it. From then on nobody is added and nobody gets it twice. */
export function start(m: Row): number {
  return db.tx(() => {
    if (!db.run("UPDATE mailings SET state = 'sending', started_at = ? WHERE id = ? AND state = 'draft'", Date.now(), m.id).changes) return 0;
    return db.run(`INSERT INTO mailing_people (mailing_id, user_id) SELECT ${Number(m.id)}, u.id FROM users u WHERE ${fits(filterOf(m))} AND ${reachable(m)}`, Date.now(), m.by_id).changes;
  });
}
export const stop = (id: number) => db.run("UPDATE mailings SET state = 'stopped' WHERE id = ? AND state = 'sending'", id).changes > 0;
export const goOn = (id: number) => db.run("UPDATE mailings SET state = 'sending' WHERE id = ? AND state = 'stopped'", id).changes > 0;

/** Markdown reads badly in an email: lists and links stay, the rest becomes plain text. */
export function asText(body: string): string {
  const entity: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
  return render(body).html.replace(/<a [^>]*?href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g, (_, href: string, text: string) => { const to = href.startsWith("/") ? config.siteUrl + href : href, t = text.replace(/<[^>]*>/g, ""); return !t.trim() || t === to || t === href ? to : `${t} (${to})`; })
    .replace(/<li[^>]*>/g, "- ").replace(/<br\s*\/?>|<\/li>|<\/tr>/g, "\n").replace(/<\/(?:p|h\d|ul|ol|pre|blockquote|table|details)>/g, "\n\n").replace(/<[^>]*>/g, "")
    .replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => entity[e]).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
const named = (text: string, u: Row) => text.replaceAll("{name}", u.username);
/** Hands one copy over. Email waits in the queue for outgoing mail, in the same transaction. */
function hand(m: Row, u: Row, test = false) {
  if (m.way === "email") return sendMailing(u, named(m.title, u), asText(named(m.body, u)), m.kind === "news");
  const id = startConversation(m.by_id, [u.id], named(m.title, u), named(m.body, u));
  if (test) return;
  db.run("UPDATE conversations SET mailing_id = ? WHERE id = ?", m.id, id);
  // News must not come by email through the back door, as “You have a new message”
  if (m.kind === "news" && !u.news_at) db.run("UPDATE conversation_members SET mailed_id = (SELECT last_message_id FROM conversations WHERE id = ?1) WHERE conversation_id = ?1 AND user_id = ?2", id, u.id);
}
export const test = (m: Row, u: Row) => hand({ ...m, by_id: u.id }, u, true);

const BATCH = 25;
let nextMail = 0;
/** Emails per hour, so that the mail provider doesn't take the forum for a spammer. */
export const perHour = () => Math.max(1, Number(settings().mailingRate) || 600);
export function sendDue(now = Date.now()) {
  for (const m of db.all("SELECT * FROM mailings WHERE state = 'sending' ORDER BY id")) {
    if (m.way === "email") {
      // Passwords and confirmations come first: nothing is added while many emails still wait
      if (now < nextMail || !mailEnabled || db.value("SELECT COUNT(*) FROM mail_queue") > BATCH) continue;
    }
    db.tx(() => {
      const list = db.all("SELECT u.* FROM mailing_people p JOIN users u ON u.id = p.user_id WHERE p.mailing_id = ? AND p.state = 0 ORDER BY p.user_id LIMIT ?", m.id, m.way === "email" ? Math.min(BATCH, Math.max(1, Math.ceil(perHour() / 60))) : BATCH);
      let sent = 0;
      for (const u of list) {
        // Things may have changed since it began: consent withdrawn, banned, account deleted
        const ok = db.get(`SELECT 1 FROM users u WHERE ${HERE} AND ${reachable(m)} AND u.id = ?3`, now, m.by_id, u.id);
        if (ok) { hand(m, u); sent++; }
        db.run("UPDATE mailing_people SET state = ?, sent_at = ? WHERE mailing_id = ? AND user_id = ?", ok ? 1 : 2, ok ? now : null, m.id, u.id);
      }
      if (m.way === "email" && sent) nextMail = now + Math.floor(sent * HOUR / perHour());
      if (!db.get("SELECT 1 FROM mailing_people WHERE mailing_id = ? AND state = 0 LIMIT 1", m.id)) db.run("UPDATE mailings SET state = 'done', done_at = ? WHERE id = ?", now, m.id);
    });
  }
}

/* ---------- Consent ---------- */

/** News by email are only for members who asked for them. The time is kept as proof. */
export const setNews = (userId: number, on: boolean) => db.run("UPDATE users SET news_at = CASE WHEN ? THEN COALESCE(news_at, ?) END WHERE id = ?", on ? 1 : 0, Date.now(), userId);
export const offersNews = () => mailEnabled && settings().news === "1";
