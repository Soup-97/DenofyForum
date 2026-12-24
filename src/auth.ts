import { tr } from "./i18n.ts";
import { db, type Row } from "./db.ts";
import { ADMIN, MEMBER } from "./access.ts";
import { sendNewDevice } from "./mails.ts";
import { count, midnight } from "./stats.ts";
import { isOld } from "./old-passwords.ts";
import { DAY, HOUR, Limiter, MIN, hashPassword, network, newToken, numericDate, sha256, verifyPassword } from "./util.ts";

export const SESSION_DAYS = 30;
export const nameKey = (s: string) => s.normalize("NFKC").toLowerCase();

export function sessionUser(token: string): Row | null {
  if (!token) return null;
  const now = Date.now();
  const u = db.get(
    "SELECT u.*, s.created_at session_at, s.admin_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?", sha256(token), now);
  if (!u || isBanned(u)) return null;
  if (now - u.last_seen_at > MIN) {
    if (u.last_seen_at < midnight(now)) count("active", now);
    db.run("UPDATE users SET last_seen_at = ? WHERE id = ?", now, u.id);
    db.run("UPDATE sessions SET used_at = ? WHERE token_hash = ?", now, sha256(token));
  }
  return u;
}
const ADMIN_FOR = HOUR, FRESH = 15 * MIN;
export const confirmAdmin = (token: string) => db.run("UPDATE sessions SET admin_at = ? WHERE token_hash = ?", Date.now(), sha256(token));
/**
 * Whether this member proved lately that it is them, for the administration. Activity there keeps it alive.
 * Who came through another service has no password to ask for, so a fresh login has to do.
 */
export function confirmed(u: Row, token: string): boolean {
  const now = Date.now();
  if (!(u.admin_at > now - ADMIN_FOR) && !(u.no_password && u.session_at > now - FRESH)) return false;
  if (!(u.admin_at > now - MIN)) { confirmAdmin(token); u.admin_at = now; }
  return true;
}
export const isBanned = (u: Row) => !!u.banned_at && (!u.banned_until || u.banned_until > Date.now());

/** "Firefox on Windows": enough to recognise a device, and no more than that is stored. */
export function deviceName(agent: string): string {
  const pick = (list: [RegExp, string][]) => list.find(([re]) => re.test(agent))?.[1];
  const browser = pick([[/Edg/, "Edge"], [/OPR|Opera/, "Opera"], [/Firefox|FxiOS/, "Firefox"], [/Chrome|CriOS/, "Chrome"], [/Safari/, "Safari"]]);
  const system = pick([[/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Android/, "Android"], [/Windows/, "Windows"], [/Mac OS/, "Mac"], [/CrOS/, "ChromeOS"], [/Linux/, "Linux"]]);
  return browser && system ? `${browser} on ${system}` : browser ?? system ?? "";
}
/** The session's number, for telling devices apart. */
export const sessionId = (token: string): number => db.value("SELECT rowid FROM sessions WHERE token_hash = ?", sha256(token)) ?? 0;

/** Remembers the browser and tells the member if it is a new one. Returns the browser's token. */
export function rememberDevice(u: Row, token: string, device: string): string {
  const now = Date.now();
  if (token && db.run("UPDATE known_devices SET seen_at = ? WHERE user_id = ? AND token_hash = ?", now, u.id, sha256(token)).changes) return token;
  const first = !db.get("SELECT 1 FROM known_devices WHERE user_id = ?", u.id);
  token ||= newToken();
  db.run("DELETE FROM known_devices WHERE user_id = ? AND seen_at < ?", u.id, now - 365 * DAY);
  db.run("INSERT INTO known_devices VALUES (?, ?, ?)", u.id, sha256(token), now);
  if (!first) sendNewDevice(u, device);
  return token;
}

export function startSession(userId: number, device = ""): string {
  const token = newToken();
  db.run("DELETE FROM sessions WHERE expires_at < ?", Date.now());
  db.run("INSERT INTO sessions (token_hash, user_id, expires_at, device, created_at, used_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)", sha256(token), userId, Date.now() + SESSION_DAYS * DAY, device, Date.now());
  return token;
}
export const endSession = (token: string) => db.run("DELETE FROM sessions WHERE token_hash = ?", sha256(token));
export const endAllSessions = (userId: number) => db.run("DELETE FROM sessions WHERE user_id = ?", userId);

const failures = new Limiter(8, 15 * MIN);
const ipFailures = new Limiter(40, 15 * MIN);
/** Against guessing from many addresses at once. Browsers the member has used before still get in, so nobody can lock others out. */
const accountFailures = new Limiter(60, HOUR);
const knownDevice = (userId: number, token: string) => !!token && !!db.get("SELECT 1 FROM known_devices WHERE user_id = ? AND token_hash = ?", userId, sha256(token));
export const signups = new Limiter(5, HOUR);
const decoy = hashPassword("only-to-equalise-response-times");

export async function login(name: string, password: string, ip: string, device = ""): Promise<{ user?: Row; error?: string; objection?: string }> {
  const from = network(ip), key = `${from}|${nameKey(name)}`;
  if (failures.blocked(key) || ipFailures.blocked(from)) return { error: "Too many failed attempts. Wait 15 minutes, then try again." };
  failures.hit(key); // count before checking so parallel attempts can't slip through
  ipFailures.hit(from);
  const user = byLogin(name);
  // Names that don't exist count, too. Otherwise the answer would tell which ones do.
  const account = user ? String(user.id) : nameKey(name);
  if (accountFailures.blocked(account) && !(user && knownDevice(user.id, device))) return { error: "Somebody tried many wrong passwords for this account. Log in from a browser you have used here before, reset your password, or wait an hour." };
  accountFailures.hit(account);
  const ok = await verifyPassword(password.slice(0, 200), user?.pass_hash ?? await decoy);
  if (!user || !ok) return { error: "Wrong name or password." };
  failures.clear(key);
  accountFailures.clear(account);
  if (isOld(user.pass_hash)) db.run("UPDATE users SET pass_hash = ? WHERE id = ? AND pass_hash = ?", await hashPassword(password.slice(0, 200)), user.id, user.pass_hash);
  if (isBanned(user)) {
    const until = user.banned_until ? tr` until ${numericDate(user.banned_until)}` : "";
    // With two-factor login, the password alone must not reveal more. The link is in the email then.
    const objection = user.ban_id && !user.totp_at ? db.value("SELECT token FROM decisions WHERE id = ?", user.ban_id) : "";
    return { objection, error: tr`This account is banned${until}.${user.ban_reason ? tr` Reason: ${user.ban_reason}` : ""}` };
  }
  return { user };
}

export function checkPassword(p: string): string {
  if (p.length < 10) return "The password needs at least 10 characters.";
  if (p.length > 200) return "The password can have at most 200 characters.";
  return "";
}
export function checkEmail(email: string): string {
  if (email.length > 200 || !/^[\w.!#$%&'*+/=?^`{|}~-]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}$/i.test(email)) return "Please enter a valid email address.";
  if (db.get("SELECT 1 FROM users WHERE email = ?", email.toLowerCase())) return "There is already an account for this email address.";
  return "";
}
/** Names others had before are taken, too. `userId` is the member who wants this name instead of theirs. */
export function checkName(username: string, userId = 0): string {
  if (!/^[\p{L}\p{N}][\p{L}\p{N}_-]{2,23}$/u.test(username)) return "The name needs 3 to 24 characters: letters, digits, _ and -.";
  return isFree(username, userId) ? "" : "This name is already taken.";
}
export const isFree = (username: string, userId = 0) => !db.get("SELECT 1 FROM users WHERE username_key = ?1 AND id <> ?2 UNION ALL SELECT 1 FROM old_names WHERE name_key = ?1 AND user_id <> ?2", nameKey(username), userId);
export const checkAccount = (username: string, email: string) => checkName(username) || checkEmail(email);
/** The account for what somebody typed at the login. Browsers may still have an earlier name saved. */
export const byLogin = (name: string) => db.get("SELECT * FROM users WHERE username_key = ? OR email = ?", nameKey(name), name.toLowerCase())
  ?? db.get("SELECT u.* FROM old_names o JOIN users u ON u.id = o.user_id WHERE o.name_key = ? AND u.deleted_at IS NULL LIMIT 1", nameKey(name));

/** Shown where the server was started. Without it, whoever finds a new forum first could take it over. */
export const setupCode = newToken().slice(0, 16);
export const needsSetup = () => !db.get("SELECT 1 FROM users LIMIT 1");

/** Validates and creates. With `setup` it creates the first account, only while none exists. */
export async function createUser(username: string, email: string, password: string, setup = false): Promise<{ id?: number; error?: string }> {
  const invalid = () => checkAccount(username, email) || checkPassword(password);
  if (invalid()) return { error: invalid() };
  const hash = await hashPassword(password);
  return db.tx(() => {
    if (setup && !needsSetup()) return { error: "The forum is already set up." };
    const error = invalid(); // check again after awaiting
    if (error) return { error };
    const now = Date.now();
    count("active", now);
    return db.run(
      `INSERT INTO users (username, username_key, email, pass_hash, group_id, created_at, last_seen_at, read_all_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(id), 0) FROM posts))`,
      username, nameKey(username), email.toLowerCase(), hash, setup ? ADMIN : MEMBER, now, now);
  });
}

export async function setPassword(userId: number, password: string) {
  const hash = await hashPassword(password);
  db.tx(() => {
    db.run("UPDATE users SET pass_hash = ?, no_password = 0 WHERE id = ?", hash, userId);
    // Whoever knew the old password could have made one
    for (const t of ["api_keys", "client_codes", "client_tokens"]) db.run(`DELETE FROM ${t} WHERE user_id = ?`, userId);
    db.run("DELETE FROM password_resets WHERE user_id = ?", userId);
    db.run("DELETE FROM email_tokens WHERE user_id = ? AND email <> (SELECT email FROM users WHERE id = ?)", userId, userId);
    db.run("DELETE FROM login_challenges WHERE user_id = ?", userId);
    endAllSessions(userId);
  });
  accountFailures.clear(String(userId));
}
/** Everything else that opens the account. Somebody who knew the password could have added it. */
export const otherLogins = (userId: number): boolean => ["passkeys", "identities"].some((t) => db.get(`SELECT 1 FROM ${t} WHERE user_id = ? LIMIT 1`, userId));
export const removeOtherLogins = (userId: number) => db.tx(() => { for (const t of ["passkeys", "identities"]) db.run(`DELETE FROM ${t} WHERE user_id = ?`, userId); });
/** Browsers no longer get messages, and the next login from each counts as new. */
export const forgetDevices = (userId: number) => db.tx(() => { for (const t of ["push_devices", "known_devices"]) db.run(`DELETE FROM ${t} WHERE user_id = ?`, userId); });
export function createReset(userId: number): string {
  const token = newToken();
  db.run("DELETE FROM password_resets WHERE user_id = ? OR expires_at < ?", userId, Date.now());
  db.run("INSERT INTO password_resets VALUES (?, ?, ?)", sha256(token), userId, Date.now() + DAY);
  return token;
}
export const resetUser = (token: string) =>
  db.get("SELECT u.* FROM password_resets r JOIN users u ON u.id = r.user_id WHERE r.token_hash = ? AND r.expires_at > ?", sha256(token), Date.now());
