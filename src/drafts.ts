/** Drafts that follow a member to every device, and topics that appear at a set time. */
import { Access } from "./access.ts";
import { isBanned } from "./auth.ts";
import { config } from "./config.ts";
import { db, type Row } from "./db.ts";
import { needsFiles } from "./areas.ts";
import { attachedProblem, filesRefused } from "./posting.ts";
import { createTopic, type TopicExtras } from "./forum.ts";
import { DAY } from "./util.ts";

/* ---------- Drafts ---------- */

const KEY = /^(new-topic|new-message|(topic|message)-\d{1,15})$/;
const KEEP = 90 * DAY, MAX = 50;
export const draft = (userId: number, key: string) => db.get("SELECT title, body, updated_at FROM drafts WHERE user_id = ? AND key = ?", userId, key);
export const drafts = (userId: number) => db.all("SELECT * FROM drafts WHERE user_id = ? ORDER BY updated_at DESC", userId);
export const dropDraft = (userId: number, key: string) => db.run("DELETE FROM drafts WHERE user_id = ? AND key = ?", userId, key);

/** An empty text deletes the draft. Returns the time it was saved, or 0. */
export function saveDraft(userId: number, key: string, title: string, body: string): number {
  if (!KEY.test(key) || body.length > config.maxPostLength * 2) return 0;
  if (!body && !title) { dropDraft(userId, key); return 0; }
  const now = Date.now();
  db.run("INSERT OR REPLACE INTO drafts VALUES (?, ?, ?, ?, ?)", userId, key, title, body, now);
  db.run("DELETE FROM drafts WHERE user_id = ?1 AND key NOT IN (SELECT key FROM drafts WHERE user_id = ?1 ORDER BY updated_at DESC LIMIT ?2)", userId, MAX);
  return now;
}
export const cleanUp = (now = Date.now()) => db.run("DELETE FROM drafts WHERE updated_at < ?", now - KEEP);

/* ---------- Scheduled topics ---------- */

export type Extras = Pick<TopicExtras, "labelIds" | "poll" | "summary" | "values" | "attached">;
export function schedule(userId: number, forumId: number, title: string, body: string, x: Extras, at: number) {
  db.run("INSERT INTO scheduled (user_id, forum_id, title, body, extras, publish_at) VALUES (?, ?, ?, ?, ?, ?)", userId, forumId, title, body, JSON.stringify(x), at);
}
export const scheduled = (userId: number) => db.all("SELECT s.*, n.title forum FROM scheduled s JOIN nodes n ON n.id = s.forum_id WHERE s.user_id = ? ORDER BY s.publish_at", userId);
export const oneScheduled = (userId: number, id: number) => db.get("SELECT * FROM scheduled WHERE id = ? AND user_id = ?", id, userId);

/** Older entries know only one label. */
export function extrasOf(s: Row): Extras {
  const x = JSON.parse(s.extras);
  return { labelIds: x.labelIds ?? (x.labelId ? [x.labelId] : []), poll: x.poll, summary: x.summary, values: x.values, attached: x.attached };
}

/** Publishes one topic now. Rights count at this moment, not when it was written. */
export function publish(s: Row): number {
  const user = db.get("SELECT * FROM users WHERE id = ? AND deleted_at IS NULL", s.user_id);
  const a = user && !isBanned(user) ? new Access(user) : undefined;
  if (!a?.can("topic", s.forum_id) || !a.can("moderate", s.forum_id)) {
    db.run("UPDATE scheduled SET error = 'You no longer have the rights to publish this.' WHERE id = ?", s.id);
    return 0;
  }
  const x = extrasOf(s), kind: string = a.nodes.get(s.forum_id)?.kind ?? "";
  if ((x.poll && !a.fine("poll", s.forum_id)) || filesRefused(a, s.body, s.forum_id) || (needsFiles(kind) && !!attachedProblem(a, s.forum_id, kind, x.attached ?? {}))) {
    db.run("UPDATE scheduled SET error = 'Polls or files are no longer allowed for you there. Open the topic and take them out.' WHERE id = ?", s.id);
    return 0;
  }
  return db.tx(() => {
    db.run("DELETE FROM scheduled WHERE id = ?", s.id);
    return createTopic(s.forum_id, s.user_id, s.title, s.body, x);
  });
}
export function publishDue(now = Date.now()) {
  for (const s of db.all("SELECT * FROM scheduled WHERE publish_at <= ? AND error = '' ORDER BY publish_at LIMIT 20", now)) publish(s);
}
