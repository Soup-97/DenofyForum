/**
 * What limited administrators may hand out: never more than they have themselves.
 * Full administrators aren't held back by anything here, and limited ones can't touch them.
 */
import { ADMIN, FINE, GUEST, MEMBER, defaultRights, type Access, type Fine, type Right } from "./access.ts";
import { AREAS, isArea } from "./admin-menu.ts";
import { db, type Row } from "./db.ts";
import { forbidden } from "./http.ts";
import { tr } from "./i18n.ts";
import { settings } from "./settings.ts";

const RIGHTS: Right[] = ["view", "topic", "reply", "moderate"];
export const areasOf = (g: Row): string[] => g.is_admin ? Object.keys(AREAS) : String(g.areas ?? "").split(",").filter(isArea);

/** Whether this group has nothing that `a` doesn't have. Members are the start for everybody, so that group is always fine. */
export function hasMore(a: Access, g: Row): boolean {
  if (a.isAdmin || g.id === MEMBER || g.id === GUEST) return false;
  if (g.is_admin || (g.is_staff && !a.group.is_staff) || areasOf(g).some((x) => !a.areas.has(x))) return true;
  if (g.file_mb > a.fileMb || g.quota_mb > a.quotaMb) return true;
  for (const n of a.nodes.values()) {
    if (n.type !== "forum") continue;
    const has = db.get("SELECT * FROM permissions WHERE node_id = ? AND group_id = ?", n.id, g.id) ?? defaultRights(g) as Row;
    if (has.view && RIGHTS.some((r) => has[r] && !a.can(r, n.id))) return true;
  }
  return db.all("SELECT * FROM fine_rights WHERE group_id = ?", g.id).some((r) => r.name === "minutes" ? longer(r.value, a.minutes(r.node_id ?? 0)) : r.value && !a.fine(r.name as Fine, r.node_id ?? 0));
}
/** 0 means always. */
export const longer = (minutes: number, than: number) => than > 0 && (minutes === 0 || minutes > than);
export function mustMayGive(a: Access, g: Row) {
  if (hasMore(a, g)) throw forbidden(tr`You can't do this with the group “${tr(g.name)}”, because it has rights that you don't have yourself. Ask a full administrator.`);
}
/** Everything that could take over or change an account. */
export const mayChangeMember = (a: Access, u: Row): boolean => a.isAdmin || ![db.get("SELECT * FROM groups WHERE id = ?", u.group_id)!, ...db.all("SELECT g.* FROM user_groups x JOIN groups g ON g.id = x.group_id WHERE x.user_id = ?", u.id)].some((g) => hasMore(a, g));
export function mustMayChange(a: Access, u: Row) {
  if (!mayChangeMember(a, u)) throw forbidden(tr`You can't change ${u.username}, because this member has rights that you don't have yourself. Ask a full administrator.`);
}

/** Whether `a` may switch a right on for others. In a new forum, nobody had rights before. */
export const mayGrant = (a: Access, right: Right, nodeId?: number): boolean => a.isAdmin || (nodeId ? a.can(right, nodeId) : right !== "moderate" || !!a.group.is_staff);
export const mayGrantFine = (a: Access, right: Fine, nodeId = 0): boolean => a.isAdmin || a.fine(right, nodeId);

/* ---------- Finer rights: reading and writing them ---------- */

export type FineRow = Partial<Record<Fine | "minutes", number>>;
export const fineOf = (groupId: number, nodeId = 0): FineRow => Object.fromEntries(db.all("SELECT name, value FROM fine_rights WHERE group_id = ? AND COALESCE(node_id, 0) = ?", groupId, nodeId).map((r) => [r.name, r.value]));
export function setFine(groupId: number, nodeId: number, name: Fine | "minutes", value: number | undefined) {
  db.run("DELETE FROM fine_rights WHERE group_id = ? AND COALESCE(node_id, 0) = ? AND name = ?", groupId, nodeId, name);
  if (value !== undefined) db.run("INSERT INTO fine_rights (group_id, node_id, name, value) VALUES (?, ?, ?, ?)", groupId, nodeId || null, name, value);
}
export const fineNames = (forum: boolean): Fine[] => (Object.keys(FINE) as Fine[]).filter((x) => !forum || x !== "message");
/** Groups whose finer rights can be set. */
export const fineGroups = (): Row[] => db.all("SELECT * FROM groups WHERE is_admin = 0 AND id <> ? AND id <> ? ORDER BY id", GUEST, ADMIN);
export const editMinutes = (): number => Number(settings().editMinutes) || 0;
