import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RELEASE_KEYS } from "./release-key.ts";
import { RELEASES_URL } from "./release.ts";

const env = process.env;
export const VERSION: string = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

export const config = {
  port: Number(env.PORT ?? 8000),
  /** Local only by default. Set this deliberately when running behind a proxy. */
  host: env.HOST ?? "127.0.0.1",
  dbPath: env.FORUM_DB ?? fileURLToPath(new URL("../data/forum.db", import.meta.url)),
  publicDir: fileURLToPath(new URL("../public/", import.meta.url)),
  extensionsDir: env.FORUM_EXTENSIONS ?? fileURLToPath(new URL("../extensions/", import.meta.url)),
  /** Public address, e.g. https://forum.example.org. Enables secure cookies. */
  baseUrl: env.BASE_URL ?? "",
  /** smtp://user:password@host:587 (STARTTLS) or smtps://user:password@host:465 */
  smtpUrl: env.SMTP_URL ?? "",
  mailFrom: env.MAIL_FROM ?? "forum@localhost",
  /** For development: write mails to this folder as .eml files instead of sending them. */
  mailDir: env.MAIL_DIR ?? "",
  /** Only enable if your own proxy really sets X-Forwarded-For. */
  trustProxy: env.TRUST_PROXY === "1",
  /** Where daily backups go. "off" turns them off. */
  backupDir: env.BACKUP_DIR ?? "",
  /** Uploaded files. */
  filesDir: env.FILES_DIR ?? "",
  /** Webhooks and login services may be on the operator's own network, e.g. a local Keycloak. */
  privateNetwork: env.PRIVATE_NETWORK === "1",
  /** Pages a visitor without an account may open per minute. 0 = no limit. */
  guestLimit: Number(env.GUEST_LIMIT ?? 120),
  /** Start without extensions, themes and own CSS, to repair a forum that no longer works. */
  safeMode: env.SAFE_MODE === "1",
  themesDir: env.FORUM_THEMES ?? fileURLToPath(new URL("../themes/", import.meta.url)),
  /** Your own extensions, themes and languages, in folders of these names. Unlike the ones above, an update never touches it. */
  ownDir: env.FORUM_OWN ?? fileURLToPath(new URL("../own", import.meta.url)),
  /** Set by install.sh: where the forum asks for an update and reads how it went, see server/update.ts. */
  updateDir: env.UPDATE_DIR ?? "",
  /** For those who make releases of their own, see docs/RELEASING.md. */
  releasesUrl: (env.RELEASES_URL || RELEASES_URL).replace(/\/+$/, ""),
  releaseKeys: env.RELEASE_KEY ? [env.RELEASE_KEY] : RELEASE_KEYS,
  production: env.NODE_ENV === "production",
  postsPerPage: 20,
  topicsPerPage: 25,
  maxPostLength: 20_000,
  /** Base of all links in emails. Never taken from the request, where it could be forged. */
  siteUrl: "",
};
if (config.backupDir === "off" || config.dbPath === ":memory:") config.backupDir = "";
else config.backupDir ||= join(dirname(config.dbPath), "backups");
config.filesDir ||= config.dbPath === ":memory:" ? mkdtempSync(join(tmpdir(), "denofy-files-")) : join(dirname(config.dbPath), "files");
config.siteUrl = config.baseUrl.replace(/\/+$/, "") || `http://localhost:${config.port}`;

/** Without a mail server the forum works as before, just without email features. */
export const mailEnabled = !!(config.smtpUrl || config.mailDir);
if (config.smtpUrl) {
  if (!/^smtps?:$/.test(new URL(config.smtpUrl).protocol)) throw new Error("SMTP_URL must start with smtp:// or smtps://.");
  if (!config.baseUrl || !env.MAIL_FROM) throw new Error("SMTP_URL also needs BASE_URL (for links in emails) and MAIL_FROM (the sender address).");
}
if (!/^[^\s<>@]+@[^\s<>@]+$/.test(config.mailFrom)) throw new Error("MAIL_FROM must be a plain address such as forum@example.org.");
