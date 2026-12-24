/** Everything around email addresses and links that arrive by email. */
import { tr } from "../i18n.ts";
import { get, post, notFound, HttpError, type Ctx } from "../http.ts";
import { html } from "../html.ts";
import { mailEnabled } from "../config.ts";
import { db } from "../db.ts";
import { checkEmail, nameKey } from "../auth.ts";
import { checkMail } from "../rules.ts";
import { reauth } from "./reauth.ts";
import { HOUR, Limiter } from "../util.ts";
import { byMailToken, confirmation, confirmEmail, sendConfirmation, sendReset, unsubscribe } from "../mails.ts";
import { deliver } from "../mail.ts";
import { settings } from "../settings.ts";
import { field, layout, problem } from "../views/layout.ts";

const perAccount = new Limiter(3, HOUR);
const perIp = new Limiter(10, HOUR);

/* ---------- Forgotten password ---------- */

const forgotPage = (c: Ctx, error = "") => layout(c, { title: tr("Reset password"), narrow: true, body: html`<h1>Reset password</h1>${problem(error)}
  <form method="post" action="/forgot" class="panel form"><p>Enter your name or email address and we'll email you a link to choose a new password.</p>
    ${field({ label: tr("Name or email"), name: "name", attrs: 'required autocomplete="username"' })}<button class="btn">Send link</button></form>` });
get("/forgot", (c) => { if (!mailEnabled) throw notFound(); return c.html(forgotPage(c)); });
post("/forgot", async (c) => {
  if (!mailEnabled) throw notFound();
  const name = (await c.form()).str("name");
  if (perIp.blocked(c.net)) return c.html(forgotPage(c, "Too many requests from your connection. Try again in an hour."), 429);
  perIp.hit(c.net);
  const u = db.get("SELECT * FROM users WHERE (username_key = ? OR email = ?) AND deleted_at IS NULL", nameKey(name), name.toLowerCase());
  if (u && !perAccount.blocked(`reset:${u.id}`)) {
    perAccount.hit(`reset:${u.id}`);
    sendReset(u);
  }
  // The same answer either way, so nobody can find out who has an account.
  return c.redirect("/login", "If there is an account with these details, a link is on its way. Check your spam folder too.");
});

/* ---------- Confirming and changing the address ---------- */

const EXPIRED = "This link has expired or was already used.";
// The link opens a page with a button: mail scanners follow links, but don't submit forms.
get("/confirm/:token", (c) => {
  const u = confirmation(c.params.token);
  if (!u) throw notFound(EXPIRED);
  return c.html(layout(c, { title: tr("Confirm email"), narrow: true, body: html`<h1>Confirm email</h1>
    <form method="post" class="panel form"><p>Use <b>${u.new_email}</b> for the account <b>${u.username}</b>?</p><button class="btn">Confirm address</button></form>` }));
});
post("/confirm/:token", (c) => {
  const u = confirmation(c.params.token);
  if (!u) throw notFound(EXPIRED);
  const error = confirmEmail(u);
  if (error) throw new HttpError(409, error);
  return c.redirect(c.user ? "/" : "/login", "Thanks, your email address is confirmed.");
});
post("/account/confirm", (c) => {
  const u = c.need();
  if (!mailEnabled || u.email_verified_at) return c.redirect("/account");
  if (perAccount.blocked(`confirm:${u.id}`)) throw new HttpError(429, "We've already sent you several emails. Try again in an hour.");
  perAccount.hit(`confirm:${u.id}`);
  sendConfirmation(u);
  return c.redirect("/account", tr`We've sent a link to ${u.email}. Check your spam folder too.`);
});
post("/account/email", async (c) => {
  const u = c.need();
  const f = await c.form();
  const email = f.str("email").toLowerCase();
  if (email === u.email) return c.redirect("/account", "That is already your address.");
  const error = checkEmail(email) || checkMail(email) || await reauth(u, f);
  if (error) throw new HttpError(422, error);
  if (!mailEnabled) {
    db.run("UPDATE users SET email = ?, email_verified_at = NULL WHERE id = ?", email, u.id);
    return c.redirect("/account", "Email address changed.");
  }
  if (perAccount.blocked(`confirm:${u.id}`)) throw new HttpError(429, "We've already sent you several emails. Try again in an hour.");
  perAccount.hit(`confirm:${u.id}`);
  sendConfirmation(u, email);
  return c.redirect("/account", tr`We've sent a link to ${email}. The change takes effect once you confirm it.`);
});
post("/account/notifications", async (c) => {
  const u = c.need();
  const f = await c.form();
  const on = (k: string) => (f.has(k) ? 1 : 0);
  // The first weekly letter comes a week after somebody asked for it.
  db.run("UPDATE users SET mail_mentions = ?, mail_replies = ?, mail_messages = ?, mail_topics = ?, mail_weekly = ?, weekly_at = CASE WHEN mail_weekly = 0 THEN ? ELSE weekly_at END WHERE id = ?", on("mentions"), on("replies"), on("messages"), on("topics"), on("weekly"), Date.now(), u.id);
  return c.redirect("/account", "Email settings saved.");
});

/* ---------- Unsubscribing without logging in ---------- */

get("/unsubscribe/:token", (c) => {
  const u = byMailToken(c.params.token);
  if (!u) throw notFound(EXPIRED);
  return c.html(layout(c, { title: tr("Turn off emails"), narrow: true, body: html`<h1>Turn off emails</h1>
    <form method="post" class="panel form"><p>Stop sending notification emails to <b>${u.username}</b>? Emails about your password and address will still arrive.</p><button class="btn">Turn off emails</button></form>` }));
});
// Mail programs call this directly (RFC 8058), so it is exempt from the same-origin check. The token is the proof.
post("/unsubscribe/:token", (c) => {
  const u = byMailToken(c.params.token);
  if (!u) throw notFound(EXPIRED);
  unsubscribe(u.id);
  return c.redirect("/", "You won't get any more notification emails.");
}, { crossSite: true });

/* ---------- Admin ---------- */

post("/admin/test-mail", async (c) => {
  const u = c.needAdmin();
  if (!mailEnabled) throw notFound();
  try {
    await deliver({ to: u.email, subject: tr`Test email from ${settings().name}`, text: tr`Hello ${u.username},\n\nif you can read this, sending email works.\n` });
  } catch (e) { throw new HttpError(502, tr`Sending failed: ${e instanceof Error ? e.message : e}`); }
  return c.redirect("/admin", tr`Test email sent to ${u.email}.`);
});
