/** Members who can't reply in one topic any more. Everything else in the forum stays open to them. */
import { tr } from "./i18n.ts";
import type { Access } from "./access.ts";
import { db, type Row } from "./db.ts";
import { fullDate } from "./util.ts";

const ACTIVE = "(s.ends_at IS NULL OR s.ends_at > ?)";
export const stopOf = (userId: number, topicId: number): Row | undefined => db.get(`SELECT s.* FROM topic_stops s WHERE s.topic_id = ? AND s.user_id = ? AND ${ACTIVE}`, topicId, userId, Date.now());
/** What keeps this visitor from replying. Moderators of the forum can't be stopped. */
export const stopped = (a: Access, t: Row): Row | undefined => a.user && !a.can("moderate", t.forum_id) ? stopOf(a.user.id, t.id) : undefined;
export const stopsIn = (topicId: number) => db.all(`SELECT s.*, u.username, b.username by_name FROM topic_stops s JOIN users u ON u.id = s.user_id JOIN users b ON b.id = s.by_id WHERE s.topic_id = ? AND ${ACTIVE} ORDER BY s.created_at DESC`, topicId, Date.now());
export const stopText = (s: Row): string => s.ends_at ? tr`You can't reply in this topic until ${fullDate(s.ends_at)}.` : tr("You can't reply in this topic any more.");
/** When posts go on in another topic, so do the stops. */
export const copyStops = (from: number, to: number) => db.run("INSERT OR IGNORE INTO topic_stops SELECT ?, user_id, by_id, decision_id, reason, ends_at, created_at FROM topic_stops WHERE topic_id = ?", to, from);
export const cleanUp = () => db.run("DELETE FROM topic_stops WHERE ends_at < ?", Date.now());
