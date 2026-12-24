/** Following and muting, bookmarks, groups, badges, ranks, profile fields and invitations. */
import { inLanguage, tr } from "./i18n.ts";
import { Access } from "./access.ts";
import { isBanned } from "./auth.ts";
import { db, type Row } from "./db.ts";
import { tellUser } from "./live.ts";
import { place } from "./notices.ts";
import { languageOf, settings } from "./settings.ts";
import { REGULAR, trustOf } from "./trust.ts";
import { DAY, newToken } from "./util.ts";
import { seesProfile } from "./who.ts";

/** News that aren't about a post. `kind` is one of those in notices.ts. */
export function alert(userId: number, text: () => string, link: string, kind = "group") {
  const u = db.get("SELECT language FROM users WHERE id = ?", userId), to = place(userId, kind);
  if (!to) return;
  db.run("INSERT INTO alerts (user_id, text, link, created_at, kind, hidden) VALUES (?, ?, ?, ?, ?, ?)", userId, inLanguage(languageOf(u), text), link, Date.now(), kind, to.hidden);
  tellUser(userId, to.push);
}

export const cleanUp = (now = Date.now()) => db.run("DELETE FROM alerts WHERE read_at < ?1 OR (hidden = 1 AND created_at < ?1)", now - 90 * DAY);

/* ---------- Following and muting ---------- */

export type Kind = "forum" | "label" | "member";
export const KINDS: Kind[] = ["forum", "label", "member"];
export const watching = (userId: number, kind: Kind, ref: number): number => db.value("SELECT level FROM watches WHERE user_id = ? AND kind = ? AND ref = ?", userId, kind, ref) ?? 0;
export function watch(userId: number, kind: Kind, ref: number, level: number) {
  if (level) db.run("INSERT OR REPLACE INTO watches VALUES (?, ?, ?, ?)", userId, kind, ref, level > 0 ? 1 : -1);
  else db.run("DELETE FROM watches WHERE user_id = ? AND kind = ? AND ref = ?", userId, kind, ref);
}
/**
 * SQL condition for lists: leaves out muted topics, but never those a member follows. A muted forum includes its subforums.
 * Expects the topic as `t`.
 */
export function notMuted(userId: number): string {
  if (!userId || !db.get("SELECT 1 FROM watches WHERE user_id = ? AND level = -1", userId)) return "";
  const mine = `SELECT ref FROM watches WHERE user_id = ${Number(userId)} AND level = -1 AND kind =`;
  return ` AND (EXISTS (SELECT 1 FROM follows f WHERE f.topic_id = t.id AND f.user_id = ${Number(userId)}) OR NOT (
    t.forum_id IN (${mine} 'forum') OR (SELECT parent_id FROM nodes WHERE id = t.forum_id) IN (${mine} 'forum') OR t.user_id IN (${mine} 'member')
    OR EXISTS (SELECT 1 FROM topic_labels x WHERE x.topic_id = t.id AND x.label_id IN (${mine} 'label'))))`;
}
/** Everyone who wants to hear about a new topic. */
export const watchers = (topicId: number): number[] => db.all(
  `SELECT DISTINCT w.user_id FROM watches w JOIN topics t ON t.id = ? JOIN nodes n ON n.id = t.forum_id WHERE w.level = 1 AND (
     (w.kind = 'forum' AND w.ref IN (t.forum_id, n.parent_id)) OR (w.kind = 'member' AND w.ref = t.user_id)
     OR (w.kind = 'label' AND w.ref IN (SELECT label_id FROM topic_labels WHERE topic_id = t.id)))`, topicId)
  .map((r) => r.user_id).filter((id) => db.get(`SELECT 1 FROM topics t WHERE t.id = ?${notMuted(id)}`, topicId));

/* ---------- Bookmarks ---------- */

export const bookmark = (userId: number, postId: number, note: string, remindAt: number | null) => db.run(
  "INSERT INTO bookmarks VALUES (?, ?, ?, ?, ?) ON CONFLICT (user_id, post_id) DO UPDATE SET note = excluded.note, remind_at = excluded.remind_at", userId, postId, note, remindAt, Date.now());
export const bookmarkOf = (userId: number, postId: number) => db.get("SELECT * FROM bookmarks WHERE user_id = ? AND post_id = ?", userId, postId);
export function remindDue(now = Date.now()) {
  for (const b of db.all("SELECT b.*, t.title, t.forum_id, t.user_id author_id, p.deleted_at gone, t.deleted_at topic_gone FROM bookmarks b JOIN posts p ON p.id = b.post_id JOIN topics t ON t.id = p.topic_id WHERE b.remind_at <= ? LIMIT 200", now)) {
    db.run("UPDATE bookmarks SET remind_at = NULL WHERE user_id = ? AND post_id = ?", b.user_id, b.post_id);
    const u = db.get("SELECT * FROM users WHERE id = ?", b.user_id);
    if (!b.gone && !b.topic_gone && u && new Access(u).sees({ forum_id: b.forum_id, user_id: b.author_id })) alert(b.user_id, () => tr`Reminder: ${b.title}${b.note ? ` (${b.note})` : ""}`, `/post/${b.post_id}`, "reminder");
  }
}

/* ---------- Groups ---------- */

export const groupsOf = (userId: number) => db.all("SELECT g.*, x.auto FROM user_groups x JOIN groups g ON g.id = x.group_id WHERE x.user_id = ? ORDER BY g.name", userId);
export function joinGroup(userId: number, groupId: number, auto = false) {
  db.tx(() => {
    // Team groups are given by administrators only, as a member's main group.
    if (!db.get("SELECT 1 FROM groups WHERE id = ? AND builtin = 0 AND is_staff = 0 AND areas = ''", groupId)) return;
    db.run("INSERT OR IGNORE INTO user_groups VALUES (?, ?, ?, ?)", userId, groupId, auto ? 1 : 0, Date.now());
    db.run("DELETE FROM group_requests WHERE user_id = ? AND group_id = ?", userId, groupId);
  });
}
export const leaveGroup = (userId: number, groupId: number) => db.run("DELETE FROM user_groups WHERE user_id = ? AND group_id = ?", userId, groupId);
const REACTIONS = "(SELECT COUNT(DISTINCT r.user_id) FROM reactions r JOIN posts p ON p.id = r.post_id WHERE p.user_id = u.id AND p.deleted_at IS NULL)";
/** Members enter automatic groups when they fulfil the rules, and leave when they no longer do. */
export function promote(now = Date.now()) {
  for (const g of db.all("SELECT * FROM groups WHERE joining = 'auto' AND is_staff = 0 AND areas = '' AND builtin = 0")) {
    const fits = `u.deleted_at IS NULL AND u.banned_at IS NULL AND u.post_count >= ${g.need_posts} AND u.created_at <= ${now - g.need_days * DAY} AND (${g.need_reactions} = 0 OR ${REACTIONS} >= ${g.need_reactions})`;
    for (const u of db.all(`SELECT u.id FROM users u WHERE ${fits} AND NOT EXISTS (SELECT 1 FROM user_groups x WHERE x.user_id = u.id AND x.group_id = ?) LIMIT 1000`, g.id)) {
      joinGroup(u.id, g.id, true);
      alert(u.id, () => tr`You are now in the group “${g.name}”`, "/groups");
    }
    db.run(`DELETE FROM user_groups WHERE group_id = ? AND auto = 1 AND user_id NOT IN (SELECT u.id FROM users u WHERE ${fits})`, g.id);
  }
}
export function ruleText(g: Row): string {
  const parts = [g.need_posts && tr`${g.need_posts} posts`, g.need_days && tr`${g.need_days} days of membership`, g.need_reactions && tr`reactions from ${g.need_reactions} different people`].filter(Boolean);
  return parts.length ? parts.join(", ") : "nothing else";
}

/* ---------- Badges and ranks ---------- */

export const RULES: Record<string, { label: string; count: string }> = {
  posts: { label: "Posts", count: "u.post_count" },
  topics: { label: "Topics started", count: "(SELECT COUNT(*) FROM topics t WHERE t.user_id = u.id AND t.deleted_at IS NULL)" },
  reactions: { label: "Reactions received", count: "(SELECT COUNT(*) FROM reactions r JOIN posts p ON p.id = r.post_id WHERE p.user_id = u.id AND p.deleted_at IS NULL)" },
  solutions: { label: "Topics solved", count: "(SELECT COUNT(*) FROM topics t JOIN posts p ON p.id = t.solution_id WHERE p.user_id = u.id AND t.deleted_at IS NULL)" },
  days: { label: "Days as a member", count: `((unixepoch() * 1000 - u.created_at) / ${DAY})` },
};
export function giveBadge(userId: number, b: Row, reason = ""): boolean {
  if (!db.run("INSERT OR IGNORE INTO user_badges VALUES (?, ?, ?, ?)", userId, b.id, reason, Date.now()).changes) return false;
  alert(userId, () => tr`You received the badge “${tr(b.title)}”${reason ? `: ${reason}` : ""}`, `/member/${userId}`, "badge");
  return true;
}
/** Only looks at people who were here lately, so it stays quick in large forums. */
export function awardBadges(now = Date.now()) {
  for (const b of db.all("SELECT * FROM badges WHERE rule <> ''")) {
    const due = db.all(`SELECT u.id FROM users u WHERE u.deleted_at IS NULL AND u.last_seen_at > ? AND NOT EXISTS (SELECT 1 FROM user_badges x WHERE x.user_id = u.id AND x.badge_id = ?) AND ${RULES[b.rule].count} >= ? LIMIT 1000`, now - 2 * DAY, b.id, b.amount);
    for (const u of due) giveBadge(u.id, b);
  }
}
export const badgesOf = (userId: number) => db.all("SELECT b.*, x.reason, x.created_at FROM user_badges x JOIN badges b ON b.id = x.badge_id WHERE x.user_id = ? ORDER BY x.created_at, b.id", userId);
export const ranks = () => db.all("SELECT * FROM ranks ORDER BY posts");
export const rankFor = (list: Row[], posts: number): string => list.filter((r) => r.posts <= posts).at(-1)?.title ?? "";

/* ---------- Profile fields ---------- */

export const fields = () => db.all("SELECT * FROM profile_fields ORDER BY position, id");
/** Field values this person may see. */
export const valuesFor = (a: Access, userId: number, inPosts = false) => !seesProfile(a, db.get("SELECT id, see_profile FROM users WHERE id = ?", userId)!) ? [] : db.all(
  `SELECT f.*, v.value FROM profile_values v JOIN profile_fields f ON f.id = v.field_id
   WHERE v.user_id = ? AND (f.audience = 'all' OR (f.audience = 'members' AND ? = 1) OR ? = 1)${inPosts ? " AND f.in_posts = 1" : ""} ORDER BY f.position, f.id`, userId, a.user ? 1 : 0, a.isStaff || a.user?.id === userId ? 1 : 0);
/** Checks one entered value. Returns an error message or an empty string. */
export function checkValue(f: Row, v: string): string {
  if (!v) return "";
  if (f.kind === "link") { try { if (!["https:", "http:"].includes(new URL(v).protocol)) throw 0; } catch { return tr`“${f.title}” needs a complete address that starts with https://`; } }
  if (f.kind === "choice" && !f.choices.split("\n").includes(v)) return tr`Choose one of the answers for “${f.title}”.`;
  return "";
}
export function setValue(userId: number, fieldId: number, value: string) {
  if (value) db.run("INSERT OR REPLACE INTO profile_values VALUES (?, ?, ?)", userId, fieldId, value);
  else db.run("DELETE FROM profile_values WHERE user_id = ? AND field_id = ?", userId, fieldId);
}

/* ---------- Invitations ---------- */

const OPEN = 5;
export function mayInvite(a: Access): boolean {
  if (!a.user || a.mustConfirm || a.mustAgree) return false;
  const who = settings().invites;
  return a.isStaff || who === "members" || (who === "regular" && trustOf(a.user) >= REGULAR);
}
export const invitesOf = (userId: number) => db.all("SELECT i.*, g.name group_name FROM invites i LEFT JOIN groups g ON g.id = i.group_id WHERE i.user_id = ? ORDER BY i.id DESC LIMIT 100", userId);
export const isOpen = (i: Row, now = Date.now()) => i.uses < i.max_uses && i.expires_at > now;
export function createInvite(a: Access, o: { note: string; uses: number; days: number; groupId: number | null }): string {
  if (!a.isStaff && invitesOf(a.user!.id).filter((i) => isOpen(i)).length >= OPEN) return tr`You already have ${OPEN} open invitations. Withdraw one first.`;
  db.run("INSERT INTO invites (token, user_id, group_id, note, max_uses, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    newToken().slice(0, 24), a.user!.id, a.isAdmin ? o.groupId : null, o.note, a.isStaff ? o.uses : 1, Date.now(), Date.now() + o.days * DAY);
  return "";
}
export function invite(token: string): Row | undefined {
  const i = token.length >= 20 ? db.get("SELECT * FROM invites WHERE token = ?", token) : undefined;
  const by = i && isOpen(i) ? db.get("SELECT * FROM users WHERE id = ? AND deleted_at IS NULL", i.user_id) : undefined;
  return by && !isBanned(by) ? { ...i!, username: by.username } : undefined;
}
/** Takes one use. False if somebody else was faster. */
export const takeInvite = (id: number) => db.run("UPDATE invites SET uses = uses + 1 WHERE id = ? AND uses < max_uses", id).changes > 0;
export const giveBackInvite = (id: number) => db.run("UPDATE invites SET uses = uses - 1 WHERE id = ?", id);
