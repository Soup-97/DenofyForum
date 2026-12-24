/** OpenID Connect in both directions: logging in here with other accounts, and elsewhere with an account of this forum. */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, timingSafeEqual, verify } from "node:crypto";
import { config } from "./config.ts";
import { db, type Row } from "./db.ts";
import { isBanned } from "./auth.ts";
import { send } from "./fetch.ts";
import { absolute } from "./seo.ts";
import { saveSettings, settings } from "./settings.ts";
import { HOUR, MIN, newToken, sha256, url } from "./util.ts";

const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64url");
const s256 = (s: string) => createHash("sha256").update(s).digest("base64url");

/* ---------- Tokens (JWT) ---------- */

const ALGORITHMS: Record<string, [kty: string, hash: string | null, options: object]> = { RS256: ["RSA", "sha256", {}], ES256: ["EC", "sha256", { dsaEncoding: "ieee-p1363" }], EdDSA: ["OKP", null, {}] };
/** Checks the signature with the keys of the issuer. The kind of signature must fit the kind of key. */
export function readToken(token: string, keys: Row[]): Row {
  const [head, body, signature, more] = token.split(".");
  if (!signature || more !== undefined) throw new Error("Broken token");
  const h = JSON.parse(Buffer.from(head, "base64url").toString()), a = Object.hasOwn(ALGORITHMS, h.alg) ? ALGORITHMS[h.alg] : undefined;
  if (!a) throw new Error(`Signatures of type ${h.alg} aren't supported`);
  const fitting = keys.filter((k) => k.kty === a[0] && (!h.kid || !k.kid || k.kid === h.kid) && k.use !== "enc");
  if (!fitting.some((k) => verify(a[1], Buffer.from(`${head}.${body}`), { key: createPublicKey({ key: k as any, format: "jwk" }), ...a[2] }, Buffer.from(signature, "base64url")))) throw new Error("The signature is wrong");
  return JSON.parse(Buffer.from(body, "base64url").toString());
}

/* ---------- Logging in here with another account ---------- */

export const services = () => db.all("SELECT * FROM login_services WHERE active = 1 ORDER BY name");
export const service = (id: number) => db.get("SELECT * FROM login_services WHERE id = ? AND active = 1", id);
export const callback = (id: number) => absolute(`/login/with/${id}/done`);
export const identitiesOf = (userId: number) => db.all("SELECT s.id, s.name, i.created_at FROM identities i JOIN login_services s ON s.id = i.service_id WHERE i.user_id = ? ORDER BY s.name", userId);

const known = new Map<string, { at: number; info: Row }>();
export async function discover(issuer: string): Promise<Row> {
  const old = known.get(issuer);
  if (old && old.at > Date.now() - HOUR) return old.info;
  const r = await send(`${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`);
  if (r.status !== 200) throw new Error(`No OpenID Connect service found there (${r.status})`);
  const info = JSON.parse(r.body);
  if (info.issuer !== issuer) throw new Error(`The service calls itself ${String(info.issuer).slice(0, 200)}. Enter exactly this address`);
  if (![info.authorization_endpoint, info.token_endpoint, info.jwks_uri].every((x) => typeof x === "string" && /^https?:\/\//.test(x))) throw new Error("The service doesn't describe itself completely");
  known.set(issuer, { at: Date.now(), info });
  return info;
}

interface Trip { service: number; nonce: string; verifier: string; next: string; userId: number; until: number }
const trips = new Map<string, Trip>();
/** Where to send the browser. `userId` connects the other account to a member who is logged in. */
export async function begin(s: Row, next: string, userId = 0): Promise<{ to: string; state: string }> {
  const info = await discover(s.issuer), state = newToken(), t: Trip = { service: s.id, nonce: newToken(), verifier: newToken(), next, userId, until: Date.now() + 15 * MIN };
  for (const [k, v] of trips) if (v.until < Date.now() || trips.size > 5000) trips.delete(k);
  trips.set(state, t);
  const to = new URL(info.authorization_endpoint);
  for (const [k, v] of Object.entries({ response_type: "code", client_id: s.client_id, redirect_uri: callback(s.id), scope: "openid profile email", state, nonce: t.nonce, code_challenge: s256(t.verifier), code_challenge_method: "S256" })) to.searchParams.set(k, v);
  return { to: to.href, state };
}
export const abandon = (state: string) => trips.delete(state);
export interface Visitor { service: number; subject: string; email: string; verified: boolean; name: string; next: string; userId: number }
export async function finish(s: Row, state: string, code: string, now = Date.now()): Promise<Visitor> {
  const t = trips.get(state);
  trips.delete(state);
  if (!t || t.until < now || t.service !== s.id) throw new Error("The login took too long");
  const info = await discover(s.issuer), form = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: callback(s.id), code_verifier: t.verifier });
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded" }, ways: string[] = info.token_endpoint_auth_methods_supported ?? ["client_secret_basic"];
  const enc = (v: string) => new URLSearchParams({ v }).toString().slice(2);
  if (ways.includes("client_secret_basic")) headers.Authorization = `Basic ${Buffer.from(`${enc(s.client_id)}:${enc(s.client_secret)}`).toString("base64")}`;
  else { form.set("client_id", s.client_id); form.set("client_secret", s.client_secret); }
  const r = await send(info.token_endpoint, { method: "POST", headers, body: form.toString() });
  if (r.status !== 200) throw new Error(`The service refused the login (${r.status}): ${r.body.slice(0, 200)}`);
  const claims = readToken(JSON.parse(r.body).id_token ?? "", JSON.parse((await send(info.jwks_uri)).body).keys ?? []);
  const audience = [claims.aud].flat();
  if (claims.iss !== info.issuer || !audience.includes(s.client_id) || (audience.length > 1 && claims.azp !== s.client_id)) throw new Error("The token is meant for somebody else");
  if (!(claims.exp * 1000 > now - MIN) || claims.nonce !== t.nonce) throw new Error("The token has expired or belongs to another login");
  if (typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 255) throw new Error("The service doesn't say who this is");
  return { service: s.id, subject: claims.sub, email: typeof claims.email === "string" ? claims.email.slice(0, 200) : "", verified: claims.email_verified === true || claims.email_verified === "true",
    name: String(claims.preferred_username ?? claims.name ?? claims.nickname ?? "").split("@")[0].replace(/[^\p{L}\p{N}_-]+/gu, "_").replace(/^[_-]+/, "").slice(0, 24), next: t.next, userId: t.userId };
}
export const memberOf = (v: Visitor) => db.get("SELECT u.* FROM identities i JOIN users u ON u.id = i.user_id WHERE i.service_id = ? AND i.subject = ?", v.service, v.subject);
/** Returns an error message or an empty string. */
export function connect(userId: number, v: Visitor): string {
  const other = memberOf(v);
  if (other) return other.id === userId ? "" : "This account is already connected with another member.";
  if (db.get("SELECT 1 FROM identities WHERE user_id = ? AND service_id = ?", userId, v.service)) return "You're already connected with another account there. Disconnect it first.";
  db.run("INSERT INTO identities VALUES (?, ?, ?, ?)", v.service, v.subject, userId, Date.now());
  return "";
}

/* ---------- Logging in elsewhere with an account of this forum ---------- */

export const SCOPES: Record<string, string> = { openid: "Know that it's you", profile: "See your name and picture", email: "See your email address", groups: "See which groups you belong to" };
function key() {
  if (!settings().oidcKey) saveSettings({ oidcKey: JSON.stringify(generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ format: "jwk" })) });
  const jwk = JSON.parse(settings().oidcKey);
  return { jwk, kid: s256(jwk.n).slice(0, 16) };
}
export const publicKeys = () => { const { jwk, kid } = key(); return { keys: [{ kty: "RSA", n: jwk.n, e: jwk.e, kid, use: "sig", alg: "RS256" }] }; };
export function signToken(claims: Row): string {
  const { jwk, kid } = key(), text = `${b64(JSON.stringify({ alg: "RS256", typ: "JWT", kid }))}.${b64(JSON.stringify(claims))}`;
  return `${text}.${sign("sha256", Buffer.from(text), createPrivateKey({ key: jwk, format: "jwk" })).toString("base64url")}`;
}
export const description = () => ({
  issuer: config.siteUrl, authorization_endpoint: absolute("/oauth/authorize"), token_endpoint: absolute("/oauth/token"), userinfo_endpoint: absolute("/oauth/userinfo"), jwks_uri: absolute("/oauth/keys"),
  scopes_supported: Object.keys(SCOPES), response_types_supported: ["code"], response_modes_supported: ["query"], grant_types_supported: ["authorization_code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"],
  token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", "none"], code_challenge_methods_supported: ["S256"],
  claims_supported: ["sub", "name", "preferred_username", "picture", "profile", "email", "email_verified", "groups"],
});

export const clients = () => db.all("SELECT * FROM clients ORDER BY name");
export const client = (id: string) => db.get("SELECT * FROM clients WHERE id = ?", id);
export const cleanRedirects = (s: string) => [...new Set(s.split("\n").map((l) => l.trim()).filter(Boolean))].slice(0, 10);
/** Only encrypted addresses, except on the developer's own computer. */
export const goodRedirect = (s: string) => {
  if (!URL.canParse(s) || s.length > 1000 || s.includes("#")) return false;
  const u = new URL(s);
  return u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname));
};
export function addClient(name: string, redirects: string[], secret: boolean): { id: string; secret: string } {
  const id = newToken().slice(0, 20), s = secret ? newToken() : "";
  db.run("INSERT INTO clients VALUES (?, ?, ?, ?, ?)", id, name, s ? sha256(s) : null, redirects.join("\n"), Date.now());
  return { id, secret: s };
}
export const claimsOf = (u: Row, scope: string[]): Row => ({
  sub: String(u.id),
  ...(scope.includes("profile") ? { name: u.username, preferred_username: u.username, profile: absolute(url("member", u.id, u.username)), ...(u.avatar_at ? { picture: absolute(`/avatar/${u.id}?v=${u.avatar_at}`) } : {}) } : {}),
  ...(scope.includes("email") ? { email: u.email, email_verified: !!u.email_verified_at } : {}),
  ...(scope.includes("groups") ? { groups: db.all("SELECT g.name FROM groups g WHERE g.id = ?1 OR g.id IN (SELECT group_id FROM user_groups WHERE user_id = ?2) ORDER BY g.name", u.group_id, u.id).map((g) => g.name) } : {}),
});
export const grantOf = (userId: number, clientId: string): string[] => (db.value("SELECT scope FROM client_grants WHERE user_id = ? AND client_id = ?", userId, clientId) ?? "").split(" ").filter(Boolean);
export const grantsOf = (userId: number) => db.all("SELECT c.id, c.name, g.scope, g.created_at FROM client_grants g JOIN clients c ON c.id = g.client_id WHERE g.user_id = ? ORDER BY c.name", userId);
export function grant(userId: number, clientId: string, scope: string[]) {
  db.run("INSERT INTO client_grants VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET scope = excluded.scope, created_at = excluded.created_at", userId, clientId, scope.join(" "), Date.now());
}
export function revoke(userId: number, clientId: string) {
  for (const t of ["client_grants", "client_codes", "client_tokens"]) db.run(`DELETE FROM ${t} WHERE user_id = ? AND client_id = ?`, userId, clientId);
}
export function createCode(u: Row, r: { client: string; redirect: string; scope: string[]; nonce: string; challenge: string }): string {
  const code = newToken();
  db.run("DELETE FROM client_codes WHERE expires_at < ?", Date.now());
  db.run("INSERT INTO client_codes VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", sha256(code), r.client, u.id, r.redirect, r.scope.join(" "), r.nonce, r.challenge, u.session_at ?? Date.now(), Date.now() + 2 * MIN);
  return code;
}
/** Exchanges the code for tokens. Every code works once, whether or not the rest is right. */
export function redeem(clientId: string, secret: string, form: { code: string; redirect: string; verifier: string }, now = Date.now()): Row {
  const c = client(clientId);
  if (!c || (c.secret_hash && !timingSafeEqual(Buffer.from(sha256(secret)), Buffer.from(c.secret_hash)))) return { error: "invalid_client" };
  const k = db.get("DELETE FROM client_codes WHERE code_hash = ? AND client_id = ? RETURNING *", sha256(form.code), clientId);
  const u = k && db.get("SELECT * FROM users WHERE id = ? AND deleted_at IS NULL", k.user_id);
  if (!k || !u || isBanned(u) || k.expires_at < now || k.redirect !== form.redirect || (k.challenge ? s256(form.verifier) !== k.challenge : !c.secret_hash)) return { error: "invalid_grant" };
  const token = newToken(), scope = k.scope.split(" "), seconds = Math.floor(now / 1000);
  db.run("DELETE FROM client_tokens WHERE expires_at < ?", now);
  db.run("INSERT INTO client_tokens VALUES (?, ?, ?, ?, ?)", sha256(token), clientId, u.id, k.scope, now + HOUR);
  return { access_token: token, token_type: "Bearer", expires_in: HOUR / 1000, scope: k.scope,
    id_token: signToken({ iss: config.siteUrl, aud: clientId, iat: seconds, exp: seconds + HOUR / 1000, auth_time: Math.floor(k.auth_at / 1000), ...(k.nonce ? { nonce: k.nonce } : {}), ...claimsOf(u, scope) }) };
}
export function userinfo(token: string): Row | undefined {
  const t = db.get("SELECT * FROM client_tokens WHERE token_hash = ? AND expires_at > ?", sha256(token), Date.now()), u = t && db.get("SELECT * FROM users WHERE id = ? AND deleted_at IS NULL", t.user_id);
  return t && u && !isBanned(u) ? claimsOf(u, t.scope.split(" ")) : undefined;
}
