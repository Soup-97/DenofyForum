/**
 * Messages from the browser while the forum is closed (Web Push). They are sent without any content: the browser
 * wakes up and asks the forum itself what is new. So the push service only learns that there was something.
 */
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { Access } from "./access.ts";
import { config } from "./config.ts";
import { db } from "./db.ts";
import { unreadConversations, unreadNotices } from "./forum.ts";
import { news } from "./live.ts";
import { saveSettings, settings } from "./settings.ts";

/** Members choose the address, so only the services of the known browsers are allowed. */
const SERVICES = /^https:\/\/(?:fcm\.googleapis\.com|(?:[\w-]+\.)*push\.services\.mozilla\.com|(?:[\w-]+\.)*notify\.windows\.com|(?:[\w-]+\.)*push\.apple\.com)\//;
export const allowed = (endpoint: string) => endpoint.length < 1000 && SERVICES.test(endpoint);
const MAX_DEVICES = 10;

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");
function keys(): { public: string; jwk: Record<string, string> } {
  if (!settings().pushKey) saveSettings({ pushKey: JSON.stringify(generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" })) });
  const jwk = JSON.parse(settings().pushKey);
  return { jwk, public: b64(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")])) };
}
export const publicKey = () => keys().public;

/** Proves to the push service that the message comes from this forum (RFC 8292). */
export function authorization(endpoint: string, now = Date.now()): string {
  const k = keys();
  const head = b64(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const sub = config.siteUrl.startsWith("https:") ? config.siteUrl : `mailto:${config.mailFrom || "forum@example.org"}`;
  const body = b64(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub }));
  const key = createPrivateKey({ key: k.jwk as any, format: "jwk" });
  return `vapid t=${head}.${body}.${b64(sign("sha256", Buffer.from(`${head}.${body}`), { key, dsaEncoding: "ieee-p1363" }))}, k=${k.public}`;
}

export function addDevice(userId: number, endpoint: string, device: string) {
  db.run("INSERT INTO push_devices (user_id, endpoint, device, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, device = excluded.device", userId, endpoint, device, Date.now());
  db.run("DELETE FROM push_devices WHERE user_id = ?1 AND id NOT IN (SELECT id FROM push_devices WHERE user_id = ?1 ORDER BY id DESC LIMIT ?2)", userId, MAX_DEVICES);
}
export const devices = (userId: number) => db.all("SELECT * FROM push_devices WHERE user_id = ? ORDER BY id DESC", userId);
export const removeDevice = (userId: number, endpoint: string) => db.run("DELETE FROM push_devices WHERE user_id = ? AND endpoint = ?", userId, endpoint);

export type Send = (endpoint: string, headers: Record<string, string>) => Promise<number>;
const send: Send = async (endpoint, headers) => (await fetch(endpoint, { method: "POST", headers, redirect: "error", signal: AbortSignal.timeout(10_000) })).status;

const DELAY = 15_000, PAUSE = 60_000;
const lastSent = new Map<number, number>();
/** Whoever sees it on the open page in the meantime isn't disturbed. At most one message a minute per person. */
export async function pushDue(now = Date.now(), via: Send = send) {
  for (const [userId, since] of [...news]) {
    if (now - since < DELAY || now - (lastSent.get(userId) ?? 0) < PAUSE) continue;
    news.delete(userId);
    const list = devices(userId), user = list.length && db.get("SELECT * FROM users WHERE id = ? AND deleted_at IS NULL", userId);
    if (!user || unreadNotices(new Access(user)) + unreadConversations(userId) === 0) continue;
    lastSent.set(userId, now);
    await Promise.all(list.map(async (d) => {
      try {
        const status = await via(d.endpoint, { Authorization: authorization(d.endpoint), TTL: "86400", Urgency: "normal", "Content-Length": "0" });
        if (status === 404 || status === 410) db.run("DELETE FROM push_devices WHERE id = ?", d.id); // unsubscribed in the browser
      } catch { /* the message stays on the forum */ }
    }));
  }
  if (lastSent.size > 5000) for (const [id, t] of lastSent) if (now - t > PAUSE) lastSent.delete(id);
}
