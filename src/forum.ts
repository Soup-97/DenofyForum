/** Domain logic: topics, posts, reactions, notifications, moderation. Knows nothing about HTTP. */
import { inLanguage, tr } from "./i18n.ts";
import { Access, idList } from "./access.ts";
import { nameKey } from "./auth.ts";
import { config } from "./config.ts";
import { db, type Row } from "./db.ts";
import { emit, filterText } from "./hooks.ts";
import { attachedOf, setAttached, type Attached } from "./attached.ts";
import * as files from "./files.ts";
import { cardOf, ownTitle, queueLinks } from "./links.ts";
import { renderMarkdown, withoutSpoilers } from "./markdown.ts";
import { notMuted, watchers, watching } from "./community.ts";
import { tellTopic, tellUser } from "./live.ts";
import { copyStops } from "./stops.ts";
import { checkText } from "./rules.ts";
import { FORUMS_ONLY, saveExtras, storedText, type Values } from "./areas.ts";
import { place, pushed, wants } from "./notices.ts";
import { settings } from "./settings.ts";
import { REGULAR, trustOf } from "./trust.ts";

export const REACTIONS: Record<string, { label: string; icon: string }> = {
  thanks: { label: "Thanks", icon: "🙏" },
  helpful: { label: "Helpful", icon: "💡" },
  strong: { label: "Strong", icon: "💪" },
  haha: { label: "Haha", icon: "😄" },
  hmm: { label: "Hmm", icon: "🤔" },
};

/** Finds members by an earlier name, too. */
export const lookupUser = (name: string) =>
  (db.get("SELECT id, username FROM users WHERE username_key = ? AND deleted_at IS NULL", nameKey(name))
    ?? db.get("SELECT u.id, u.username FROM old_names o JOIN users u ON u.id = o.user_id WHERE o.name_key = ? AND u.deleted_at IS NULL LIMIT 1", nameKey(name))) as { id: number; username: string } | undefined;
export const render = (body: string) => renderMarkdown(body, lookupUser, { card: cardOf, own: ownTitle, file: (key) => {
  const f = files.byKey(key);
  return f && { name: f.name, size: files.size(f.size), image: files.isImage(f), width: f.width, height: f.height };
} });
/** Shows newly found link titles in a post that is already there. */
export function renderAgain(postId: number) {
  const p = db.get("SELECT body FROM posts WHERE id = ?", postId);
  if (p) db.run("UPDATE posts SET html = ? WHERE id = ?", render(p.body).html, postId);
}

export function checkTitle(t: string): string {
  if (t.length < 3) return "The title needs at least 3 characters.";
  if (t.length > 120) return "The title can have at most 120 characters.";
  return "";
}
export function checkBody(b: string): string {
  if (!b) return "Write something in the text box first.";
  if (b.length > config.maxPostLength) return tr`The text is too long. The limit is ${config.maxPostLength} characters, yours has ${b.length}.`;
  return "";
}

/* ---------- Counters ---------- */

function refreshTopic(id: number) {
  const last = db.get(
    `SELECT p.id, p.user_id, p.created_at FROM posts p JOIN topics t ON t.id = p.topic_id
     WHERE p.topic_id = ? AND (p.deleted_at IS NULL OR p.id = t.first_post_id) ORDER BY p.id DESC LIMIT 1`, id)!;
  db.run(
    `UPDATE topics SET last_post_id = ?, last_post_at = ?, last_user_id = ?,
       reply_count = (SELECT COUNT(*) FROM posts WHERE topic_id = topics.id AND deleted_at IS NULL AND id <> topics.first_post_id)
     WHERE id = ?`, last.id, last.created_at, last.user_id, id);
}
function refreshForum(id: number) {
  const n = db.get("SELECT COUNT(*) topics, COALESCE(SUM(reply_count + 1), 0) posts FROM topics WHERE forum_id = ? AND deleted_at IS NULL", id)!;
  const last = db.get("SELECT id FROM topics WHERE forum_id = ? AND deleted_at IS NULL ORDER BY last_post_id DESC LIMIT 1", id);
  db.run("UPDATE nodes SET topic_count = ?, post_count = ?, last_topic_id = ? WHERE id = ?", n.topics, n.posts, last?.id ?? null, id);
}
function refreshUser(id: number) {
  db.run(
    `UPDATE users SET post_count = (SELECT COUNT(*) FROM posts p JOIN topics t ON t.id = p.topic_id
       WHERE p.user_id = users.id AND p.deleted_at IS NULL AND t.deleted_at IS NULL) WHERE id = ?`, id);
}

/** Everyone this member has blocked. Team members always get through. */
export const blockedBy = (userId: number): Set<number> => new Set(db.all(
  "SELECT b.blocked_id id FROM blocks b JOIN users u ON u.id = b.blocked_id JOIN groups g ON g.id = u.group_id WHERE b.user_id = ? AND g.is_staff = 0", userId).map((r) => r.id));

/* ---------- Notifications ---------- */

type NoticeType = "topic" | "mention" | "reply" | "reaction" | "solution";
function notify(userId: number, actorId: number, type: NoticeType, postId: number) {
  if (userId === actorId || blockedBy(userId).has(actorId)) return;
  const to = place(userId, type);
  if (!to) return;
  db.run("INSERT INTO notifications (user_id, actor_id, type, post_id, created_at, hidden) VALUES (?, ?, ?, ?, ?, ?)", userId, actorId, type, postId, Date.now(), to.hidden);
  tellUser(userId, to.push);
}
/** A title as the text of a link in Markdown. */
/** A title as the text of a link in Markdown, where square brackets can't stand. */
const nameIn = (title: string) => title.replace(/[\\[\]]/g, (c) => ({ "[": "(", "]": ")" })[c] ?? "/");
/** Questions about a download get a topic of their own, if its area says where. Never for private ones: the title would tell others. */
function openSupport(topic: Row) {
  const t = db.get("SELECT t.*, n.support_id, n.private_topics FROM topics t JOIN nodes n ON n.id = t.forum_id WHERE t.id = ? AND n.kind = 'downloads'", topic.id);
  if (!t?.support_id || t.support_topic_id || t.private_topics || !db.get("SELECT 1 FROM nodes WHERE id = ? AND type = 'forum' AND kind = '' AND private_topics = 0", t.support_id)) return;
  const id = createTopic(t.support_id, t.user_id, t.title, inLanguage(settings().language, () => tr`Questions and answers about [${nameIn(t.title)}](/topic/${t.id}).`));
  db.run("UPDATE topics SET support_topic_id = ? WHERE id = ?", id, t.id);
}
function canSee(userId: number, topicId: number): boolean {
  const user = db.get("SELECT * FROM users WHERE id = ?", userId), topic = db.get("SELECT * FROM topics WHERE id = ?", topicId);
  return !!user && !!topic && new Access(user).sees(topic);
}
function announce(topic: Row, postId: number, authorId: number, r: { mentions: number[]; links: string[] }) {
  const { mentions } = r;
  queueLinks(postId, topic.forum_id, r.links);
  tellTopic(topic.id);
  emit(db.value("SELECT first_post_id FROM topics WHERE id = ?", topic.id) === postId ? "topic.published" : "post.published", { topicId: topic.id, postId });
  if (db.value("SELECT first_post_id FROM topics WHERE id = ?", topic.id) === postId) openSupport(topic);
  const told = new Set([authorId]);
  for (const id of mentions.slice(0, 20)) {
    if (told.has(id) || !canSee(id, topic.id)) continue;
    told.add(id);
    notify(id, authorId, "mention", postId);
  }
  // At most one unread reply notification per topic, or the list would overflow. Unread comments don't hide a new version.
  const version = db.get("SELECT 1 FROM versions WHERE post_id = ?", postId) ? " AND EXISTS (SELECT 1 FROM versions v WHERE v.post_id = n.post_id)" : "";
  const followers = db.all(
    `SELECT user_id FROM follows f WHERE topic_id = ? AND NOT EXISTS (
       SELECT 1 FROM notifications n JOIN posts p ON p.id = n.post_id
       WHERE n.user_id = f.user_id AND n.type = 'reply' AND n.read_at IS NULL AND p.topic_id = f.topic_id${version})`, topic.id);
  for (const { user_id } of followers) {
    if (!told.has(user_id) && canSee(user_id, topic.id) && watching(user_id, "member", authorId) >= 0) notify(user_id, authorId, "reply", postId);
  }
  if (db.value("SELECT first_post_id FROM topics WHERE id = ?", topic.id) !== postId) return;
  for (const id of watchers(topic.id)) {
    if (!told.has(id) && canSee(id, topic.id)) notify(id, authorId, "topic", postId);
  }
}
/** Only notifications about posts the member may (still) see. */
const noticeWhere = (a: Access) =>
  `n.user_id = ${Number(a.user!.id)} AND p.deleted_at IS NULL AND t.deleted_at IS NULL AND ${a.topics}`;
const NOTICE_FROM = "FROM notifications n JOIN posts p ON p.id = n.post_id JOIN topics t ON t.id = p.topic_id JOIN users u ON u.id = n.actor_id";
/** The version of a download that a reply announces. */
const VERSION = "(SELECT v.name FROM versions v WHERE v.post_id = n.post_id AND n.type = 'reply') version";
export const unreadNotices = (a: Access): number => db.value(`SELECT COUNT(*) ${NOTICE_FROM} WHERE ${noticeWhere(a)} AND n.read_at IS NULL AND n.hidden = 0`) +
  db.value("SELECT COUNT(*) FROM decisions WHERE user_id = ? AND read_at IS NULL", a.user!.id) +
  db.value("SELECT COUNT(*) FROM reports WHERE user_id = ? AND outcome <> '' AND seen_at IS NULL", a.user!.id) +
  db.value("SELECT COUNT(*) FROM alerts WHERE user_id = ? AND read_at IS NULL AND hidden = 0", a.user!.id);
/** What is new and may come as a message from the browser, newest first. What isn't shown on the site counts for a day. */
export function newsToPush(a: Access, now = Date.now()): Row[] {
  const u = a.user!, fresh = (x: string) => `${x}.read_at IS NULL AND (${x}.hidden = 0 OR ${x}.created_at > ${now - 86400_000})`;
  return [
    ...db.all(`SELECT 'notice' source, n.id, n.type, t.title, u.username, n.created_at, ${VERSION} ${NOTICE_FROM} WHERE ${noticeWhere(a)} AND ${fresh("n")} AND ${pushed(u, "n.type")}`),
    ...db.all(`SELECT 'alert' source, x.id, x.text title, x.created_at FROM alerts x WHERE x.user_id = ? AND ${fresh("x")} AND ${pushed(u, "x.kind")}`, u.id),
    ...(wants(u, "push", "decision") ? db.all("SELECT 'decision' source, * FROM decisions WHERE user_id = ? AND read_at IS NULL", u.id) : []),
    ...(wants(u, "push", "message") ? db.all(`SELECT 'message' source, c.id, c.title, x.created_at, w.username FROM conversation_members m JOIN conversations c ON c.id = m.conversation_id JOIN messages x ON x.id = c.last_message_id JOIN users w ON w.id = x.user_id
      WHERE m.user_id = ? AND x.id > m.last_read_id AND x.user_id <> m.user_id`, u.id) : []),
  ].sort((x, y) => y.created_at - x.created_at);
}
export const notices = (a: Access, limit = 60) =>
  db.all(`SELECT n.*, t.title, u.username, u.avatar_at, ${VERSION} ${NOTICE_FROM} WHERE ${noticeWhere(a)} AND n.hidden = 0 ORDER BY n.id DESC LIMIT ?`, limit);

export const unreadNoticesToMail = (a: Access, from: number, until: number) =>
  db.all(`SELECT n.type, n.post_id, t.title, u.username, ${VERSION} ${NOTICE_FROM} WHERE ${noticeWhere(a)} AND n.read_at IS NULL AND n.mailed_at IS NULL AND n.created_at BETWEEN ? AND ? ORDER BY n.id`, from, until);

/* ---------- Writing ---------- */

function insertPost(topicId: number, userId: number, body: string, ftsTitle: string) {
  const r = render(body);
  const { id } = db.run("INSERT INTO posts (topic_id, user_id, body, html, created_at) VALUES (?, ?, ?, ?, ?)", topicId, userId, body, r.html, Date.now());
  db.run("INSERT INTO posts_fts (rowid, title, body) VALUES (?, ?, ?)", id, ftsTitle, withoutSpoilers(body));
  files.bind("post_id", id, r.files, userId);
  return { id, mentions: r.mentions, links: r.links };
}

/** New members wait for approval if the administration has turned that on, and so do texts that match a rule. */
export const needsApproval = (a: Access, forumId: number, body: string) =>
  !a.can("moderate", forumId) && (!!a.user!.held || (trustOf(a.user!) < REGULAR && checkText(body) === "hold") || a.user!.post_count < Number(settings().approval) || linksHeld(a, forumId, body));

/** Spammers often post something harmless first and add their link later, so this also applies to edits. */
export const linksHeld = (a: Access, forumId: number, body: string) =>
  !a.can("moderate", forumId) && a.user!.post_count < Number(settings().holdLinks) && outsideLinks(body).length > 0;
export function outsideLinks(body: string): string[] {
  const own = new URL(config.siteUrl).host;
  return (body.match(/(?:https?:\/\/|\bwww\.)[^\s<>()\[\]"]+/gi) ?? []).filter((l) => {
    try { return new URL(/^www/i.test(l) ? `http://${l}` : l).host !== own; } catch { return true; }
  });
}

export interface PollInput { question: string; options: string[]; multi: boolean; days: number }
/** More would only be noise. */
export const MAX_LABELS = 3;
export interface TopicExtras { labelIds?: number[]; pending?: boolean; poll?: PollInput; summary?: string; values?: Values; attached?: Attached }

/** What the search finds a post by. For the first one, that includes summary and fields of its topic. */
export const searchable = (post: Row, topic: Row, body: string) => withoutSpoilers(body) + (post.id === topic.first_post_id ? `\n${storedText(topic.id)}` : "").trimEnd();
/** Summary and fields of an article or entry. */
export function setExtras(topicId: number, x: Pick<TopicExtras, "summary" | "values">) {
  if (x.summary === undefined && !x.values) return;
  db.tx(() => {
    saveExtras(topicId, x);
    const t = db.get("SELECT * FROM topics WHERE id = ?", topicId)!, p = db.get("SELECT id, body FROM posts WHERE id = ?", t.first_post_id);
    if (p) db.run("UPDATE posts_fts SET body = ? WHERE rowid = ?", searchable(p, t, p.body), p.id);
  });
}

export function createTopic(forumId: number, userId: number, title: string, body: string, x: TopicExtras = {}): number {
  title = filterText(title); body = filterText(body);
  const pending = !!x.pending;
  const { id, postId } = db.tx(() => {
    const now = Date.now();
    const { id } = db.run(
      "INSERT INTO topics (forum_id, user_id, title, created_at, last_post_at, last_user_id, pending, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      forumId, userId, title, now, now, userId, pending ? 1 : 0, pending ? now : null);
    setLabels(id, x.labelIds ?? []);
    const p = insertPost(id, userId, body, title);
    db.run("UPDATE topics SET first_post_id = ? WHERE id = ?", p.id, id);
    if (x.attached) setAttached(p.id, x.attached, userId);
    setExtras(id, { summary: x.summary ?? (x.attached ? "" : undefined), values: x.values });
    refreshTopic(id); refreshForum(forumId); refreshUser(userId);
    follow(userId, id, true); markRead(userId, id, p.id);
    if (x.poll) {
      db.run("INSERT INTO polls VALUES (?, ?, ?, ?)", id, filterText(x.poll.question), x.poll.multi ? 1 : 0, x.poll.days ? now + x.poll.days * 86400_000 : null);
      for (const o of x.poll.options) db.run("INSERT INTO poll_options (topic_id, text) VALUES (?, ?)", id, filterText(o));
    }
    if (!pending) announce({ id, forum_id: forumId }, p.id, userId, p);
    return { id, postId: p.id };
  });
  emit("topic.created", { topicId: id, postId, userId, pending });
  return id;
}

export function createReply(topic: Row, userId: number, body: string, pending = false, attached?: Attached): number {
  body = filterText(body);
  const postId = db.tx(() => {
    const p = insertPost(topic.id, userId, body, "");
    if (attached) setAttached(p.id, attached, userId);
    if (pending) {
      db.run("UPDATE posts SET pending = 1, deleted_at = ? WHERE id = ?", Date.now(), p.id);
      return p.id;
    }
    refreshTopic(topic.id); refreshForum(topic.forum_id); refreshUser(userId);
    follow(userId, topic.id, true); markRead(userId, topic.id, p.id);
    announce(topic, p.id, userId, p);
    return p.id;
  });
  emit("post.created", { topicId: topic.id, postId, userId, pending });
  return postId;
}

export function editPost(post: Row, topic: Row, editorId: number, body: string, title?: string) {
  body = filterText(body);
  if (title !== undefined) title = filterText(title);
  db.tx(() => {
    if (title !== undefined && title !== topic.title) {
      db.run("UPDATE topics SET title = ? WHERE id = ?", title, topic.id);
      db.run("UPDATE posts_fts SET title = ? WHERE rowid = ?", title, post.id);
      // The support topic of a download follows it, unless somebody gave it a name of its own, or others may no longer know the name
      const s = topic.support_topic_id && !isPrivate(topic.forum_id) && db.get("SELECT * FROM topics WHERE id = ? AND title = ?", topic.support_topic_id, topic.title), first = s && db.get("SELECT * FROM posts WHERE id = ?", s.first_post_id);
      if (first) editPost(first, s, editorId, first.body.replace(`[${nameIn(topic.title)}](/topic/${topic.id})`, () => `[${nameIn(title)}](/topic/${topic.id})`), title);
    }
    if (body === post.body) return;
    const now = Date.now();
    const r = render(body);
    db.run("INSERT INTO revisions (post_id, user_id, body, created_at) VALUES (?, ?, ?, ?)", post.id, post.edited_by ?? post.user_id, post.body, post.edited_at ?? post.created_at);
    db.run("UPDATE posts SET body = ?, html = ?, edited_at = ?, edited_by = ? WHERE id = ?", body, r.html, now, editorId, post.id);
    db.run("UPDATE posts_fts SET body = ? WHERE rowid = ?", searchable(post, topic, body), post.id);
    files.bind("post_id", post.id, r.files, editorId);
    if (!post.deleted_at) { queueLinks(post.id, topic.forum_id, r.links); emit("post.edited", { topicId: topic.id, postId: post.id, byId: editorId }); }
  });
}

/** Pictures, version or stars of a post. A change counts like one of the text: people see it, and the post can be reported again. */
export function editAttached(post: Row, topic: Row, editorId: number, x: Attached) {
  db.tx(() => {
    const before = JSON.stringify(attachedOf(post.id));
    setAttached(post.id, x, editorId);
    if (JSON.stringify(attachedOf(post.id)) === before) return;
    db.run("UPDATE posts SET edited_at = ?, edited_by = ? WHERE id = ?", Date.now(), editorId, post.id);
    const now = db.get("SELECT p.body, t.summary FROM posts p JOIN topics t ON t.id = p.topic_id WHERE p.id = ?", post.id)!;
    if (post.id === topic.first_post_id) setExtras(topic.id, { summary: now.summary }); // the search finds captions
    if (!post.deleted_at && now.body === post.body) emit("post.edited", { topicId: topic.id, postId: post.id, byId: editorId });
  });
}

/** A moderator has approved something, so a hit in a spam database no longer counts. */
const released = (userId: number) => db.run("UPDATE users SET held = 0 WHERE id = ?", userId);

export function setPostDeleted(post: Row, topic: Row, byId: number, deleted: boolean) {
  db.tx(() => {
    db.run("UPDATE posts SET pending = 0, deleted_at = ?, deleted_by = ? WHERE id = ?", deleted ? Date.now() : null, deleted ? byId : null, post.id);
    if (deleted && topic.solution_id === post.id) db.run("UPDATE topics SET solution_id = NULL WHERE id = ?", topic.id);
    if (!deleted) refreshFirst(topic.id);
    refreshTopic(topic.id); refreshForum(topic.forum_id); refreshUser(post.user_id);
    if (post.pending === 1 && !deleted) { released(post.user_id); announce(topic, post.id, post.user_id, render(post.body)); }
  });
}

export function setTopicDeleted(topic: Row, deleted: boolean) {
  db.tx(() => {
    db.run("UPDATE topics SET pending = 0, deleted_at = ? WHERE id = ?", deleted ? Date.now() : null, topic.id);
    refreshForum(topic.forum_id);
    for (const u of db.all("SELECT DISTINCT user_id FROM posts WHERE topic_id = ?", topic.id)) refreshUser(u.user_id);
    if (topic.pending === 1 && !deleted) {
      released(topic.user_id);
      const first = db.get("SELECT * FROM posts WHERE id = ?", topic.first_post_id)!;
      announce(topic, first.id, first.user_id, render(first.body));
    }
  });
}
/** Hides a post or topic until a moderator has looked at the reports. */
export function hide(post: Row, topic: Row) {
  db.tx(() => {
    if (post.id === topic.first_post_id) {
      db.run("UPDATE topics SET pending = 2, deleted_at = ? WHERE id = ?", Date.now(), topic.id);
      for (const u of db.all("SELECT DISTINCT user_id FROM posts WHERE topic_id = ?", topic.id)) refreshUser(u.user_id);
    } else {
      db.run("UPDATE posts SET pending = 2, deleted_at = ? WHERE id = ?", Date.now(), post.id);
      refreshTopic(topic.id); refreshUser(post.user_id);
    }
    refreshForum(topic.forum_id);
  });
}

/* ---------- Splitting and merging ---------- */

const isPrivate = (forumId: number) => !!db.value("SELECT private_topics FROM nodes WHERE id = ?", forumId);
/** Whether others than the author and the team could read a private topic at its new place. `to` is a forum or a topic. */
export const reveals = (from: Row, to: Row) => isPrivate(from.forum_id) && !(isPrivate(to.forum_id) && (to.user_id === undefined || to.user_id === from.user_id));
export const REVEALS = "This topic is private. At the new place, others can read it. Tick the box if you really want that.";

/** Posts are always shown in the order they were written, so the oldest one is the first of its topic. */
function refreshFirst(id: number) {
  const t = db.get("SELECT * FROM topics WHERE id = ?", id)!;
  const p = db.get("SELECT id, user_id, created_at FROM posts WHERE topic_id = ? AND deleted_at IS NULL ORDER BY id LIMIT 1", id);
  if (!p || p.id === t.first_post_id) return;
  if (t.first_post_id) db.run("UPDATE posts_fts SET title = '' WHERE rowid = ?", t.first_post_id);
  db.run("UPDATE posts_fts SET title = ? WHERE rowid = ?", t.title, p.id);
  // A private topic stays with its author, or they would lose sight of it
  db.run("UPDATE topics SET first_post_id = ?, user_id = ?, created_at = ? WHERE id = ?", p.id, isPrivate(t.forum_id) ? t.user_id : p.user_id, p.created_at, id);
}

/** Moves posts to another topic, or to a new one with this title. The first post always stays. */
export function movePosts(from: Row, ids: number[], to: Row | { title: string; forumId: number }): number {
  const chosen = db.all(`SELECT id, user_id, created_at FROM posts WHERE topic_id = ? AND deleted_at IS NULL AND id <> ? AND id IN ${idList(ids)} ORDER BY id`, from.id, from.first_post_id);
  if (!chosen.length) return 0;
  return db.tx(() => {
    let target: number, forumId: number;
    if ("forumId" in to) {
      const p = chosen[0];
      forumId = to.forumId;
      target = db.run("INSERT INTO topics (forum_id, user_id, title, created_at, last_post_at, last_user_id) VALUES (?, ?, ?, ?, ?, ?)", forumId, isPrivate(from.forum_id) && isPrivate(forumId) ? from.user_id : p.user_id, to.title, p.created_at, p.created_at, p.user_id).id;
      // Whoever followed or read the old topic does the same with the new one.
      db.run("INSERT INTO follows (user_id, topic_id) SELECT user_id, ? FROM follows WHERE topic_id = ?", target, from.id);
      copyStops(from.id, target);
      db.run("INSERT INTO topic_reads (user_id, topic_id, last_post_id) SELECT user_id, ?, last_post_id FROM topic_reads WHERE topic_id = ?", target, from.id);
    } else { target = to.id; forumId = to.forum_id; }
    const list = idList(chosen.map((p) => p.id));
    db.run(`UPDATE posts SET topic_id = ? WHERE id IN ${list}`, target);
    db.run(`UPDATE topics SET solution_id = NULL WHERE id = ? AND solution_id IN ${list}`, from.id);
    refreshFirst(target);
    refreshTopic(from.id); refreshTopic(target); refreshForum(from.forum_id); refreshForum(forumId);
    return target;
  });
}

/** Everything from one topic goes into another one. The old address leads to the new place. */
export function mergeTopics(from: Row, to: Row) {
  db.tx(() => {
    db.run("UPDATE posts SET topic_id = ? WHERE topic_id = ?", to.id, from.id);
    db.run("UPDATE posts_fts SET title = '' WHERE rowid = ?", from.first_post_id);
    db.run("INSERT OR IGNORE INTO follows (user_id, topic_id) SELECT user_id, ? FROM follows WHERE topic_id = ?", to.id, from.id);
    copyStops(from.id, to.id);
    // Who had read further in one than in the other should rather see a post twice than miss one.
    db.run("UPDATE topic_reads SET last_post_id = MIN(last_post_id, (SELECT r.last_post_id FROM topic_reads r WHERE r.topic_id = ?1 AND r.user_id = topic_reads.user_id)) WHERE topic_id = ?2 AND user_id IN (SELECT user_id FROM topic_reads WHERE topic_id = ?1)", from.id, to.id);
    for (const t of ["follows", "topic_reads"]) db.run(`DELETE FROM ${t} WHERE topic_id = ?`, from.id);
    if (db.get("SELECT 1 FROM polls WHERE topic_id = ?", from.id) && !db.get("SELECT 1 FROM polls WHERE topic_id = ?", to.id)) {
      db.run("INSERT INTO polls SELECT ?, question, multi, closes_at FROM polls WHERE topic_id = ?", to.id, from.id);
      db.run("UPDATE poll_options SET topic_id = ? WHERE topic_id = ?", to.id, from.id);
      db.run("DELETE FROM polls WHERE topic_id = ?", from.id);
    }
    db.run("INSERT OR IGNORE INTO topic_votes SELECT ?, user_id, created_at FROM topic_votes WHERE topic_id = ?", to.id, from.id);
    setLabels(to.id, [...labelsOf(to.id), ...labelsOf(from.id)].map((l) => l.id));
    for (const t of ["topic_votes", "topic_labels"]) db.run(`DELETE FROM ${t} WHERE topic_id = ?`, from.id);
    countVotes(to.id);
    if (!to.solution_id && from.solution_id) db.run("UPDATE topics SET solution_id = ? WHERE id = ?", from.solution_id, to.id);
    db.run("UPDATE topics SET support_topic_id = ? WHERE support_topic_id = ? AND id <> ?", to.id, from.id, to.id);
    if (from.support_topic_id && from.support_topic_id !== to.id) db.run("UPDATE topics SET support_topic_id = COALESCE(support_topic_id, ?) WHERE id = ?", from.support_topic_id, to.id);
    db.run("UPDATE topics SET merged_into = ? WHERE merged_into = ?", to.id, from.id);
    db.run("UPDATE topics SET merged_into = ?, deleted_at = ?, pending = 0, pinned = 0, first_post_id = NULL, solution_id = NULL, reply_count = 0, view_count = 0 WHERE id = ?", to.id, Date.now(), from.id);
    db.run("UPDATE topics SET view_count = view_count + ? WHERE id = ?", from.view_count, to.id);
    refreshFirst(to.id); refreshTopic(to.id); refreshForum(from.forum_id); refreshForum(to.forum_id);
    if (isPrivate(to.forum_id) && !isPrivate(from.forum_id)) forgetTitles([from.id]);
  });
}

export function moveTopic(topic: Row, forumId: number) {
  db.tx(() => {
    db.run("UPDATE topics SET forum_id = ? WHERE id = ?", forumId, topic.id);
    setExtras(topic.id, { summary: topic.summary }); // fields of the old place are no longer shown, so the search forgets them, too
    refreshForum(topic.forum_id); refreshForum(forumId);
    if (isPrivate(forumId) && !isPrivate(topic.forum_id)) forgetTitles([topic.id]);
  });
}
/** Links to public topics show their title in other posts. When topics become private, only the address stays. */
export function forgetTitles(topicIds: number[]) {
  const known = new Set(topicIds), post = (id: string) => db.value("SELECT topic_id FROM posts WHERE id = ?", Number(id));
  const about = topicIds.length === 1 ? `"topic ${Math.trunc(topicIds[0])}" OR "post"` : '"topic" OR "post"';
  for (const p of db.all("SELECT p.id, p.body FROM posts_fts f JOIN posts p ON p.id = f.rowid WHERE posts_fts MATCH ? AND p.body LIKE ?", `body : (${about})`, `%${config.siteUrl}/%`)) {
    if ([...String(p.body).matchAll(/\/(topic|post)\/(\d{1,15})/g)].some((m) => known.has(m[1] === "topic" ? Number(m[2]) : post(m[2])))) renderAgain(p.id);
  }
}

export function react(post: Row, userId: number, type: string) {
  db.tx(() => {
    const old = db.get("SELECT type FROM reactions WHERE post_id = ? AND user_id = ?", post.id, userId);
    db.run("DELETE FROM reactions WHERE post_id = ? AND user_id = ?", post.id, userId);
    if (old?.type === type) return; // a second click takes it back
    db.run("INSERT INTO reactions VALUES (?, ?, ?, ?)", post.id, userId, type, Date.now());
    const told = db.get("SELECT 1 FROM notifications WHERE user_id = ? AND actor_id = ? AND type = 'reaction' AND post_id = ?", post.user_id, userId, post.id);
    if (!told) notify(post.user_id, userId, "reaction", post.id);
  });
}
export function setSolution(topic: Row, post: Row, byId: number) {
  db.tx(() => {
    const clear = topic.solution_id === post.id;
    db.run("UPDATE topics SET solution_id = ? WHERE id = ?", clear ? null : post.id, topic.id);
    if (!clear) { notify(post.user_id, byId, "solution", post.id); emit("topic.solved", { topicId: topic.id, postId: post.id }); }
  });
}

export function follow(userId: number, topicId: number, on: boolean) {
  db.run(on ? "INSERT OR IGNORE INTO follows (user_id, topic_id) VALUES (?, ?)" : "DELETE FROM follows WHERE user_id = ? AND topic_id = ?", userId, topicId);
}
/** The same for pages that aren't in the order of time: read up to the first post that was not on the page. */
export function markSeen(user: Row, topicId: number, ids: number[]) {
  const read = Math.max(user.read_all_id, db.value("SELECT last_post_id FROM topic_reads WHERE user_id = ? AND topic_id = ?", user.id, topicId) ?? 0);
  const next = db.value(`SELECT MIN(id) FROM posts WHERE topic_id = ? AND id > ? AND deleted_at IS NULL AND id NOT IN ${idList(ids)}`, topicId, read);
  markRead(user.id, topicId, next ? next - 1 : db.value("SELECT last_post_id FROM topics WHERE id = ?", topicId));
  db.run(`UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND post_id IN ${idList(ids)}`, Date.now(), user.id);
}
export function markRead(userId: number, topicId: number, postId: number) {
  db.run(
    `INSERT INTO topic_reads (user_id, topic_id, last_post_id) VALUES (?, ?, ?) ON CONFLICT (user_id, topic_id)
     DO UPDATE SET last_post_id = MAX(last_post_id, excluded.last_post_id)`, userId, topicId, postId);
  db.run(
    `UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND post_id <= ?
     AND post_id IN (SELECT id FROM posts WHERE topic_id = ?)`, Date.now(), userId, postId, topicId);
}
export function logAction(userId: number, action: string, target: string, link = "", forumId: number | null = null) {
  db.run("INSERT INTO mod_log (user_id, forum_id, action, target, link, created_at) VALUES (?, ?, ?, ?, ?, ?)", userId, forumId, action, target, link, Date.now());
}

/* ---------- Reading ---------- */

/** Topic list with author, last reply and the number of posts new to this member. */
export function topicList(a: Access, where: string, order: string, limit: number, offset = 0, values: (string | number)[] = []): Row[] {
  const uid = Number(a.user?.id ?? 0);
  const readAll = a.user ? Number(a.user.read_all_id) : Number.MAX_SAFE_INTEGER;
  return db.all(
    `SELECT t.*, u.username, u.avatar_at, lu.username last_username, lu.avatar_at last_avatar_at, n.title forum_title, n.icon forum_icon, n.voting, n.kind,
       (SELECT json_group_array(json_object('name', name, 'color', color)) FROM (SELECT l.name, l.color FROM topic_labels x JOIN labels l ON l.id = x.label_id WHERE x.topic_id = t.id ORDER BY l.name)) labels,
       (SELECT COUNT(*) FROM posts p WHERE p.topic_id = t.id AND p.deleted_at IS NULL
          AND p.id > MAX(${readAll}, COALESCE(r.last_post_id, 0))) new_count
     FROM topics t JOIN users u ON u.id = t.user_id JOIN users lu ON lu.id = t.last_user_id JOIN nodes n ON n.id = t.forum_id
     LEFT JOIN topic_reads r ON r.topic_id = t.id AND r.user_id = ${uid}
     WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`, ...values, limit, offset);
}
export const visibleTopics = (a: Access) => `t.deleted_at IS NULL AND ${a.topics}`;
/** The same without what a member has muted. */
export const wantedTopics = (a: Access) => visibleTopics(a) + notMuted(a.user?.id ?? 0);
export const UNREAD = "t.last_post_id > (SELECT read_all_id FROM users WHERE id = :u) AND t.last_post_id > COALESCE((SELECT last_post_id FROM topic_reads WHERE user_id = :u AND topic_id = t.id), 0)";
export const unreadWhere = (userId: number) => UNREAD.replaceAll(":u", String(Number(userId)));

/** IDs of forums with unread topics. */
export function unreadForums(a: Access): Set<number> {
  if (!a.user) return new Set();
  const one = `SELECT 1 FROM topics t INDEXED BY topics_unread WHERE t.forum_id = ? AND ${wantedTopics(a)} AND ${unreadWhere(a.user.id)} LIMIT 1`;
  return new Set(a.forums().filter((id) => db.get(one, id)));
}

/** What a search looks for. Everything is optional, but without words or an author it finds nothing. */
export interface Find {
  q?: string; forum?: number; author?: string; label?: number;
  /** Days as 2026-12-24, both included. */
  from?: string; to?: string;
  state?: string; within?: string; sort?: string;
}
export const SEARCH_SORT = ["best", "new", "old", "replies"], SEARCH_STATE = ["solved", "unsolved"], SEARCH_WITHIN = ["titles", "topics"];

/** Words, "exact phrases" and -excluded words, in the language of SQLite. Empty if there is nothing to look for. */
export function matchFor(q: string, titles = false): string {
  const want: string[] = [], not: string[] = [];
  for (const m of [...q.toLowerCase().replace(/[„“”«»]/g, '"').matchAll(/(?<=^|\s)(-?)(?:"([^"]*)"|([^\s"]+))/g)].slice(0, 12)) {
    const words = (m[2] ?? m[3]).match(/[\p{L}\p{N}]+/gu) ?? [];
    if (!words.length) continue;
    // A phrase stays together. In e-mail or v1.2 the parts can stand anywhere, as in any other search
    const parts = m[2] !== undefined ? [`"${words.join(" ")}"`] : m[1] ? [`"${words.join(" ")}"`] : words.map((w) => w.length > 2 ? `"${w}"*` : `"${w}"`); // "a*" would be nearly every post
    (m[1] ? not : want).push(...parts);
  }
  if (!want.length) return "";
  const all = want.slice(0, 12).join(" AND ");
  return (titles ? `{title} : (${all})` : `(${all})`) + (not.length ? ` NOT (${not.join(" OR ")})` : "");
}
const day = (s: string | undefined, plus: number): number | undefined => {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s ?? "");
  return m ? new Date(+m[1], +m[2] - 1, +m[3] + plus).getTime() : undefined;
};
/** A forum and all forums below it. */
function withChildren(a: Access, id: number): number[] {
  const below = (n: number): boolean => { for (let x = a.nodes.get(n), i = 0; x && i < 20; x = a.nodes.get(x.parent_id), i++) if (x.id === id) return true; return false; };
  return a.forums().filter(below);
}

const fold = (w: string) => w.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
/** The part of a text around the first match, with matches between \x01 and \x02. SQLite's own excerpts take far too long in large forums. */
export function excerpt(text: string, match: string): string {
  const parts = [...match.split(" NOT (")[0].matchAll(/"([^"]+)"(\*?)/g)].flatMap((m) => m[1].split(" ").map((w) => [fold(w), m[2] === "*"] as const));
  const words = [...text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)], hit = (w: string) => { const x = fold(w); return parts.some(([p, start]) => start ? x.startsWith(p) : x === p); };
  const first = Math.max(0, words.findIndex((w) => hit(w[0]))), from = Math.max(0, first - 8), shown = words.slice(from, from + 30);
  if (!shown.length) return "";
  let out = from ? "…" : "", at = from ? shown[0].index : 0;
  for (const w of shown) { if (hit(w[0])) { out += `${text.slice(at, w.index)}\x01${w[0]}\x02`; at = w.index + w[0].length; } }
  const last = shown.at(-1)!, end = from + 30 < words.length ? last.index + last[0].length : text.length;
  return out + text.slice(at, Math.min(end, at + 1000)) + (end < text.length ? "…" : "");
}

/** Only so many matches are sorted and counted, the newest first. Without a limit, a very common word would stop the forum for seconds. */
const ENOUGH = 10_000;

export function search(a: Access, f: Find, limit: number, offset: number): { total: number; more: boolean; hits: Row[] } {
  const none = { total: 0, more: false, hits: [] };
  const match = matchFor(f.q ?? "", f.within === "titles"), author = f.author?.trim() ? lookupUser(f.author.trim())?.id ?? 0 : undefined;
  if (author === 0 || (!match && author === undefined)) return none;
  const where = ["p.deleted_at IS NULL", "t.deleted_at IS NULL", a.topics, ...(f.forum ? [`+t.forum_id IN ${idList(withChildren(a, f.forum))}`] : [])], values: (string | number)[] = [];
  const add = (sql: string, ...v: (string | number)[]) => { where.push(sql); values.push(...v); };
  if (match) add("posts_fts MATCH ?", match);
  if (author) add("p.user_id = ?", author);
  const from = day(f.from, 0), to = day(f.to, 1);
  if (from !== undefined) add("p.created_at >= ?", from);
  if (to !== undefined) add("p.created_at < ?", to);
  if (f.label) add("EXISTS (SELECT 1 FROM topic_labels x WHERE x.topic_id = t.id AND x.label_id = ?)", f.label);
  if (f.state === "solved") add("t.solution_id IS NOT NULL"); else if (f.state === "unsolved") add("t.solution_id IS NULL");
  if (f.within) add("p.id = t.first_post_id");
  const tables = `${match ? "posts_fts CROSS JOIN posts p INDEXED BY posts_light ON p.id = posts_fts.rowid" : "posts p"} CROSS JOIN topics t ON t.id = p.topic_id`;
  const sort = f.sort === "old" || f.sort === "replies" || f.sort === "new" ? f.sort : match ? "best" : "new", id = match ? "posts_fts.rowid" : "p.id";
  const key = sort === "best" ? "bm25(posts_fts, 6.0, 1.0)" : sort === "replies" ? "-t.reply_count" : "0";
  const found = db.all(`SELECT id, COUNT(*) OVER () n FROM (SELECT ${id} id, ${key} k FROM ${tables} WHERE ${where.join(" AND ")} ORDER BY ${id} ${sort === "old" ? "" : "DESC"} LIMIT ${ENOUGH + 1})
    ORDER BY k, id ${sort === "old" ? "" : "DESC"} LIMIT ? OFFSET ?`, ...values, limit, offset);
  if (!found.length) return none;
  const ids = found.map((r) => r.id as number);
  const rows = new Map(db.all(
    `SELECT p.id, p.created_at, t.title, t.forum_id, t.reply_count, t.solution_id, (SELECT username FROM users WHERE id = p.user_id) username, f.body
     FROM posts p JOIN topics t ON t.id = p.topic_id JOIN posts_fts f ON f.rowid = p.id WHERE p.id IN ${idList(ids)}`).map((r) => [r.id, { ...r, snippet: excerpt(r.body, match) }]));
  return { total: Math.min(found[0].n, ENOUGH), more: found[0].n > ENOUGH, hits: ids.map((id) => rows.get(id)!).filter(Boolean) };
}

/** Topics about the same thing, judged by the words of a title. */
export function similar(a: Access, title: string): Row[] {
  const terms = [...new Set(title.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].filter((w) => !COMMON.has(w)).slice(0, 10);
  if (!terms.length) return [];
  return db.all(
    `SELECT t.id, t.title, t.solution_id, t.reply_count FROM posts_fts JOIN topics t ON t.first_post_id = posts_fts.rowid
     WHERE posts_fts MATCH ? AND ${visibleTopics(a)} ORDER BY bm25(posts_fts, 10.0, 1.0) LIMIT 5`, `title : (${terms.map((t) => `"${t}"*`).join(" OR ")})`);
}
const COMMON = new Set("the and for with from this that what which when where how why who are was were has have had does did can could should would not but you your about into after any anyone help need please question problem".split(" "));

/* ---------- Private messages ---------- */

export function startConversation(fromId: number, toIds: number[], title: string, body: string): number {
  title = filterText(title);
  return db.tx(() => {
    const { id } = db.run("INSERT INTO conversations (title) VALUES (?)", title);
    for (const u of new Set([fromId, ...toIds])) db.run("INSERT INTO conversation_members (conversation_id, user_id) VALUES (?, ?)", id, u);
    addMessage(id, fromId, body);
    return id;
  });
}
export function addMessage(conversationId: number, userId: number, body: string): number {
  return db.tx(() => {
    const r = render(filterText(body));
    const { id } = db.run("INSERT INTO messages (conversation_id, user_id, html, created_at) VALUES (?, ?, ?, ?)", conversationId, userId, r.html, Date.now());
    for (const m of db.all("SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id <> ?", conversationId, userId)) tellUser(m.user_id, place(m.user_id, "message")?.push);
    files.bind("message_id", id, r.files, userId);
    db.run("UPDATE conversations SET last_message_id = ? WHERE id = ?", id, conversationId);
    db.run("UPDATE conversation_members SET last_read_id = ? WHERE conversation_id = ? AND user_id = ?", id, conversationId, userId);
    return id;
  });
}
/** A message to many members fills up nobody's list: the sender sees a copy as soon as somebody answers. Needs c and m. */
export const LISTED = "(c.mailing_id IS NULL OR EXISTS (SELECT 1 FROM messages z WHERE z.conversation_id = c.id AND z.user_id <> m.user_id))";
export const unreadConversations = (userId: number): number =>
  db.value("SELECT COUNT(*) FROM conversation_members m JOIN conversations c ON c.id = m.conversation_id WHERE m.user_id = ? AND c.last_message_id > m.last_read_id", userId);

/* ---------- Polls ---------- */

export function checkPoll(p: PollInput): string {
  if (!p.question) return "Give the poll a question.";
  if (p.options.length < 2 || p.options.length > 12) return "A poll needs 2 to 12 different answers.";
  return "";
}
export interface Poll { question: string; multi: boolean; closesAt: number | null; closed: boolean; voters: number; mine: Set<number>; options: Row[] }
export function poll(topicId: number, userId = 0): Poll | undefined {
  const p = db.get("SELECT * FROM polls WHERE topic_id = ?", topicId);
  if (!p) return undefined;
  const votes = db.all("SELECT v.* FROM poll_votes v JOIN poll_options o ON o.id = v.option_id WHERE o.topic_id = ?", topicId);
  return {
    question: p.question, multi: !!p.multi, closesAt: p.closes_at, closed: !!p.closes_at && p.closes_at < Date.now(),
    voters: new Set(votes.map((v) => v.user_id)).size,
    mine: new Set(votes.filter((v) => v.user_id === userId).map((v) => v.option_id)),
    options: db.all("SELECT * FROM poll_options WHERE topic_id = ? ORDER BY id", topicId).map((o) => ({ ...o, votes: votes.filter((v) => v.option_id === o.id).length })),
  };
}
/** Returns an error message or an empty string. A vote cannot be changed. */
export function vote(topicId: number, userId: number, optionIds: number[]): string {
  return db.tx(() => {
    const p = poll(topicId, userId);
    if (!p) return "This poll doesn't exist.";
    if (p.closed) return "This poll has ended.";
    if (p.mine.size) return "You have already voted.";
    const valid = [...new Set(optionIds)].filter((id) => p.options.some((o) => o.id === id));
    if (!valid.length || (!p.multi && valid.length > 1)) return p.multi ? "Choose at least one answer." : "Choose one answer.";
    for (const id of valid) db.run("INSERT INTO poll_votes VALUES (?, ?)", id, userId);
    return "";
  });
}

/* ---------- Labels, votes, highlights ---------- */

export const labels = () => db.all("SELECT * FROM labels ORDER BY name");
export const labelsOf = (topicId: number) => db.all("SELECT l.* FROM topic_labels x JOIN labels l ON l.id = x.label_id WHERE x.topic_id = ? ORDER BY l.name", topicId);
export function setLabels(topicId: number, ids: number[]) {
  const known = new Set(labels().map((l) => l.id));
  db.run("DELETE FROM topic_labels WHERE topic_id = ?", topicId);
  for (const id of [...new Set(ids)].filter((i) => known.has(i)).slice(0, MAX_LABELS)) db.run("INSERT INTO topic_labels VALUES (?, ?)", topicId, id);
}

const countVotes = (id: number) => db.run("UPDATE topics SET vote_count = (SELECT COUNT(*) FROM topic_votes WHERE topic_id = topics.id) WHERE id = ?", id);
export const hasVoted = (userId: number, topicId: number) => !!db.get("SELECT 1 FROM topic_votes WHERE user_id = ? AND topic_id = ?", userId, topicId);
export function voteTopic(userId: number, topicId: number, on: boolean) {
  db.tx(() => {
    if (on) db.run("INSERT OR IGNORE INTO topic_votes VALUES (?, ?, ?)", topicId, userId, Date.now());
    else db.run("DELETE FROM topic_votes WHERE topic_id = ? AND user_id = ?", topicId, userId);
    countVotes(topicId);
  });
}

const countPostVotes = (where: string, id: number) => db.run(`UPDATE posts SET vote_count = (SELECT COUNT(*) FROM post_votes v WHERE v.post_id = posts.id) WHERE ${where}`, id);
export function votePost(userId: number, postId: number, on: boolean) {
  db.tx(() => {
    if (on) db.run("INSERT OR IGNORE INTO post_votes VALUES (?, ?, ?)", postId, userId, Date.now());
    else db.run("DELETE FROM post_votes WHERE post_id = ? AND user_id = ?", postId, userId);
    countPostVotes("id = ?", postId);
  });
}
/** For deleted accounts. */
export function forgetVotes(userId: number) {
  const posts = db.all("SELECT post_id id FROM post_votes WHERE user_id = ?", userId);
  db.run("DELETE FROM post_votes WHERE user_id = ?", userId);
  for (const p of posts) countPostVotes("id = ?", p.id);
}
/** The question, the marked solution, then the answers with the most votes. Needs the post `p` and the row of the topic. */
export const bestOrder = (t: Row) => `(p.id = ${Number(t.first_post_id) || 0}) DESC, (p.id = ${Number(t.solution_id) || 0}) DESC, p.vote_count DESC, p.id`;

/** What moved people lately. The formula is public: people who wrote, plus people who reacted. */
export function highlights(a: Access, days: number, limit: number): Row[] {
  const since = Math.trunc(Date.now() - days * 86400_000);
  const top = db.all(
    `SELECT topic_id id, COUNT(DISTINCT who) n FROM (
       SELECT p.topic_id, p.user_id who FROM posts p WHERE p.created_at > ${since} AND p.deleted_at IS NULL
       UNION ALL SELECT p.topic_id, -r.user_id FROM reactions r JOIN posts p ON p.id = r.post_id WHERE r.created_at > ${since} AND p.deleted_at IS NULL)
     WHERE topic_id IN (SELECT t.id FROM topics t WHERE ${wantedTopics(a)} AND t.last_post_at > ${since}) GROUP BY topic_id HAVING n > 1 ORDER BY n DESC, topic_id DESC LIMIT ?`, limit);
  const list = new Map(topicList(a, `t.id IN ${idList(top.map((t) => t.id))}`, "t.id", limit).map((t) => [t.id, t]));
  return top.map((t) => list.get(t.id)!);
}
/** First topics of new members that nobody has answered. */
export const lonely = (a: Access): Row[] => topicList(a, `${visibleTopics(a)} AND +t.forum_id IN ${idList(a.forums("moderate"))} AND ${FORUMS_ONLY} AND t.reply_count = 0 AND t.locked = 0
  AND t.created_at BETWEEN ${Date.now() - 14 * 86400_000} AND ${Date.now() - 12 * 3600_000}
  AND NOT EXISTS (SELECT 1 FROM posts p WHERE p.user_id = t.user_id AND p.id < t.first_post_id)
  AND NOT EXISTS (SELECT 1 FROM groups g WHERE g.id = u.group_id AND g.is_staff = 1)`, "t.id", 20);
