/** The mails the forum sends, and when. */
import { inLanguage, tr } from "./i18n.ts";
import { Access } from "./access.ts";
import { createReset } from "./auth.ts";
import { config, mailEnabled } from "./config.ts";
import { db, type Row } from "./db.ts";
import { highlights, unreadNoticesToMail } from "./forum.ts";
import { enqueue } from "./mail.ts";
import { MAILS, wants } from "./notices.ts";
import { languageOf, settings } from "./settings.ts";
import { DAY, MIN, newToken, plural, sha256, shortDate } from "./util.ts";

const link = (path: string) => config.siteUrl + path;
const letter = (u: Row, ...parts: string[]) => [tr`Hello ${u.username},`, ...parts, settings().name + "\n" + link("/")].join("\n\n") + "\n";

/** Sends a confirmation link to `email`. The address only becomes active once the link is used. */
export const sendConfirmation = (u: Row, email: string = u.email) => inLanguage(languageOf(u), () => {
  if (!mailEnabled) return;
  const token = newToken();
  db.tx(() => {
    db.run("DELETE FROM email_tokens WHERE user_id = ? OR expires_at < ?", u.id, Date.now());
    db.run("INSERT INTO email_tokens VALUES (?, ?, ?, ?)", sha256(token), u.id, email, Date.now() + 2 * DAY);
  });
  enqueue(u.id, {
    to: email, subject: tr`Confirm your email address for ${settings().name}`,
    text: letter(u, tr("please confirm that this is your email address:"), link(`/confirm/${token}`),
      tr("The link is valid for 48 hours. If you didn't sign up or change your address, you can ignore this email.")),
  });
});
export const confirmation = (token: string) =>
  db.get("SELECT t.email new_email, u.* FROM email_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ? AND t.expires_at > ? AND u.deleted_at IS NULL", sha256(token), Date.now());

export function confirmEmail(u: Row): string {
  return db.tx(() => {
    if (db.get("SELECT 1 FROM users WHERE email = ? AND id <> ?", u.new_email, u.id)) return "This address now belongs to another account.";
    db.run("UPDATE users SET email = ?, email_verified_at = ? WHERE id = ?", u.new_email, Date.now(), u.id);
    db.run("DELETE FROM email_tokens WHERE user_id = ?", u.id);
    if (u.new_email !== u.email) {
      db.run("DELETE FROM password_resets WHERE user_id = ?", u.id); // reset links sent to the old address must stop working
      if (u.email_verified_at) enqueue(u.id, {
        to: u.email, subject: tr`Your email address for ${settings().name} was changed`,
        text: letter(u, tr("the email address of your account was changed. This address will no longer receive any mail from us."), tr("If this wasn't you, contact the administrators of the forum right away.")),
      });
    }
    return "";
  });
}

export const sendReset = (u: Row) => inLanguage(languageOf(u), () => {
  if (!mailEnabled) return;
  enqueue(u.id, {
    to: u.email, subject: tr`Reset your password for ${settings().name}`,
    text: letter(u, tr("someone asked to reset the password of your account. Choose a new one here:"), link(`/reset/${createReset(u.id)}`),
      tr("The link is valid for 24 hours and works once. If this wasn't you, ignore this email. Your password stays the same.")),
  });
});
export const sendPasswordChanged = (u: Row) => inLanguage(languageOf(u), () => {
  if (!u.email_verified_at) return;
  enqueue(u.id, {
    to: u.email, subject: tr`Your password for ${settings().name} was changed`,
    text: letter(u, tr("the password of your account was just changed. All other devices have been logged out."), tr("If this wasn't you, reset your password now:"), link("/forgot")),
  });
});

/** Mails about the account's safety. Only ever sent to a confirmed address. */
function alert(u: Row, subject: string, ...parts: string[]) {
  if (u.email_verified_at && !u.deleted_at) enqueue(u.id, { to: u.email, subject, text: letter(u, ...parts) });
}
const NOT_YOU = () => [tr("If this wasn't you, reset your password now:"), link("/forgot")];
export const sendNewDevice = (u: Row, device: string) => inLanguage(languageOf(u), () => alert(u, tr`New login to ${settings().name}`,
  tr`someone just logged in to your account from a device we haven't seen before${device ? ` (${device})` : ""}.`, tr("If this was you, there is nothing to do."), ...NOT_YOU()));
export const sendTwoFactor = (u: Row, on: boolean) => inLanguage(languageOf(u), () => alert(u, on ? tr("Two-factor login turned on") : tr("Two-factor login turned off"),
  on ? tr("two-factor login was just turned on for your account.") : tr("two-factor login was just turned off for your account."), ...NOT_YOU()));
export const sendRecoveryUsed = (u: Row, left: number) => inLanguage(languageOf(u), () => alert(u, "A recovery code was used",
  tr`a recovery code for your account was just used. ${plural(left, "code is", "codes are")} left.`, ...NOT_YOU()));
export const sendNewCodes = (u: Row) => inLanguage(languageOf(u), () => alert(u, tr("New recovery codes"), tr("new recovery codes were created for your account. The old ones no longer work."), ...NOT_YOU()));
export const sendNewLogin = (u: Row, what: string) => inLanguage(languageOf(u), () => alert(u, tr("New way to log in"), tr`you can now log in to your account with ${what}.`, ...NOT_YOU()));
export const sendNewKey = (u: Row, name: string) => inLanguage(languageOf(u), () => alert(u, tr("New API key"), tr`an API key named “${name}” was created for your account. Programs can use the forum in your name with it.`, ...NOT_YOU()));
export const sendNameChanged = (u: Row, before: string, byTeam: boolean) => inLanguage(languageOf(u), () => alert(u, tr("Your name was changed"),
  byTeam ? tr`the administrators changed your name from ${before} to ${u.username}. Log in with the new name from now on.` : tr`your name was changed from ${before} to ${u.username}.`, ...(byTeam ? [tr("If you have questions, answer through the contact form:"), link("/contact")] : NOT_YOU())));
export const sendTooManyCodes = (u: Row) => inLanguage(languageOf(u), () => alert(u, tr("Failed logins to your account"),
  tr("someone entered your correct password but several wrong codes. Your account is still protected."), ...NOT_YOU()));

/* ---------- Decisions by the moderators ---------- */

export const sendDecision = (u: Row, d: Row, what: string) => inLanguage(languageOf(u), () => alert(u, what,
  `${what.charAt(0).toLowerCase()}${what.slice(1)}.`, tr`Reason: ${d.reason}`, tr`Details, and how to object:\n${link(`/objection/${d.token}`)}`));
export const sendAnswer = (u: Row, d: Row, accepted: boolean, text: string) => inLanguage(languageOf(u), () => alert(u, tr("Answer to your objection"),
  accepted ? tr("your objection was accepted and the decision withdrawn.") : tr("we looked at your objection. The decision stands."), text, link(`/objection/${d.token}`)));

/* ---------- Contact form and reports without an account ---------- */

// These go to addresses nobody has confirmed, so they never contain text the sender chose.
const reply = (x: Row, subject: string, ...parts: string[]) => {
  if (x.email) enqueue(x.user_id, { to: x.email, subject, text: [tr("Hello,"), ...parts, settings().name + "\n" + link("/")].join("\n\n") + "\n" });
};
export const sendCaseReceipt = (x: Row) => inLanguage(languageOf(x.user_id ? db.get("SELECT language FROM users WHERE id = ?", x.user_id) : undefined), () => reply(x, tr`We received your report to ${settings().name}`,
  tr("we received your report of illegal content. A person will look at it. You can see the state of things and our answer here:"), link(`/case/${x.token}`), tr("If you didn't send a report, you can ignore this email.")));
export const sendCaseAnswer = (x: Row, outcome: string, text: string) => inLanguage(languageOf(x.user_id ? db.get("SELECT language FROM users WHERE id = ?", x.user_id) : undefined), () => reply(x, tr`Answer from ${settings().name}`,
  ...(outcome === "removed" ? [tr("we looked at your report. The content was removed.")] : outcome === "kept" ? [tr("we looked at your report. The content was not removed.")] : []), text,
  ...(x.kind === "illegal" ? [tr`A person made this decision. If you disagree, write to us: ${link("/contact")}\nYou can also take the matter to an authority or a court.`] : []), (x.kind === "illegal" ? tr("Your report") : tr("Your message")) + `: ${link(`/case/${x.token}`)}`));
/** Tells the administrators that somebody is waiting. */
export const sendCaseWaiting = (x: Row) => {
  for (const u of db.all("SELECT u.* FROM users u JOIN groups g ON g.id = u.group_id WHERE g.is_admin = 1 AND u.deleted_at IS NULL")) {
    inLanguage(languageOf(u), () => alert(u, x.kind === "illegal" ? tr("Report of illegal content") : tr("New message through the contact form"), x.kind === "illegal"
      ? tr("someone reported illegal content on the forum. Please look at it soon.") : tr("someone sent a message through the contact form."), link("/mod")));
  }
};

/* ---------- Notifications ---------- */

/** Gives people a chance to see it on the site first, and bundles what arrives together. */
const DELAY = 2 * MIN;
export const LINE: Record<string, (who: string, title: string) => string> = {
  topic: (who, title) => tr`${who} started the topic ${title}`, mention: (who, title) => tr`${who} mentioned you in ${title}`,
  reply: (who, title) => tr`${who} replied in ${title}`, reaction: (who, title) => tr`${who} reacted to your post in ${title}`, solution: (who, title) => tr`${who} marked your reply as the solution in ${title}`,
};

/** One notification in words. A reply that brings a new version says so. */
export const lineOf = (n: Row): string => n.version ? tr`${n.username} published version ${n.version} of ${n.title}` : LINE[n.type](n.username, n.title);

function unsubscribeLink(u: Row): string {
  let token: string = u.mail_token;
  if (!token) {
    token = newToken();
    db.run("UPDATE users SET mail_token = ? WHERE id = ?", token, u.id);
  }
  return link(`/unsubscribe/${token}`);
}

/** One mail per person with everything unread that hasn't been mailed yet. */
export function queueDigests(now = Date.now()) {
  if (!mailEnabled) return;
  const from = now - DAY, until = now - DELAY;
  const users = db.all(
    `SELECT * FROM users u WHERE email_verified_at IS NOT NULL AND deleted_at IS NULL
       AND (banned_at IS NULL OR banned_until <= ?1) AND (${MAILS.filter((m) => m !== "mail_weekly").join(" + ")}) > 0 AND (
       EXISTS (SELECT 1 FROM notifications n WHERE n.user_id = u.id AND n.read_at IS NULL AND n.mailed_at IS NULL AND n.created_at BETWEEN ?2 AND ?3)
       OR EXISTS (SELECT 1 FROM alerts a WHERE a.user_id = u.id AND a.read_at IS NULL AND a.mailed_at IS NULL AND a.created_at BETWEEN ?2 AND ?3)
       OR EXISTS (SELECT 1 FROM conversation_members m JOIN messages x ON x.conversation_id = m.conversation_id
         WHERE m.user_id = u.id AND x.id > m.last_read_id AND m.mailed_id <= m.last_read_id AND x.created_at BETWEEN ?2 AND ?3))`, now, from, until);
  for (const u of users) inLanguage(languageOf(u), () => db.tx(() => {
    const notices = unreadNoticesToMail(new Access(u), from, until).filter((n) => wants(u, "mail", n.type));
    const messages = wants(u, "mail", "message") ? db.all(
      `SELECT c.id, c.title, c.last_message_id, (SELECT username FROM users WHERE id = x.user_id) username
       FROM conversation_members m JOIN conversations c ON c.id = m.conversation_id JOIN messages x ON x.id = c.last_message_id
       WHERE m.user_id = ? AND x.id > m.last_read_id AND m.mailed_id <= m.last_read_id AND x.created_at BETWEEN ? AND ?`, u.id, from, until) : [];
    const alerts = db.all("SELECT * FROM alerts WHERE user_id = ? AND read_at IS NULL AND mailed_at IS NULL AND created_at BETWEEN ? AND ? ORDER BY id", u.id, from, until).filter((a) => wants(u, "mail", a.kind));
    db.run("UPDATE alerts SET mailed_at = ? WHERE user_id = ? AND mailed_at IS NULL AND created_at <= ?", now, u.id, until);
    db.run("UPDATE notifications SET mailed_at = ? WHERE user_id = ? AND mailed_at IS NULL AND created_at <= ?", now, u.id, until);
    for (const m of messages) db.run("UPDATE conversation_members SET mailed_id = ? WHERE conversation_id = ? AND user_id = ?", m.last_message_id, m.id, u.id);

    // Only who and where. The text itself stays on the forum.
    const items = [
      ...alerts.map((a) => [a.text, link(a.link)]),
      ...messages.map((m) => [tr`${m.username} sent you a message: ${m.title}`, link(`/messages/${m.id}`)]),
      ...notices.map((n) => [lineOf(n), link(`/post/${n.post_id}`)]),
    ];
    if (!items.length) return;
    const unsubscribe = unsubscribeLink(u);
    enqueue(u.id, {
      to: u.email, unsubscribe,
      subject: items.length === 1 ? items[0][0] : `${plural(items.length, "new notification", "new notifications")} on ${settings().name}`,
      text: letter(u, ...items.slice(0, 20).map((i) => i.join("\n")), ...(items.length > 20 ? [tr`and ${items.length - 20} more: ${link("/notifications")}`] : []),
        tr`Choose which emails you get: ${link("/account/notifications")}\nTurn them all off: ${unsubscribe}`),
    });
  }));
}
/** Once a week, what moved others. Only for those who asked for it, and only when there is something to tell. */
export function queueWeekly(now = Date.now()) {
  if (!mailEnabled) return;
  for (const u of db.all(`SELECT * FROM users WHERE mail_weekly = 1 AND weekly_at <= ? AND email_verified_at IS NOT NULL AND deleted_at IS NULL AND (banned_at IS NULL OR banned_until <= ?) LIMIT 100`, now - 7 * DAY, now)) {
    db.run("UPDATE users SET weekly_at = ? WHERE id = ?", now, u.id);
    const list = highlights(new Access(u), 7, 8);
    if (!list.length) continue;
    const unsubscribe = unsubscribeLink(u);
    inLanguage(languageOf(u), () => enqueue(u.id, {
      to: u.email, unsubscribe, subject: tr`This week on ${settings().name}`,
      text: letter(u, tr("these topics moved people this week:"), ...list.map((t) => `${t.title}\n${t.forum_title}, ${plural(t.reply_count, "reply", "replies")}\n${link(`/topic/${t.id}`)}`),
        tr`Choose which emails you get: ${link("/account/notifications")}\nTurn them all off: ${unsubscribe}`),
    }));
  }
}
export const byMailToken = (token: string) => token.length > 20 ? db.get("SELECT * FROM users WHERE mail_token = ? AND deleted_at IS NULL", token) : undefined;
export const unsubscribe = (userId: number) => db.run(`UPDATE users SET ${MAILS.map((m) => `${m} = 0`).join(", ")}, news_at = NULL WHERE id = ?`, userId);
/** What administrators write to many members. News can be turned off with one click, notices about the forum itself can't. */
export function sendMailing(u: Row, title: string, text: string, news: boolean) {
  const stop = news ? `${unsubscribeLink(u)}/news` : "";
  inLanguage(languageOf(u), () => enqueue(u.id, { to: u.email, subject: title, ...(stop ? { unsubscribe: stop } : {}), text: letter(u, text) + "\n" + (news
    ? tr`You get this because you agreed to news by email${u.news_at ? tr` on ${shortDate(u.news_at)}` : ""}. Unsubscribe: ${stop}`
    : tr`You get this because you have an account on ${settings().name}. It is about the forum itself, not advertising.`) + "\n" }));
}
