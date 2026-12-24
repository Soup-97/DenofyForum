/**
 * Optional question to the database of stopforumspam.com at sign-up. Off by default, because the address of the
 * visitor's connection and a hash of the email address leave the server. If the service doesn't answer, sign-up goes on.
 */
import { createHash } from "node:crypto";
import { publicAddress } from "./fetch.ts";
import { settings } from "./settings.ts";

export const API = { url: "https://api.stopforumspam.org/api" };
const SURE = 75;

export async function knownSpammer(ip: string, email: string): Promise<boolean> {
  if (settings().spamDb === "0") return false;
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1] ?? ip;
  const q = new URLSearchParams({ json: "1", confidence: "1", emailhash: createHash("md5").update(email.trim().toLowerCase()).digest("hex") });
  if (publicAddress(v4)) q.set("ip", v4);
  try {
    const r = await fetch(`${API.url}?${q}`, { signal: AbortSignal.timeout(4000), headers: { "User-Agent": "Denofy" }, redirect: "error" });
    if (!r.ok) return false;
    const d = await r.json() as Record<string, { appears?: number; confidence?: number } | undefined>;
    return [d.ip, d.emailhash].some((x) => Number(x?.appears) === 1 && Number(x?.confidence ?? 0) >= SURE);
  } catch { return false; }
}
