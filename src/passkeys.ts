/** Passkeys (WebAuthn): logging in with a fingerprint, face or PIN of the device instead of a password. */
import { createHash, createPublicKey, verify } from "node:crypto";
import { config } from "./config.ts";
import { db, type Row } from "./db.ts";
import { settings } from "./settings.ts";
import { MIN, newToken } from "./util.ts";

export const MAX_PASSKEYS = 10;
const origin = new URL(config.siteUrl).origin, rpId = new URL(config.siteUrl).hostname;
const bytes = (s: string) => Buffer.from(s, "base64url");
const hash = (b: Buffer | string) => createHash("sha256").update(b).digest();

/* ---------- Just enough CBOR for what authenticators send ---------- */

export function cbor(b: Buffer, start = 0): { value: any; end: number } {
  let at = start;
  const read = (depth: number): any => {
    if (depth > 8) throw new Error("Nested too deeply");
    const first = b.readUInt8(at++), kind = first >> 5, small = first & 31;
    let n = small;
    if (small === 24) n = b.readUInt8(at++);
    else if (small === 25) { n = b.readUInt16BE(at); at += 2; }
    else if (small === 26) { n = b.readUInt32BE(at); at += 4; }
    else if (small > 26) throw new Error("Not supported");
    if (kind === 0) return n;
    if (kind === 1) return -1 - n;
    if (kind === 2 || kind === 3) {
      if (at + n > b.length) throw new Error("Too short");
      const part = b.subarray(at, at += n);
      return kind === 2 ? part : part.toString("utf8");
    }
    if (kind === 4 || kind === 5) {
      if (n > 100) throw new Error("Too many entries");
      if (kind === 4) return Array.from({ length: n }, () => read(depth + 1));
      const m = new Map<unknown, unknown>();
      for (let i = 0; i < n; i++) { const k = read(depth + 1); m.set(k, read(depth + 1)); }
      return m;
    }
    if (kind === 7 && small >= 20 && small <= 22) return [false, true, null][small - 20];
    throw new Error("Not supported");
  };
  return { value: read(0), end: at };
}
/** ES256, EdDSA and RS256 cover all common authenticators. */
function toJwk(k: Map<number, any>): Record<string, string> {
  const b64 = (n: number) => { if (!Buffer.isBuffer(k.get(n))) throw new Error("Broken key"); return k.get(n).toString("base64url"); };
  if (k.get(1) === 2 && k.get(3) === -7 && k.get(-1) === 1) return { kty: "EC", crv: "P-256", x: b64(-2), y: b64(-3) };
  if (k.get(1) === 1 && k.get(3) === -8 && k.get(-1) === 6) return { kty: "OKP", crv: "Ed25519", x: b64(-2) };
  if (k.get(1) === 3 && k.get(3) === -257) return { kty: "RSA", n: b64(-1), e: b64(-2) };
  throw new Error("This kind of key isn't supported");
}

/* ---------- Challenges: used once, valid for five minutes ---------- */

const open = new Map<string, { userId: number; until: number }>();
function challenge(userId: number): string {
  const now = Date.now();
  for (const [k, v] of open) if (v.until < now || open.size > 5000) open.delete(k);
  const c = newToken();
  open.set(c, { userId, until: now + 5 * MIN });
  return c;
}
function checkClient(raw: Buffer, type: string): number {
  const d = JSON.parse(raw.toString("utf8")), c = open.get(d.challenge);
  open.delete(d.challenge);
  if (!c || c.until < Date.now()) throw new Error("This took too long. Try again.");
  if (d.type !== type || d.origin !== origin || d.crossOrigin) throw new Error("The passkey belongs to another address.");
  return c.userId;
}
/** Rejects answers for other sites, and those without fingerprint, face or PIN. */
function checkDevice(auth: Buffer) {
  if (auth.length < 37 || !auth.subarray(0, 32).equals(hash(rpId))) throw new Error("The passkey belongs to another address.");
  if ((auth[32] & 5) !== 5) throw new Error("The device didn't check who you are.");
}

/* ---------- Creating ---------- */

export const passkeysOf = (userId: number) => db.all("SELECT * FROM passkeys WHERE user_id = ? ORDER BY id", userId);
export const creation = (u: Row) => ({
  challenge: challenge(u.id), rp: { id: rpId, name: settings().name }, user: { id: Buffer.from(`member-${u.id}`).toString("base64url"), name: u.username, displayName: u.username },
  pubKeyCredParams: [-7, -8, -257].map((alg) => ({ type: "public-key", alg })), attestation: "none", timeout: 5 * MIN,
  authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
  excludeCredentials: passkeysOf(u.id).map((p) => ({ type: "public-key", id: p.credential_id })),
});
/** Returns an error message or an empty string. */
export function add(u: Row, name: string, client: string, attestation: string): string {
  try {
    if (checkClient(bytes(client), "webauthn.create") !== u.id) return "This took too long. Try again.";
    const auth = cbor(bytes(attestation)).value.get("authData") as Buffer;
    checkDevice(auth);
    if (!(auth[32] & 64)) return "The device didn't send a key.";
    const length = auth.readUInt16BE(53), id = auth.subarray(55, 55 + length);
    if (!length || length > 1023 || id.length !== length) return "The device sent something unexpected.";
    const jwk = toJwk(cbor(auth, 55 + length).value);
    createPublicKey({ key: jwk as any, format: "jwk" }); // throws if it is no real key
    if (passkeysOf(u.id).length >= MAX_PASSKEYS) return "You have a lot of passkeys. Delete one first.";
    if (!db.run("INSERT OR IGNORE INTO passkeys (user_id, credential_id, public_key, sign_count, name, created_at) VALUES (?, ?, ?, ?, ?, ?)", u.id, id.toString("base64url"), JSON.stringify(jwk), auth.readUInt32BE(33), name, Date.now()).changes) return "This passkey is already in use.";
    return "";
  } catch (e) { return e instanceof Error && /\.$/.test(e.message) ? e.message : "The device sent something unexpected."; }
}

/* ---------- Logging in ---------- */

export const request = () => ({ challenge: challenge(0), rpId, userVerification: "required", timeout: 5 * MIN });
export function check(id: string, client: string, authData: string, signature: string): { user?: Row; error?: string } {
  const FAILED = { error: "This passkey doesn't work here. Log in with your password." };
  try {
    checkClient(bytes(client), "webauthn.get");
    const p = db.get("SELECT * FROM passkeys WHERE credential_id = ?", id), auth = bytes(authData);
    if (!p) return FAILED;
    checkDevice(auth);
    const jwk = JSON.parse(p.public_key), key = createPublicKey({ key: jwk, format: "jwk" });
    if (!verify(jwk.kty === "OKP" ? null : "sha256", Buffer.concat([auth, hash(bytes(client))]), key, bytes(signature))) return FAILED;
    // A number that doesn't grow means there is a copy of the key. Many devices always send 0.
    const count = auth.readUInt32BE(33);
    if ((count || p.sign_count) && count <= p.sign_count) return FAILED;
    db.run("UPDATE passkeys SET sign_count = ?, used_at = ? WHERE id = ?", count, Date.now(), p.id);
    return { user: db.get("SELECT * FROM users WHERE id = ? AND deleted_at IS NULL", p.user_id) };
  } catch (e) { return e instanceof Error && /\.$/.test(e.message) ? { error: e.message } : FAILED; }
}
