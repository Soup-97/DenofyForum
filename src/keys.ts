/** Personal keys for programs. A key acts as its member, limited to what was ticked when it was made. */
import { db, type Row } from "./db.ts";
import { isBanned } from "./auth.ts";
import { DAY, MIN, newToken, sha256 } from "./util.ts";

export const SCOPES: Record<string, string> = {
  read: "Read everything you can read, and your notifications",
  write: "Write topics and posts, change your own, react and follow",
  messages: "Read and send private messages",
  moderate: "Moderate where you are a moderator",
};
export const MAX_KEYS = 20;

export const keysOf = (userId: number) => db.all("SELECT * FROM api_keys WHERE user_id = ? ORDER BY id DESC", userId);
/** Returns the key. It is only stored as a hash, so this is the one chance to show it. */
export function createKey(userId: number, name: string, scopes: string[], days: number): string {
  const token = `dnf_${newToken()}`, chosen = Object.keys(SCOPES).filter((s) => s === "read" || scopes.includes(s));
  db.run("INSERT INTO api_keys (user_id, name, key_hash, scopes, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)", userId, name, sha256(token), chosen.join(" "), Date.now(), days ? Date.now() + days * DAY : null);
  return token;
}
export function keyUser(token: string): { user: Row; scopes: Set<string> } | undefined {
  if (!token.startsWith("dnf_")) return undefined;
  const now = Date.now(), k = db.get("SELECT * FROM api_keys WHERE key_hash = ? AND (expires_at IS NULL OR expires_at > ?)", sha256(token), now);
  const user = k && db.get("SELECT * FROM users WHERE id = ? AND deleted_at IS NULL", k.user_id);
  if (!user || isBanned(user)) return undefined;
  if (now - (k.used_at ?? 0) > MIN) db.run("UPDATE api_keys SET used_at = ? WHERE id = ?", now, k.id);
  return { user, scopes: new Set(k.scopes.split(" ")) };
}
