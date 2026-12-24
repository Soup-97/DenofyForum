/** Messages and reports from anyone, with or without an account. Each has a secret address where the answer appears. */
import { type Access, idList } from "./access.ts";
import { db, type Row } from "./db.ts";
import { logAction } from "./forum.ts";
import { sendCaseAnswer, sendCaseReceipt, sendCaseWaiting } from "./mails.ts";
import { DAY, newToken } from "./util.ts";

export const CATEGORIES: Record<string, string> = {
  hate: "Hate, threats or incitement to violence", child: "Sexual abuse of children", privacy: "Private information or pictures of someone",
  copyright: "Copyright or trademarks", fraud: "Fraud or illegal offers", defamation: "Defamation", terror: "Terrorism", other: "Something else",
};
export const OUTCOMES: Record<string, string> = { removed: "The content was removed.", kept: "The content was not removed.", answered: "Answered" };
/** Answered cases are deleted after this time. */
export const KEEP = 365 * DAY;

export interface NewCase { kind: "contact" | "illegal"; userId: number | null; name: string; email: string; category?: string; target?: string; text: string }

/** Finds the post an address on this forum points to. */
export function postAt(address: string): number | null {
  const direct = /#p(\d{1,15})|\/post\/(\d{1,15})/.exec(address);
  const topic = /\/topic\/(\d{1,15})/.exec(address);
  const id = direct ? Number(direct[1] ?? direct[2]) : topic ? db.value("SELECT first_post_id FROM topics WHERE id = ?", Number(topic[1])) : 0;
  return db.value("SELECT id FROM posts WHERE id = ?", id ?? 0) ?? null;
}

export function open(n: NewCase): Row {
  const token = newToken();
  const { id } = db.run("INSERT INTO cases (token, kind, user_id, name, email, category, target, post_id, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    token, n.kind, n.userId, n.name, n.email, n.category ?? "", n.target ?? "", n.target ? postAt(n.target) : null, n.text, Date.now());
  const row = db.get("SELECT * FROM cases WHERE id = ?", id)!;
  if (n.kind === "illegal") sendCaseReceipt(row);
  sendCaseWaiting(row);
  return row;
}

/** Contact messages are for administrators, reports of illegal content for the team. Nobody but an administrator handles a report about themselves. */
const where = (a: Access) => `x.answered_at IS NULL AND (${a.isAdmin ? "1" : a.isStaff
  ? `x.kind = 'illegal' AND (x.post_id IS NULL OR EXISTS (SELECT 1 FROM posts p JOIN topics t ON t.id = p.topic_id WHERE p.id = x.post_id AND p.user_id <> ${Number(a.user!.id)} AND t.forum_id IN ${idList(a.forums("moderate"))}))` : "0"})`;
export const waiting = (a: Access) => db.all(
  `SELECT x.*, p.body, p.user_id author_id, u.username author, (p.deleted_at IS NOT NULL OR t.deleted_at IS NOT NULL) gone FROM cases x LEFT JOIN posts p ON p.id = x.post_id LEFT JOIN topics t ON t.id = p.topic_id LEFT JOIN users u ON u.id = p.user_id
   WHERE ${where(a)} ORDER BY x.kind DESC, x.id LIMIT 50`);
export const waitingCount = (a: Access): number => db.value(`SELECT COUNT(*) FROM cases x WHERE ${where(a)}`);
export const waitingCase = (a: Access, id: number) => db.get(`SELECT x.* FROM cases x WHERE x.id = ? AND ${where(a)}`, id);
export const byToken = (token: string) => db.get("SELECT * FROM cases WHERE token = ?", token);

/** Returns an error message or an empty string. */
export function answer(x: Row, byId: number, outcome: string, text: string): string {
  if (!text) return "Write an answer.";
  if (x.kind === "contact") outcome = "answered";
  else if (outcome !== "removed" && outcome !== "kept") return "Choose what you decided.";
  if (outcome === "removed" && x.post_id && db.get("SELECT 1 FROM posts p JOIN topics t ON t.id = p.topic_id WHERE p.id = ? AND p.deleted_at IS NULL AND t.deleted_at IS NULL", x.post_id)) {
    return "The content is still online. Remove it first, then answer.";
  }
  db.tx(() => {
    db.run("UPDATE cases SET outcome = ?, answer = ?, answered_at = ?, answered_by = ? WHERE id = ?", outcome, text, Date.now(), byId, x.id);
    logAction(byId, x.kind === "contact" ? "Contact message answered" : `Report of illegal content: ${outcome}`, x.kind === "contact" ? "Contact form" : x.target, x.post_id ? `/post/${x.post_id}` : "");
    sendCaseAnswer(x, outcome, text);
  });
  return "";
}
export const cleanUp = (now = Date.now()) => db.run("DELETE FROM cases WHERE answered_at < ?", now - KEEP);
