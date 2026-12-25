/**
 * What hangs on a post besides its text: the pictures of an album, the files of a version, the stars of a review.
 * Because all of it belongs to a post, approval, reports, removal, notifications and moving work as everywhere.
 */
import { tr } from "./i18n.ts";
import { db, type Row } from "./db.ts";
import * as files from "./files.ts";
import { filterText } from "./hooks.ts";
import { DAY, Limiter } from "./util.ts";

export interface Item { key: string; note: string }
export interface Version { name: string; link: string }
export interface Attached { items?: Item[]; version?: Version; stars?: number }
export const MAX_PICTURES = 100, MAX_FILES = 10, MAX_NOTE = 200, MAX_NAME = 40;

/* ---------- Pictures and files ---------- */

export const itemsOf = (postId: number): Row[] => db.all(
  "SELECT f.*, a.note, a.downloads, (SELECT s.key || '.' || s.ext FROM files s WHERE s.big_id = f.id LIMIT 1) small FROM attachments a JOIN files f ON f.id = a.file_id WHERE a.post_id = ? ORDER BY a.position, f.id", postId);
export const keysOf = (postId: number): string[] => db.all("SELECT f.key FROM attachments a JOIN files f ON f.id = a.file_id WHERE a.post_id = ?", postId).map((f) => f.key);
/** The address of a picture for lists: a small copy if the browser made one. */
export const smallHref = (f: Row): string => f.small ? `/file/${f.small}` : files.href(f);

/** Stores the whole list in its order. Files of others only stay if they were there before. */
export function setItems(postId: number, items: Item[], writerId: number) {
  const before = new Map(db.all("SELECT * FROM attachments WHERE post_id = ?", postId).map((a) => [a.file_id as number, a])), kept = new Set<number>();
  for (const [i, x] of items.entries()) {
    const f = files.byKey(x.key);
    if (!f || f.big_id || kept.has(f.id) || !(before.has(f.id) || f.user_id === writerId)) continue;
    kept.add(f.id);
    db.run("INSERT INTO attachments (post_id, file_id, position, note) VALUES (?, ?, ?, ?) ON CONFLICT (post_id, file_id) DO UPDATE SET position = excluded.position, note = excluded.note", postId, f.id, i, filterText(x.note).slice(0, MAX_NOTE));
    if (!db.get("SELECT 1 FROM file_uses WHERE file_id = ? AND post_id = ?", f.id, postId)) db.run("INSERT INTO file_uses (file_id, post_id) VALUES (?, ?)", f.id, postId);
    db.run("UPDATE files SET used_at = ? WHERE id = ?", Date.now(), f.id);
  }
  const text: string = db.value("SELECT body FROM posts WHERE id = ?", postId) ?? "";
  for (const [id, a] of before) if (!kept.has(id)) {
    db.run("UPDATE versions SET clicks = clicks + ? WHERE post_id = ?", a.downloads, postId); // the version was downloaded all the same
    db.run("DELETE FROM attachments WHERE post_id = ? AND file_id = ?", postId, id);
    const f = db.get("SELECT key FROM files WHERE id = ?", id);
    if (f && !text.includes(f.key)) db.run("DELETE FROM file_uses WHERE post_id = ? AND file_id = ?", postId, id);
    db.run("UPDATE files SET used_at = ? WHERE id = ?", Date.now(), id);
  }
}

/** Everything somebody typed, for rules against spam. */
export const attachedText = (x: Attached): string => [...(x.items ?? []).map((i) => i.note), x.version?.name, x.version?.link].filter(Boolean).join("\n");
export const attachedOf = (postId: number): Attached => ({ items: itemsOf(postId).map((f) => ({ key: f.key, note: f.note })), version: versionOf(postId), stars: starsOf(postId) });
export function setAttached(postId: number, x: Attached, writerId: number) {
  if (x.items) setItems(postId, x.items, writerId);
  if (x.version) db.run("INSERT INTO versions (post_id, name, link) VALUES (?, ?, ?) ON CONFLICT (post_id) DO UPDATE SET name = excluded.name, link = excluded.link", postId, filterText(x.version.name).slice(0, MAX_NAME), x.version.link);
  if (x.stars) db.run("INSERT INTO ratings (post_id, stars) VALUES (?, ?) ON CONFLICT (post_id) DO UPDATE SET stars = excluded.stars", postId, x.stars);
  else if (x.stars === 0) db.run("DELETE FROM ratings WHERE post_id = ?", postId);
}

/** The first picture of an album. Pictures in a version are files to download, and not everybody may do that. */
export const coverOf = (postId: number): Row | undefined => db.get(
  "SELECT f.*, (SELECT s.key || '.' || s.ext FROM files s WHERE s.big_id = f.id LIMIT 1) small FROM attachments a JOIN files f ON f.id = a.file_id WHERE a.post_id = ? AND f.mime LIKE 'image/%' AND NOT EXISTS (SELECT 1 FROM versions v WHERE v.post_id = a.post_id) ORDER BY a.position, f.id LIMIT 1", postId);
export const picturesIn = (postId: number): number => db.value("SELECT COUNT(*) FROM attachments a JOIN files f ON f.id = a.file_id WHERE a.post_id = ? AND f.mime LIKE 'image/%'", postId);

/* ---------- Versions ---------- */

export const versionOf = (postId: number): Version | undefined => db.get("SELECT name, link FROM versions WHERE post_id = ?", postId) as Version | undefined;
/** Newest first. A version disappears together with the post that announced it. */
export const versionsOf = (topicId: number): Row[] => db.all(
  "SELECT v.*, p.created_at, p.user_id, v.clicks + (SELECT COALESCE(SUM(a.downloads), 0) FROM attachments a WHERE a.post_id = v.post_id) downloads FROM posts p JOIN versions v ON v.post_id = p.id WHERE p.topic_id = ? AND p.deleted_at IS NULL ORDER BY p.id DESC", topicId);
export const hasLink = (s: string) => /^https?:\/\/[^\s"<>]+$/i.test(s) && URL.canParse(s) && s.length <= 500;

const counted = new Limiter(1, DAY);
/** Once a day per visitor. Who downloaded what is not stored. */
function first(what: string, visitor: string): boolean {
  const key = `${what} ${visitor}`;
  if (counted.blocked(key)) return false;
  counted.hit(key);
  return true;
}
export function countFile(f: Row, visitor: string) {
  if (db.get("SELECT 1 FROM attachments a JOIN versions v ON v.post_id = a.post_id WHERE a.file_id = ?", f.id) && first(`f${f.id}`, visitor)) db.run("UPDATE attachments SET downloads = downloads + 1 WHERE file_id = ?", f.id);
}
export function countLink(postId: number, visitor: string) { if (first(`l${postId}`, visitor)) db.run("UPDATE versions SET clicks = clicks + 1 WHERE post_id = ?", postId); }

/* ---------- Ratings ---------- */

export const starsOf = (postId: number): number | undefined => db.value("SELECT stars FROM ratings WHERE post_id = ?", postId);
/** The review somebody wrote for this download, if it is still there. */
export const reviewBy = (topicId: number, userId: number): Row | undefined => db.get("SELECT p.id, r.stars FROM posts p JOIN ratings r ON r.post_id = p.id WHERE p.topic_id = ? AND p.user_id = ? AND (p.deleted_at IS NULL OR p.pending > 0) ORDER BY p.id DESC LIMIT 1", topicId, userId);
/** After merging topics somebody can have two, or one for their own work: per person only the latest counts, and none by the author. Needs the topic `t`. */
const VALID = "(SELECT MAX(p.id), r.stars FROM posts p JOIN ratings r ON r.post_id = p.id WHERE p.topic_id = t.id AND p.user_id <> t.user_id AND p.deleted_at IS NULL GROUP BY p.user_id)";
export function ratingOf(topicId: number): { count: number; average: number; spread: number[] } {
  const all: number[] = JSON.parse(db.value(`SELECT (SELECT json_group_array(stars) FROM ${VALID}) FROM topics t WHERE t.id = ?`, topicId) ?? "[]"), spread = [1, 2, 3, 4, 5].map((n) => all.filter((s) => s === n).length);
  return { count: all.length, average: all.length ? all.reduce((a, b) => a + b, 0) / all.length : 0, spread };
}

/* ---------- Order of lists ---------- */

/** One perfect rating doesn't beat fifty good ones: everybody starts with three average votes. */
const ORDERS: Record<string, string> = {
  updated: "(SELECT MAX(v.post_id) FROM versions v JOIN posts p ON p.id = v.post_id WHERE p.topic_id = t.id AND p.deleted_at IS NULL) DESC",
  rating: `(SELECT (COALESCE(SUM(stars), 0) + 10.5) / (COUNT(*) + 3) FROM ${VALID}) DESC`,
  downloads: "(SELECT COALESCE(SUM(v.clicks), 0) + COALESCE(SUM((SELECT SUM(a.downloads) FROM attachments a WHERE a.post_id = v.post_id)), 0) FROM versions v JOIN posts p ON p.id = v.post_id WHERE p.topic_id = t.id AND p.deleted_at IS NULL) DESC",
  title: "t.title COLLATE NOCASE",
};
export const sortsOf = (kind: string): [string, string][] => kind === "downloads" ? [["", tr("Latest update")], ["rating", tr("Best rated")], ["downloads", tr("Most downloads")], ["title", tr("By name")]] : [];
export const orderOf = (kind: string, sort: string): string => kind !== "downloads" ? "" : sort && sort !== "updated" && Object.hasOwn(ORDERS, sort) ? `${ORDERS[sort]}, t.id DESC` : `t.pinned DESC, ${ORDERS.updated}, t.id DESC`;
