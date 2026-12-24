/** How the team works together: who looks after what, discussions nobody else sees, notes about members. */
import type { Access } from "./access.ts";
import { waitingCase } from "./cases.ts";
import { db, type Row } from "./db.ts";
import { mayHandlePost, mayHandleReport, objectionFor } from "./moderation.ts";
import { DAY } from "./util.ts";

/** Nobody blocks a case for longer by accident. */
const HOLD = 3 * DAY, KEEP = 365 * DAY;
const CHECK: Record<string, (a: Access, id: number) => boolean> = {
  report: mayHandleReport, post: mayHandlePost, objection: (a, id) => !!objectionFor(a, id), case: (a, id) => !!waitingCase(a, id),
};
/** Whether this case is still open and this member may handle it. */
export function mayHandle(a: Access, item: string): boolean {
  const [kind, id] = item.split(":");
  return Object.hasOwn(CHECK, kind) && /^\d{1,15}$/.test(id ?? "") && CHECK[kind](a, Number(id));
}

export const holder = (item: string) => db.get("SELECT t.user_id, t.taken_at, u.username FROM team_tasks t JOIN users u ON u.id = t.user_id WHERE t.item = ? AND t.taken_at > ?", item, Date.now() - HOLD);
export function take(item: string, userId: number): boolean {
  const now = holder(item);
  if (now && now.user_id !== userId) return false;
  db.run("INSERT OR REPLACE INTO team_tasks VALUES (?, ?, ?)", item, userId, Date.now());
  return true;
}
export const release = (item: string) => db.run("DELETE FROM team_tasks WHERE item = ?", item);

export const comments = (item: string) => db.all("SELECT c.*, u.username FROM team_comments c JOIN users u ON u.id = c.user_id WHERE c.item = ? ORDER BY c.id LIMIT 200", item);
export const comment = (item: string, userId: number, text: string) => db.run("INSERT INTO team_comments (item, user_id, text, created_at) VALUES (?, ?, ?, ?)", item, userId, text, Date.now());

export const notes = (userId: number) => db.all("SELECT n.*, u.username FROM member_notes n JOIN users u ON u.id = n.by_id WHERE n.user_id = ? ORDER BY n.id DESC LIMIT 100", userId);
export const addNote = (userId: number, byId: number, text: string) => db.run("INSERT INTO member_notes (user_id, by_id, text, created_at) VALUES (?, ?, ?, ?)", userId, byId, text, Date.now());

/** Who did how much in the last 30 days, so that the work can be shared fairly. */
export const workload = (): Row[] => db.all(
  `SELECT u.id, u.username, (SELECT COUNT(*) FROM mod_log l WHERE l.user_id = u.id AND l.created_at > ?) done,
     (SELECT COUNT(*) FROM team_tasks t WHERE t.user_id = u.id AND t.taken_at > ?) taken
   FROM users u JOIN groups g ON g.id = u.group_id WHERE g.is_staff = 1 AND u.deleted_at IS NULL ORDER BY done DESC, u.id LIMIT 30`, Date.now() - 30 * DAY, Date.now() - HOLD);

export function cleanUp(now = Date.now()) {
  db.run("DELETE FROM team_tasks WHERE taken_at < ?", now - HOLD);
  db.run("DELETE FROM team_comments WHERE created_at < ?", now - KEEP);
}
