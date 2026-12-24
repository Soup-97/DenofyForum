/**
 * Trust levels. Calculated when needed from what a member has done, so they are never out of date.
 * New: the first steps. Member: has taken part. Regular: known and in good standing, helps to look after the forum.
 */
import { tr } from "./i18n.ts";
import { db, type Row } from "./db.ts";
import { DAY } from "./util.ts";

export const NEW = 0, KNOWN = 1, REGULAR = 2;
export const LEVELS = ["New", "Member", "Regular"];
const NEEDED = { posts: 15, days: 14, thankers: 3 };

export function trustOf(u: Row): number {
  if (db.get("SELECT 1 FROM groups WHERE id = ? AND is_staff = 1", u.group_id)) return REGULAR;
  if (u.trust_fixed !== null && u.trust_fixed !== undefined) return u.trust_fixed;
  const age = Date.now() - u.created_at;
  if (u.post_count < 3 || age < DAY || u.held) return NEW;
  if (u.post_count < NEEDED.posts || age < NEEDED.days * DAY || thankers(u.id) < NEEDED.thankers || inTrouble(u.id)) return KNOWN;
  return REGULAR;
}
/** Different people who reacted, so that two friends can't lift each other. */
const thankers = (id: number): number =>
  db.value("SELECT COUNT(DISTINCT r.user_id) FROM reactions r JOIN posts p ON p.id = r.post_id WHERE p.user_id = ? AND p.deleted_at IS NULL", id);
const inTrouble = (id: number) => !!db.get(
  "SELECT 1 FROM decisions WHERE user_id = ? AND kind IN ('warning', 'ban') AND withdrawn_at IS NULL AND (ends_at IS NULL OR ends_at > ?)", id, Date.now());

/** What is still missing for the next level, in words. */
export function nextLevel(u: Row): string {
  const level = trustOf(u);
  if (level === NEW) return tr("Members who have written 3 posts and joined at least a day ago reach the level “Member”.");
  if (level === KNOWN) return tr`“Regular” needs ${NEEDED.posts} posts, ${NEEDED.days} days, reactions from ${NEEDED.thankers} different people and no active warning.`;
  return "";
}
