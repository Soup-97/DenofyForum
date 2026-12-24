/** Short messages at the top of every page. */
import { db, type Row } from "./db.ts";
import { render } from "./forum.ts";

export const all = () => db.all("SELECT * FROM announcements ORDER BY id DESC");
export const add = (text: string, membersOnly: boolean, days: number) => db.run(
  "INSERT INTO announcements (text, html, members_only, created_at, ends_at) VALUES (?, ?, ?, ?, ?)", text, render(text).html, membersOnly ? 1 : 0, Date.now(), days ? Date.now() + days * 86400_000 : null);

/** `hidden`: ids a visitor without an account has closed, from a cookie. */
export function current(userId: number, hidden: string): Row[] {
  const list = db.all("SELECT * FROM announcements a WHERE (ends_at IS NULL OR ends_at > ?1) AND (members_only = 0 OR ?2 > 0) AND NOT EXISTS (SELECT 1 FROM announcements_seen s WHERE s.announcement_id = a.id AND s.user_id = ?2) ORDER BY id DESC LIMIT 3", Date.now(), userId);
  const closed = new Set(userId ? [] : hidden.split("."));
  return list.filter((a) => !closed.has(String(a.id)));
}
