/** Changing names. Old ones stay reserved, so that nobody can pose as the member who had them. */
import { nameKey } from "./auth.ts";
import { db, type Row } from "./db.ts";
import { logAction } from "./forum.ts";
import { sendNameChanged } from "./mails.ts";
import { settings } from "./settings.ts";
import { DAY, url } from "./util.ts";

/** Newest first. */
export const oldNames = (userId: number) => db.all("SELECT * FROM old_names WHERE user_id = ? ORDER BY id DESC", userId);
/** What others see on the profile: every name once, for as long as the administrators chose, and not the current one. */
export function formerNames(u: Row, now = Date.now()): Row[] {
  const seen = new Set([u.username]), since = now - Number(settings().nameShow) * DAY;
  return oldNames(u.id).filter((o) => o.changed_at > since && !seen.has(o.name) && seen.add(o.name));
}
/** When this member may change their name again, or 0 for now. Changes by the team don't count. */
export function nextChange(u: Row, now = Date.now()): number {
  const last = db.value("SELECT MAX(changed_at) FROM old_names WHERE user_id = ? AND by_id IS NULL", u.id) as number | null;
  const next = last ? last + Number(settings().nameWait) * DAY : 0;
  return next > now ? next : 0;
}
/** The name has to be checked before, see checkName. `byId` is only set if it wasn't the member. */
export function rename(u: Row, name: string, byId: number | null = null) {
  db.tx(() => {
    db.run("INSERT INTO old_names (user_id, name, name_key, by_id, changed_at) VALUES (?, ?, ?, ?, ?)", u.id, u.username, nameKey(u.username), byId, Date.now());
    db.run("UPDATE users SET username = ?, username_key = ? WHERE id = ?", name, nameKey(name), u.id);
    logAction(byId ?? u.id, "Name changed", `${u.username} → ${name}`, url("member", u.id, name));
    sendNameChanged({ ...u, username: name }, u.username, byId !== null);
  });
}
/** Gives a name free again and forgets that the member had it, however often. */
export const release = (userId: number, id: number) => db.run("DELETE FROM old_names WHERE user_id = ?1 AND name_key = (SELECT name_key FROM old_names WHERE id = ?2 AND user_id = ?1)", userId, id).changes > 0;
