/** Outgoing mail: message format, queue and delivery. What the mails say is in mails.ts. */
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config, mailEnabled } from "./config.ts";
import { db } from "./db.ts";
import { logError } from "./errors.ts";
import { settings } from "./settings.ts";
import { SmtpError, smtpSend } from "./smtp.ts";
import { HOUR, MIN } from "./util.ts";

/** Wait after each failed attempt. After the last one the message is dropped. */
const RETRY = [MIN, 5 * MIN, 30 * MIN, 2 * HOUR, 12 * HOUR];

/** Encodes header text unless it is plain ASCII. `special` characters would have a meaning in this header. */
const word = (s: string, special = /=\?/) => /^[\x20-\x7e]{0,200}$/.test(s) && !special.test(s) ? s
  : s.match(/[\s\S]{1,12}/gu)!.map((part) => `=?UTF-8?B?${Buffer.from(part).toString("base64")}?=`).join("\r\n ");

export interface Mail { to: string; subject: string; text: string; unsubscribe?: string }

export function format(m: Mail): string {
  const clean = (s: string) => s.replace(/[\r\n]+/g, " ");
  return [
    `From: ${word(clean(settings().name), /[^\w -]/)} <${config.mailFrom}>`,
    `To: <${clean(m.to)}>`,
    `Subject: ${word(clean(m.subject))}`,
    `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${randomUUID()}@${config.mailFrom.split("@")[1]}>`,
    "Auto-Submitted: auto-generated",
    ...(m.unsubscribe ? [`List-Unsubscribe: <${m.unsubscribe}>`, "List-Unsubscribe-Post: List-Unsubscribe=One-Click"] : []),
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(m.text).toString("base64").replace(/.{76}(?=.)/g, "$&\r\n"),
  ].join("\r\n");
}

export async function deliver(m: Mail): Promise<void> {
  const message = format(m);
  if (config.smtpUrl) return smtpSend(new URL(config.smtpUrl), config.mailFrom, m.to, message);
  if (!config.mailDir) throw new SmtpError("Email is not set up.", true);
  mkdirSync(config.mailDir, { recursive: true });
  writeFileSync(join(config.mailDir, `${Date.now()}-${randomUUID().slice(0, 8)}.eml`), message);
}

let started = false;
/** Queues a message; it survives restarts. Does nothing when email is not set up. */
export function enqueue(userId: number | null, m: Mail) {
  if (!mailEnabled) return;
  db.run("INSERT INTO mail_queue (user_id, recipient, subject, body, unsubscribe, next_at) VALUES (?, ?, ?, ?, ?, ?)",
    userId, m.to, m.subject, m.text, m.unsubscribe ?? "", Date.now());
  if (started) setImmediate(() => void flush());
}

let busy = false;
export async function flush(now = () => Date.now()): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    for (;;) {
      const q = db.get("SELECT * FROM mail_queue WHERE next_at <= ? ORDER BY id LIMIT 1", now());
      if (!q) return;
      const wait = RETRY[q.attempts];
      // Reschedule before sending, so a crash can't cause a rapid resend loop.
      db.run("UPDATE mail_queue SET attempts = attempts + 1, next_at = ? WHERE id = ?", now() + (wait ?? HOUR), q.id);
      try {
        await deliver({ to: q.recipient, subject: q.subject, text: q.body, unsubscribe: q.unsubscribe || undefined });
        db.run("DELETE FROM mail_queue WHERE id = ?", q.id);
      } catch (e) {
        const drop = !wait || (e instanceof SmtpError && e.permanent);
        if (drop) db.run("DELETE FROM mail_queue WHERE id = ?", q.id);
        // The answer of a mail server can contain the address, which is no business of the error log.
        logError(`Email${drop ? ", gave up" : ", will retry"}`, String(e instanceof Error ? e.message : e).replace(/[^\s<>]+@[^\s<>]+/g, "(address)"));
      }
    }
  } finally { busy = false; }
}

export function startMailer(everyRound: () => void) {
  if (!mailEnabled) return;
  started = true;
  const round = () => {
    try { everyRound(); } catch (e) { logError("Mailer", e); }
    void flush().catch((e) => logError("Mailer", e));
  };
  round();
  setInterval(round, 30_000).unref();
}
