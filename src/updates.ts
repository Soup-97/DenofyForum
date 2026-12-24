/** New versions: looking for them, asking for one to be installed, and how that went. Installing itself is the work of server/update.ts, which runs as root. */
import { closeSync, constants, openSync, readFileSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import { alert } from "./community.ts";
import { config, VERSION } from "./config.ts";
import { db } from "./db.ts";
import { logError } from "./errors.ts";
import { download } from "./fetch.ts";
import { tr } from "./i18n.ts";
import { compare, isVersion, newest, parseManifest, Refusal, type Manifest } from "./release.ts";
import { saveSettings, settings } from "./settings.ts";
import { REASONS, STEPS, type Reason, type Step } from "./update-texts.ts";
import { DAY, HOUR, MIN } from "./util.ts";

export const signed = () => config.releaseKeys.length > 0;
/** The newest version if it is newer than this one. */
export function available(): Manifest | undefined {
  const s = settings();
  if (!s.updateFound || !signed()) return undefined;
  try { const m = parseManifest(s.updateFound); return compare(m.version, VERSION) > 0 ? m : undefined; } catch { return undefined; }
}
const get = async (address: string, o?: { max?: number }): Promise<Buffer> => {
  let r;
  try { r = await download(address, o); } catch (e) { throw new Refusal("network", (e as Error).message); }
  if (r.status === 404 && address.includes("/latest/")) throw new Refusal("none");
  if (r.status !== 200) throw new Refusal("network", String(r.status));
  return r.body;
};
/** Asks the server with the releases. Returns why that didn't work, or an empty string. */
export async function look(): Promise<Reason | ""> {
  try {
    const m = await newest(config.releasesUrl, config.releaseKeys, get);
    saveSettings({ updateFound: JSON.stringify({ format: 1, name: "denofy", ...m }), updateAt: String(Date.now()), updateError: "" });
    return "";
  } catch (e) {
    const why: Reason = e instanceof Refusal ? e.code : "other";
    if (why === "other" || why === "signature") logError("Looking for a new version", e);
    saveSettings({ updateAt: String(Date.now()), updateError: why });
    return why;
  }
}
/** Once a day, if the administrators want that, and administrators hear of every version once. */
export async function daily(now = Date.now()): Promise<boolean> {
  const s = settings();
  if (s.updateCheck !== "1" || !signed() || now - Number(s.updateAt) < (s.updateError ? 6 * HOUR : DAY)) return false;
  await look();
  const m = available();
  if (m && settings().updateTold !== m.version) {
    saveSettings({ updateTold: m.version });
    for (const u of db.all("SELECT u.id FROM users u JOIN groups g ON g.id = u.group_id WHERE g.is_admin = 1 AND u.deleted_at IS NULL"))
      alert(u.id, () => m.security ? tr`Denofy ${m.version} closes security holes. Update soon.` : tr`Denofy ${m.version} is available`, "/admin/system#update");
  }
  return true;
}

/* ---------- Installing ---------- */

export interface Progress { state: "running" | "done" | "newest" | "failed"; step?: Step; from: string; to: string; at: number; ended?: number; reason?: Reason; backup: string }
const read = (name: string): string => { try { return statSync(join(config.updateDir, name)).size < 1_000_000 ? readFileSync(join(config.updateDir, name), "utf8") : ""; } catch { return ""; } };
/** How the last update went, or how far this one is. Written by the updater. */
export function progress(): Progress | undefined {
  if (!config.updateDir) return undefined;
  try {
    const x = JSON.parse(read("status.json")), known = (o: object, k: unknown) => typeof k === "string" && Object.hasOwn(o, k);
    if (!["running", "done", "newest", "failed"].includes(x.state) || !isVersion(x.from)) return undefined;
    return { state: x.state, from: x.from, to: isVersion(x.to) ? x.to : "", at: Number(x.at) || 0, ended: Number(x.ended) || undefined, backup: String(x.backup ?? ""), step: known(STEPS, x.step) ? x.step : undefined, reason: known(REASONS, x.reason) ? x.reason : undefined };
  } catch { return undefined; }
}
export const updateLog = () => read("log").trim().split("\n").slice(-200).join("\n");
const request = () => join(config.updateDir, "inbox", "request");
/** Since when a request is waiting for the updater, or 0. */
export const requestedAt = (): number => { if (!config.updateDir) return 0; try { return statSync(request()).mtimeMs; } catch { return 0; } };
/** Something is happening or about to. After an hour, the updater can't be working any more. */
export function busy(): boolean {
  const p = progress(), asked = requestedAt();
  return (asked > 0 && Date.now() - asked < 2 * MIN) || (p?.state === "running" && Date.now() - p.at < HOUR);
}
/** All the forum can do: leave a file. The updater reads nothing in it and finds the newest version itself. */
export function askForUpdate() {
  const f = openSync(request(), constants.O_CREAT | constants.O_TRUNC | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  try { writeSync(f, new Date().toISOString()); } finally { closeSync(f); }
}
