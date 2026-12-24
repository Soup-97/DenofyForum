/** Second step at login: authenticator codes and single-use recovery codes. */
import { randomBytes } from "node:crypto";
import { db, type Row } from "./db.ts";
import { sendRecoveryUsed, sendTooManyCodes, sendTwoFactor } from "./mails.ts";
import { base32, matchStep } from "./totp.ts";
import { Limiter, MIN, newToken, sha256 } from "./util.ts";

const TRIES = 5;
const failures = new Limiter(TRIES, 15 * MIN);
const canonical = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Starts the setup. Nothing changes for the login until `enable` succeeds. */
export function begin(userId: number) {
  db.run("UPDATE users SET totp_secret = ?, totp_step = 0 WHERE id = ? AND totp_at IS NULL", base32(randomBytes(20)), userId);
}

/** Checks a code and uses it up, so nobody can enter it a second time. Returns an error message or an empty string. */
export function checkCode(u: Row, input: string, recovery = true): string {
  const key = String(u.id);
  if (failures.blocked(key)) return "Too many wrong codes. Wait 15 minutes, then try again.";
  failures.hit(key);
  const code = canonical(input);
  let ok = false;
  if (/^\d{6}$/.test(code)) {
    const step = matchStep(u.totp_secret, code);
    ok = !!step && db.run("UPDATE users SET totp_step = ? WHERE id = ? AND totp_step < ?", step, u.id, step).changes === 1;
  } else if (recovery && code.length === 16) {
    ok = db.run("DELETE FROM recovery_codes WHERE user_id = ? AND code_hash = ?", u.id, sha256(code)).changes === 1;
    if (ok) sendRecoveryUsed(u, codesLeft(u.id));
  }
  if (ok) { failures.clear(key); return ""; }
  if (failures.blocked(key) && u.totp_at) sendTooManyCodes(u);
  return "This code is wrong or was already used. Enter the current one from your app.";
}

export function newRecoveryCodes(userId: number): string[] {
  const codes = Array.from({ length: 10 }, () => base32(randomBytes(10)));
  db.tx(() => {
    db.run("DELETE FROM recovery_codes WHERE user_id = ?", userId);
    for (const c of codes) db.run("INSERT INTO recovery_codes VALUES (?, ?)", userId, sha256(c));
  });
  return codes.map((c) => c.match(/.{4}/g)!.join("-"));
}
export const codesLeft = (userId: number): number => db.value("SELECT COUNT(*) FROM recovery_codes WHERE user_id = ?", userId);

/** Confirms the setup with a first code. Returns the recovery codes. */
export function enable(u: Row, code: string): { codes?: string[]; error?: string } {
  const error = checkCode(u, code, false);
  if (error) return { error };
  db.run("UPDATE users SET totp_at = ? WHERE id = ?", Date.now(), u.id);
  sendTwoFactor(u, true);
  return { codes: newRecoveryCodes(u.id) };
}
export function disable(u: Row) {
  db.tx(() => {
    db.run("UPDATE users SET totp_secret = NULL, totp_at = NULL, totp_step = 0 WHERE id = ?", u.id);
    db.run("DELETE FROM recovery_codes WHERE user_id = ?", u.id);
    db.run("DELETE FROM login_challenges WHERE user_id = ?", u.id);
  });
  failures.clear(String(u.id));
  sendTwoFactor(u, false);
}

/* ---------- Between password and code ---------- */

export function startChallenge(userId: number): string {
  const token = newToken();
  db.run("DELETE FROM login_challenges WHERE expires_at < ?", Date.now());
  db.run("INSERT INTO login_challenges VALUES (?, ?, ?)", sha256(token), userId, Date.now() + 10 * MIN);
  return token;
}
export const challenged = (token: string) => token
  ? db.get("SELECT u.* FROM login_challenges l JOIN users u ON u.id = l.user_id WHERE l.token_hash = ? AND l.expires_at > ? AND u.totp_at IS NOT NULL", sha256(token), Date.now()) : undefined;
export const endChallenge = (token: string) => db.run("DELETE FROM login_challenges WHERE token_hash = ?", sha256(token));
