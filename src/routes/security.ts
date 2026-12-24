/** Second login step, two-factor settings and devices. */
import { tr } from "../i18n.ts";
import { get, post, notFound, safePath, type Ctx } from "../http.ts";
import { html, raw } from "../html.ts";
import { db } from "../db.ts";
import { endSession, isBanned, sessionId } from "../auth.ts";
import { settings } from "../settings.ts";
import { qrSvg } from "../qr.ts";
import { totpUri } from "../totp.ts";
import { begin, challenged, checkCode, codesLeft, disable, enable, endChallenge, newRecoveryCodes } from "../twofactor.ts";
import { sendNewCodes } from "../mails.ts";
import { plural } from "../util.ts";
import { field, layout, problem, when } from "../views/layout.ts";
import { signIn } from "./account.ts";
import { reauth, reauthFields } from "./reauth.ts";
import { connectSection, passkeySection } from "./connect.ts";

/* ---------- Login ---------- */

const codePage = (c: Ctx, error = "") => layout(c, { title: tr("Enter code"), narrow: true, body: html`<h1>Enter code</h1>${problem(error)}
  <form method="post" action="/login/code" class="panel form"><input type="hidden" name="next" value="${safePath(c.q("next"))}">
    ${field({ label: tr("Code from your authenticator app"), name: "code", hint: tr("No access to the app? Use one of your recovery codes instead."), attrs: 'required autofocus autocomplete="one-time-code"' })}
    <button class="btn">Log in</button></form>` });
get("/login/code", (c) => challenged(c.cookie("mfa")) ? c.html(codePage(c)) : c.redirect("/login"));
post("/login/code", async (c) => {
  const u = challenged(c.cookie("mfa"));
  if (!u || isBanned(u)) return c.redirect("/login", "That took too long. Please log in again.");
  const f = await c.form();
  const error = checkCode(u, f.str("code", 40));
  if (error) return c.html(codePage(c, error), 422);
  endChallenge(c.cookie("mfa"));
  c.setCookie("mfa", "", 0);
  signIn(c, u.id);
  const left = codesLeft(u.id);
  return c.redirect(safePath(f.str("next", 4000)), left < 3 ? tr`You have ${plural(left, "recovery code", "recovery codes")} left. Create new ones under Settings > Security.` : "");
});

/* ---------- Settings ---------- */

const securityPage = (c: Ctx, error = "") => {
  const u = c.need();
  const current = sessionId(c.cookie("sid"));
  const list = db.all("SELECT rowid id, * FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY used_at DESC", u.id, Date.now());
  return layout(c, { title: tr("Security"), narrow: true, body: html`<p><a href="/account">All settings</a></p><h1>Security</h1>${problem(error)}
    ${u.totp_at ? html`<section class="panel form"><h2>Two-factor login <span class="tag good">On</span></h2>
        <p>You need a code from your app when you log in. ${plural(codesLeft(u.id), "recovery code", "recovery codes")} left.</p>
        <details><summary>Create new recovery codes</summary><form method="post" action="/account/2fa/codes"><p>The old ones stop working.</p>${reauthFields(u, "codes")}<button class="btn">Create codes</button></form></details>
        <details><summary>Turn off or move to a new phone</summary><form method="post" action="/account/2fa/off"><p>To move to a new phone, turn it off here and set it up again.</p>${reauthFields(u, "off")}<button class="btn danger">Turn off</button></form></details></section>`
      : html`<form method="post" action="/account/2fa/start" class="panel form"><h2>Two-factor login <span class="tag">Off</span></h2>
        <p>Protects your account even if someone knows your password. You need an authenticator app on your phone, which shows a new code every 30 seconds.</p>
        ${reauthFields(u, "start")}<button class="btn">Set up</button></form>`}
    ${passkeySection(u)}${connectSection(u)}
    <section class="panel form"><h2>Where you're logged in</h2><ul class="devices">${list.map((s) => html`<li><p><b>${s.device || tr("Unknown device")}</b>${s.id === current && html` <span class="tag good">This device</span>`}
      <span class="hint">Last active: ${when(s.used_at || s.created_at)}</span></p>${s.id !== current && html`<form method="post" action="/account/sessions/${s.id}/end"><button class="btn quiet small">Log out</button></form>`}</li>`)}</ul>
      ${list.length > 1 && html`<form method="post" action="/account/sessions/end"><button class="btn quiet">Log out all other devices</button></form>`}
      <p class="hint">Something you don't recognise? Log it out and change your password.</p></section>` });
};
get("/account/security", (c) => c.html(securityPage(c)));

post("/account/2fa/start", async (c) => {
  const u = c.need();
  if (u.totp_at) return c.redirect("/account/security");
  const error = await reauth(u, await c.form());
  if (error) return c.html(securityPage(c, error), 422);
  begin(u.id);
  return c.redirect("/account/2fa");
});
const setupPage = (c: Ctx, error = "") => {
  const u = c.need();
  return layout(c, { title: tr("Set up two-factor login"), narrow: true, body: html`<h1>Set up two-factor login</h1>${problem(error)}
    <form method="post" action="/account/2fa/enable" class="panel form"><h2>1. Scan with your authenticator app</h2>
      ${raw(qrSvg(totpUri(settings().name, u.username, u.totp_secret)))}
      <p>Can't scan it? Enter this key by hand:<br><code class="key">${u.totp_secret.match(/.{4}/g).join(" ")}</code></p>
      <h2>2. Enter the code the app shows</h2>${field({ label: tr("Six-digit code"), name: "code", attrs: 'required inputmode="numeric" autocomplete="one-time-code"' })}
      <div class="row"><button class="btn">Turn on</button><a class="btn quiet" href="/account/security">Cancel</a></div></form>` });
};
get("/account/2fa", (c) => { const u = c.need(); return u.totp_secret && !u.totp_at ? c.html(setupPage(c)) : c.redirect("/account/security"); });

const codesPage = (c: Ctx, codes: string[]) => layout(c, { title: tr("Recovery codes"), narrow: true, body: html`<h1>Save your recovery codes</h1>
  <section class="panel form"><p>Each code replaces your phone once if you lose it. Print them or keep them in a password manager. <b>They are only shown now.</b></p>
    <pre class="codes">${codes.join("\n")}</pre><a class="btn" href="/account/security">I've saved them</a></section>` });
post("/account/2fa/enable", async (c) => {
  const u = c.need();
  if (!u.totp_secret || u.totp_at) return c.redirect("/account/security");
  const { codes, error } = enable(u, (await c.form()).str("code", 40));
  if (!codes) return c.html(setupPage(c, error), 422);
  // Whoever was logged in elsewhere never passed the second step
  db.run("DELETE FROM sessions WHERE user_id = ? AND rowid <> ?", u.id, sessionId(c.cookie("sid")));
  return c.html(codesPage(c, codes));
});
post("/account/2fa/codes", async (c) => {
  const u = c.need();
  if (!u.totp_at) throw notFound();
  const error = await reauth(u, await c.form());
  if (error) return c.html(securityPage(c, error), 422);
  sendNewCodes(u);
  return c.html(codesPage(c, newRecoveryCodes(u.id)));
});
post("/account/2fa/off", async (c) => {
  const u = c.need();
  if (!u.totp_at) throw notFound();
  const error = await reauth(u, await c.form());
  if (error) return c.html(securityPage(c, error), 422);
  disable(u);
  return c.redirect("/account/security", "Two-factor login is off.");
});

post("/account/sessions/:id/end", (c) => {
  const u = c.need();
  if (!db.run("DELETE FROM sessions WHERE rowid = ? AND user_id = ?", c.id, u.id).changes) throw notFound("This device is already logged out.");
  return c.redirect("/account/security", "The device is logged out.");
});
post("/account/sessions/end", (c) => {
  const u = c.need();
  db.run("DELETE FROM sessions WHERE user_id = ? AND rowid <> ?", u.id, sessionId(c.cookie("sid")));
  return c.redirect("/account/security", "All other devices are logged out.");
});
