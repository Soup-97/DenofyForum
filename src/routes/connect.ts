/** Passkeys, logging in with other accounts, and logging in elsewhere with an account of this forum. */
import { counted, language, tr } from "../i18n.ts";
import { get, HttpError, notFound, post, safePath, type Ctx, type Res } from "../http.ts";
import { html, raw } from "../html.ts";
import { checkAccount, confirmAdmin, createUser, isBanned, signups } from "../auth.ts";
import { config } from "../config.ts";
import { db, type Row } from "../db.ts";
import { logError } from "../errors.ts";
import { logAction } from "../forum.ts";
import { emit } from "../hooks.ts";
import { sendConfirmation, sendNewLogin } from "../mails.ts";
import * as O from "../oidc.ts";
import { agree, rulesPublished } from "../pages.ts";
import * as K from "../passkeys.ts";
import { checkSignup } from "../rules.ts";
import { settings } from "../settings.ts";
import { knownSpammer } from "../spamcheck.ts";
import { startChallenge } from "../twofactor.ts";
import { MIN, newToken, numericDate } from "../util.ts";
import { field, layout, problem, select, when } from "../views/layout.ts";
import { signIn } from "./account.ts";
import { adminPage } from "./admin.ts";
import { offersNews, setNews } from "../mailings.ts";
import { newsBox } from "./mailings.ts";
import { reauth, reauthFields } from "./reauth.ts";

/** Leads to another site. A redirect after a form would be stopped by the rule that forms only go to this site. */
function leave(to: string, name: string): Res {
  return { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }, body: "<!doctype html>" + html`<html lang="${language()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>One moment</title><meta http-equiv="refresh" content="0;url=${to}"><link rel="stylesheet" href="/static/style.css"></head><body><main class="wrap narrow"><h1>One moment</h1><p><a class="btn" href="${to}">Continue to ${name}</a></p></main></body></html>`.s };
}
const banned = (u: Row) => tr`This account is banned${u.banned_until ? tr` until ${numericDate(u.banned_until)}` : ""}.${u.ban_reason ? tr` Reason: ${u.ban_reason}` : ""}`;
const info = (c: Ctx, title: string, text: string, status = 422) => c.html(layout(c, { title, narrow: true, body: html`<h1>${title}</h1><p>${text}</p><p><a class="btn" href="/login">Back to login</a></p>` }), status);

/* ---------- Passkeys ---------- */

export const passkeyButton = (next: string) => html`<div data-passkey hidden><button type="button" class="btn quiet" data-next="${next}">Log in with a passkey</button><p class="note bad" role="alert" hidden></p></div>`;
post("/login/passkey/start", (c) => c.json(K.request()));
post("/login/passkey", async (c) => {
  const f = await c.form(), { user, error } = K.check(f.str("id", 2000), f.str("client", 5000), f.str("auth", 5000), f.str("signature", 5000));
  if (!user || error) throw new HttpError(422, error ?? "This passkey doesn't work here.");
  if (isBanned(user)) throw new HttpError(403, banned(user));
  const token = signIn(c, user.id), to = safePath(f.str("next", 4000)); // the device has checked possession and person, so no further code is needed
  if (to.startsWith("/admin")) confirmAdmin(token);
  return c.json({ to });
});
export const passkeySection = (u: Row) => html`<section class="panel form"><h2>Passkeys</h2><p>Log in with your fingerprint, face or the PIN of your device. No password, no code, and nothing that somebody could trick you into typing elsewhere.</p>
  ${K.passkeysOf(u.id).length > 0 && html`<ul class="devices">${K.passkeysOf(u.id).map((p) => html`<li><p><b>${p.name}</b><span class="hint">Added ${when(p.created_at)}, ${p.used_at ? html`last used ${when(p.used_at)}` : tr("not used yet")}</span></p>
    <form method="post" action="/account/passkeys/${p.id}/delete" data-confirm="Delete the passkey “${p.name}”?"><button class="btn quiet small">Delete<span class="sr"> ${p.name}</span></button></form></li>`)}</ul>`}
  <details data-passkey-add hidden><summary>Add a passkey</summary><form method="post" action="/account/passkeys/start">${field({ label: tr("Name"), name: "name", id: "passkey-name", hint: tr("To recognise it, for example “My phone”."), attrs: 'required maxlength="40"' })}
    ${reauthFields(u, "passkey")}<button class="btn">Add</button><p class="note bad" role="alert" hidden></p></form></details>
  <noscript><p>Adding a passkey needs JavaScript.</p></noscript></section>`;
post("/account/passkeys/start", async (c) => {
  const u = c.need(), f = await c.form(), error = !f.str("name", 40) ? "Give it a name." : await reauth(u, f);
  if (error) throw new HttpError(422, error);
  return c.json(K.creation(u));
});
post("/account/passkeys", async (c) => {
  const u = c.need(), f = await c.form(), name = f.str("name", 40) || "Passkey";
  const error = K.add(u, name, f.str("client", 5000), f.str("attestation", 20_000));
  if (error) throw new HttpError(422, error);
  sendNewLogin(u, tr`a passkey named “${name}”`);
  c.redirect("", "Passkey added."); // only for the message
  return c.json({ to: "/account/security" });
});
post("/account/passkeys/:id/delete", (c) => {
  if (!db.run("DELETE FROM passkeys WHERE id = ? AND user_id = ?", c.id, c.need().id).changes) throw notFound();
  return c.redirect("/account/security", "Passkey deleted. Delete it from your device, too.");
});

/* ---------- Logging in with another account ---------- */

export const serviceButtons = (next: string) => { const l = O.services(); return l.length ? html`<div class="services">${l.map((s) => html`<a class="btn quiet" href="/login/with/${s.id}?next=${encodeURIComponent(next)}">Log in with ${s.name}</a>`)}</div>` : html``; };
const serviceOr404 = (c: Ctx) => { const s = O.service(c.id); if (!s) throw notFound("This way to log in doesn't exist."); return s; };
async function start(c: Ctx, s: Row, next: string, userId = 0): Promise<string> {
  try {
    const { to, state } = await O.begin(s, next, userId);
    c.setCookie("trip", state, 900);
    return to;
  } catch (e) {
    logError(`Login with ${s.name}`, e);
    throw new HttpError(502, tr`${s.name} can't be reached right now. Try again later or log in another way.`);
  }
}
get("/login/with/:id", async (c) => {
  const s = serviceOr404(c);
  if (c.user) return c.redirect("/");
  const to = await start(c, s, safePath(c.q("next")));
  return { status: 303, headers: { Location: to, "Cache-Control": "no-store" }, body: "" };
});
post("/account/services/:id/connect", async (c) => {
  const u = c.need(), s = serviceOr404(c), error = await reauth(u, await c.form());
  if (error) return c.redirect("/account/security", error);
  return leave(await start(c, s, "/account/security", u.id), s.name);
});
post("/account/services/:id/disconnect", async (c) => {
  const u = c.need();
  if (u.no_password && O.identitiesOf(u.id).length < 2 && !K.passkeysOf(u.id).length) return c.redirect("/account/security", "Choose a password first, or you couldn't log in any more.");
  db.run("DELETE FROM identities WHERE user_id = ? AND service_id = ?", u.id, c.id);
  return c.redirect("/account/security", "Disconnected.");
});
export const connectSection = (u: Row) => {
  const all = O.services(), mine = new Set(O.identitiesOf(u.id).map((s) => s.id)), sites = O.grantsOf(u.id);
  return html`${(all.length > 0 || mine.size > 0) && html`<section class="panel form"><h2>Other accounts to log in with</h2>${all.map((s) => mine.has(s.id)
      ? html`<form method="post" action="/account/services/${s.id}/disconnect" class="row"><b>${s.name}</b> <span class="tag good">Connected</span><button class="btn quiet small">Disconnect<span class="sr"> ${s.name}</span></button></form>`
      : html`<details><summary>Connect ${s.name}</summary><form method="post" action="/account/services/${s.id}/connect">${reauthFields(u, `service${s.id}`)}<button class="btn">Continue to ${s.name}</button></form></details>`)}</section>`}
    ${sites.length > 0 && html`<section class="panel form"><h2>Sites you log in to with this account</h2><ul class="devices">${sites.map((s) => html`<li><p><b>${s.name}</b><span class="hint">${s.scope.split(" ").map((x: string) => tr(O.SCOPES[x])).join(". ")}. Since ${when(s.created_at)}</span></p>
      <form method="post" action="/account/sites/${s.id}/remove"><button class="btn quiet small">Remove<span class="sr"> ${s.name}</span></button></form></li>`)}</ul></section>`}`;
};

const waiting = new Map<string, { v: O.Visitor; until: number }>();
const newcomer = (c: Ctx) => { const w = waiting.get(c.cookie("visitor")); return w && w.until > Date.now() ? w.v : undefined; };
const finishPage = (c: Ctx, v: O.Visitor, s: Row, x: { username: string; email: string }, error = "") => layout(c, { title: tr("Almost done"), narrow: true, body: html`<h1>Almost done</h1><p>You're logged in with ${s.name}. Choose how others see you here.</p>${problem(error)}
  <form method="post" action="/login/with/finish" class="panel form">${field({ label: tr("Name"), name: "username", value: x.username, hint: "3 to 24 characters.", attrs: 'required maxlength="24" autocomplete="username"' })}
    ${field({ label: tr("Email"), name: "email", type: "email", value: x.email, hint: tr("Only administrators can see this."), attrs: 'required autocomplete="email"' })}
    ${rulesPublished() && html`<label class="check"><input type="checkbox" name="rules" required> I agree to the <a href="/rules" target="_blank">rules</a></label>`}${newsBox()}<button class="btn">Create account</button></form>
  <p>Already a member here? <a href="/login">Log in with your password</a>, then connect ${s.name} under Settings, Security.</p>` });
get("/login/with/:id/done", async (c) => {
  const s = serviceOr404(c), state = c.cookie("trip");
  c.setCookie("trip", "", 0);
  if (!state || state !== c.q("state")) return info(c, "Login failed", "This login was started in another browser or took too long. Try again.");
  if (!c.q("code")) { O.abandon(state); return info(c, "Not logged in", tr`${s.name} didn't confirm the login.`); }
  let v: O.Visitor;
  try { v = await O.finish(s, state, c.q("code")); }
  catch (e) { logError(`Login with ${s.name}`, e); return info(c, "Login failed", `The answer from ${s.name} wasn't right. Try again. If it keeps happening, tell the administrators.`, 502); }
  if (v.userId) {
    if (c.user?.id !== v.userId) return info(c, "Not connected", "You were logged out in the meantime.");
    const before = O.memberOf(v), error = O.connect(v.userId, v);
    if (!error && !before) sendNewLogin(c.user!, tr`your account at ${s.name}`);
    return c.redirect("/account/security", error || tr`You can now log in with ${s.name}.`);
  }
  const u = O.memberOf(v);
  if (u) {
    if (isBanned(u)) return info(c, "No access", banned(u), 403);
    if (u.totp_at) { c.setCookie("mfa", startChallenge(u.id), 600); return c.redirect(`/login/code?next=${encodeURIComponent(v.next)}`); }
    signIn(c, u.id);
    return c.redirect(v.next);
  }
  if (v.verified && v.email && db.get("SELECT 1 FROM users WHERE email = ?", v.email.toLowerCase())) return info(c, "You already have an account", tr`Log in with your password, then connect ${s.name} under Settings, Security.`);
  if (settings().registration !== "1" || !s.signup) return info(c, "No account yet", "New accounts can't be created this way right now.", 403);
  const token = newToken();
  for (const [k, w] of waiting) if (w.until < Date.now() || waiting.size > 1000) waiting.delete(k);
  waiting.set(token, { v, until: Date.now() + 30 * MIN });
  c.setCookie("visitor", token, 1800);
  return c.html(finishPage(c, v, s, { username: v.name, email: v.email }));
});
post("/login/with/finish", async (c) => {
  const v = newcomer(c), s = v && O.service(v.service);
  if (!v || !s) return info(c, "Login failed", "This took too long. Try again.");
  if (settings().registration !== "1" || !s.signup) return info(c, "No account yet", "New accounts can't be created this way right now.", 403);
  const f = await c.form(), x = { username: f.str("username", 60), email: f.str("email") };
  const again = (error: string, status = 422) => c.html(finishPage(c, v, s, x, error), status);
  if (rulesPublished() && !f.has("rules")) return again("Please agree to the rules to sign up.");
  if (signups.blocked(c.net)) return again("There were many sign-ups from your connection just now. Try again in an hour.", 429);
  const problemHere = checkSignup(x.username, x.email, c.ip) || checkAccount(x.username, x.email);
  if (problemHere) return again(problemHere);
  const suspect = await knownSpammer(c.ip, x.email);
  if (suspect && settings().spamDb === "refuse") return again("Your address or connection is listed in a spam database. If you think this is a mistake, use the contact form.");
  if (O.memberOf(v)) return info(c, "You already have an account", "Log in again.");
  const { id, error } = await createUser(x.username, x.email, newToken());
  if (!id) return again(error!);
  const failed = O.connect(id, v); // a second tab may have been faster
  const known = v.verified && x.email.toLowerCase() === v.email.toLowerCase();
  db.run("UPDATE users SET no_password = 1, held = ?, email_verified_at = ? WHERE id = ?", suspect ? 1 : 0, known ? Date.now() : null, id);
  if (f.has("news") && offersNews()) setNews(id, true);
  if (failed) logError("Sign-up", failed);
  waiting.delete(c.cookie("visitor"));
  c.setCookie("visitor", "", 0);
  signups.hit(c.net);
  if (rulesPublished()) agree(id);
  emit("user.registered", { userId: id });
  if (!known) sendConfirmation(db.get("SELECT * FROM users WHERE id = ?", id)!);
  signIn(c, id);
  return c.redirect(v.next, tr`Welcome, ${x.username}!`);
});

/* ---------- Logging in elsewhere with an account of this forum ---------- */

const open = (r: Res): Res => { r.headers["Access-Control-Allow-Origin"] = "*"; return r; };
get("/.well-known/openid-configuration", (c) => open(c.json(O.description())));
get("/oauth/keys", (c) => open(c.json(O.publicKeys())));

/** The request of the other site. Mistakes in the first two never lead away from here. */
function asked(q: (name: string) => string) {
  const client = O.client(q("client_id")), redirect = q("redirect_uri");
  if (!client || !client.redirects.split("\n").includes(redirect)) throw new HttpError(400, "The site that sent you here isn't registered, or is set up wrongly. Tell the people who run it.");
  const scope = [...new Set(q("scope").split(/\s+/))].filter((s) => Object.hasOwn(O.SCOPES, s));
  const answer = (v: Record<string, string>) => { const u = new URL(redirect); for (const [k, x] of Object.entries({ ...v, ...(q("state") ? { state: q("state") } : {}), iss: config.siteUrl })) u.searchParams.set(k, x); return u.href; };
  const challenge = q("code_challenge");
  const error = q("response_type") !== "code" ? "unsupported_response_type" : !scope.includes("openid") ? "invalid_scope"
    : (challenge ? q("code_challenge_method") !== "S256" || challenge.length !== 43 : !client.secret_hash) ? "invalid_request" : "";
  return { client, redirect, scope, answer, error, nonce: q("nonce").slice(0, 500), challenge };
}
const PASSED = ["client_id", "redirect_uri", "response_type", "scope", "state", "nonce", "code_challenge", "code_challenge_method"];
get("/oauth/authorize", (c) => {
  const r = asked((k) => c.q(k)), prompt = c.q("prompt");
  if (r.error) return leave(r.answer({ error: r.error }), r.client.name);
  if (!c.user && prompt === "none") return leave(r.answer({ error: "login_required" }), r.client.name);
  const u = c.need(), known = O.grantOf(u.id, r.client.id), agreed = known.length > 0 && r.scope.every((s) => known.includes(s));
  if (agreed && prompt !== "consent") return leave(r.answer({ code: O.createCode(u, { ...r, client: r.client.id }) }), r.client.name);
  if (prompt === "none") return leave(r.answer({ error: "consent_required" }), r.client.name);
  return c.html(layout(c, { title: tr("Log in elsewhere"), narrow: true, body: html`<h1>Log in to ${r.client.name}?</h1>
    <form method="post" action="/oauth/authorize" class="panel form">${PASSED.map((k) => html`<input type="hidden" name="${k}" value="${c.q(k)}">`)}
      <p>You're logged in here as <b>${u.username}</b>. ${r.client.name} (<b>${new URL(r.redirect).host}</b>) would like to:</p><ul>${r.scope.map((s) => html`<li>${tr(O.SCOPES[s])}</li>`)}</ul>
      <p class="hint">It never learns your password. You can take this back under Settings, Security.</p>
      <div class="row"><button class="btn" name="answer" value="yes">Allow</button><button class="btn quiet" name="answer" value="no">Cancel</button></div></form>` }));
});
post("/oauth/authorize", async (c) => {
  const u = c.need(), f = await c.form(), r = asked((k) => f.str(k, 2000));
  if (r.error || f.str("answer") !== "yes") return leave(r.answer({ error: r.error || "access_denied" }), r.client.name);
  O.grant(u.id, r.client.id, [...new Set([...O.grantOf(u.id, r.client.id), ...r.scope])]);
  return leave(r.answer({ code: O.createCode(u, { ...r, client: r.client.id }) }), r.client.name);
});
post("/oauth/token", async (c) => {
  const f = await c.form(), basic = /^Basic (\S+)$/i.exec(c.req.headers.authorization ?? "")?.[1];
  const [id, secret] = basic ? Buffer.from(basic, "base64").toString().split(":").map((x) => { try { return decodeURIComponent(x.replaceAll("+", " ")); } catch { return x; } }) : [f.str("client_id"), f.secret("client_secret")];
  if (f.str("grant_type") !== "authorization_code") return open(c.json({ error: "unsupported_grant_type" }, 400));
  const r = O.redeem(id, secret ?? "", { code: f.str("code"), redirect: f.str("redirect_uri", 2000), verifier: f.str("code_verifier") });
  return open(c.json(r, r.error ? (r.error === "invalid_client" ? 401 : 400) : 200));
}, { crossSite: true });
const userinfo = (c: Ctx) => {
  const u = O.userinfo(/^Bearer (\S+)$/i.exec(c.req.headers.authorization ?? "")?.[1] ?? "");
  const r = open(c.json(u ?? { error: "invalid_token" }, u ? 200 : 401));
  if (!u) r.headers["WWW-Authenticate"] = 'Bearer error="invalid_token"';
  return r;
};
get("/oauth/userinfo", userinfo);
post("/oauth/userinfo", userinfo, { crossSite: true });
post("/account/sites/:key/remove", (c) => { O.revoke(c.need().id, c.params.key); return c.redirect("/account/security", "Removed. The site can no longer ask who you are."); });

/* ---------- Administration ---------- */

const loginsPage = (c: Ctx, error = "", fresh?: { name: string; id: string; secret: string }) => adminPage(c, tr("Logins"), html`${problem(error)}
  ${fresh && html`<section class="note ok" role="status"><p>“${fresh.name}” can now use accounts of this forum. ${fresh.secret && html`<b>The secret is only shown now.</b>`}</p><pre class="key">Client ID: ${fresh.id}${fresh.secret && `\nClient secret: ${fresh.secret}`}\nIssuer: ${config.siteUrl}</pre></section>`}
  <h2>Log in here with other accounts</h2><p>Works with every service that speaks OpenID Connect, for example Google, Microsoft, GitLab, Keycloak or Authentik.</p>
  ${db.all("SELECT s.*, (SELECT COUNT(*) FROM identities i WHERE i.service_id = s.id) n FROM login_services s ORDER BY name").map((s) => html`<article class="panel form"><h3>${s.name} ${!s.active && html`<span class="tag">Off</span>`}</h3>
    <p>${s.issuer}. Used by ${s.n} ${counted(s.n, "member", "members")}.</p><p>Address to enter at the service: <code>${O.callback(s.id)}</code></p>
    <div class="row"><form method="post" action="/admin/logins/services/${s.id}"><input type="hidden" name="action" value="${s.active ? "off" : "on"}"><button class="btn quiet">${s.active ? tr("Turn off") : tr("Turn on")}<span class="sr"> ${s.name}</span></button></form>
    <form method="post" action="/admin/logins/services/${s.id}" data-confirm="Delete “${s.name}”? Members who only use this need a new password."><input type="hidden" name="action" value="delete"><button class="btn danger">Delete<span class="sr"> ${s.name}</span></button></form></div></article>`)}
  <form method="post" action="/admin/logins/services" class="panel form"><h3>Add a service</h3>${field({ label: tr("Name"), name: "name", id: "s-name", hint: tr("Members see “Log in with …”."), attrs: 'required maxlength="40"' })}
    ${field({ label: tr("Issuer"), name: "issuer", type: "url", hint: tr("For example https://accounts.google.com"), attrs: 'required maxlength="500"' })}${field({ label: tr("Client ID"), name: "client_id", attrs: 'required maxlength="500" autocomplete="off"' })}
    ${field({ label: tr("Client secret"), name: "client_secret", type: "password", attrs: 'required maxlength="1000" autocomplete="off"' })}${select(tr("People without an account"), "signup", [["1", tr("Can sign up this way")], ["0", tr("Are turned away")]], "1")}<button class="btn">Add</button></form>
  <h2>Log in elsewhere with accounts of this forum</h2><p>Your wiki or shop can use this forum for its logins. It needs OpenID Connect with the issuer <code>${config.siteUrl}</code>.</p>
  ${O.clients().map((x) => html`<article class="panel form"><h3>${x.name}</h3><p>Client ID: <code>${x.id}</code>${!x.secret_hash && ", without a secret"}</p><p class="pre">${x.redirects}</p><form method="post" action="/admin/logins/clients/${x.id}/delete" data-confirm="Delete “${x.name}”? Nobody can log in there with this forum any more."><button class="btn danger">Delete<span class="sr"> ${x.name}</span></button></form></article>`)}
  <form method="post" action="/admin/logins/clients" class="panel form"><h3>Add a site</h3>${field({ label: tr("Name"), name: "name", id: "c-name", attrs: 'required maxlength="40"' })}
    <div class="field"><label for="f-redirects">Addresses it may send members back to</label><textarea id="f-redirects" name="redirects" rows="3" required aria-describedby="h-redirects"></textarea><small id="h-redirects">One per line, exactly as the site sends them. The site calls this redirect URI or callback URL.</small></div>
    ${select(tr("Kind"), "kind", [["secret", tr("Runs on a server and can keep a secret")], ["public", tr("App or page in the browser, without a secret")]], "secret")}<button class="btn">Add</button></form>`);
get("/admin/logins", (c) => { c.needAdmin(); return c.html(loginsPage(c)); });
post("/admin/logins/services", async (c) => {
  const u = c.needAdmin(), f = await c.form(), v = { name: f.str("name", 40), issuer: f.str("issuer", 500), id: f.str("client_id", 500), secret: f.secret("client_secret").trim() };
  if (!v.name || !v.id || !v.secret || !URL.canParse(v.issuer)) return c.html(loginsPage(c, "Fill in all fields."), 422);
  if (!v.issuer.startsWith("https:") && !config.privateNetwork) return c.html(loginsPage(c, "The issuer has to start with https://."), 422);
  try { await O.discover(v.issuer); } catch (e) { return c.html(loginsPage(c, tr`This service can't be used: ${(e as Error).message}.`), 422); }
  db.run("INSERT INTO login_services (name, issuer, client_id, client_secret, signup) VALUES (?, ?, ?, ?, ?)", v.name, v.issuer, v.id, v.secret, f.str("signup") === "0" ? 0 : 1);
  logAction(u.id, "Login service added", v.name, "/admin/logins");
  return c.redirect("/admin/logins", "Added. Enter the address shown below at the service.");
});
post("/admin/logins/services/:id", async (c) => {
  const u = c.needAdmin(), s = db.get("SELECT * FROM login_services WHERE id = ?", c.id), action = (await c.form()).str("action");
  if (!s) throw notFound();
  if (action === "delete") db.run("DELETE FROM login_services WHERE id = ?", s.id);
  else db.run("UPDATE login_services SET active = ? WHERE id = ?", action === "on" ? 1 : 0, s.id);
  logAction(u.id, action === "delete" ? "Login service deleted" : `Login service turned ${action === "on" ? "on" : "off"}`, s.name, "/admin/logins");
  return c.redirect("/admin/logins", "Saved.");
});
post("/admin/logins/clients", async (c) => {
  const u = c.needAdmin(), f = await c.form(), name = f.str("name", 40), redirects = O.cleanRedirects(f.text("redirects"));
  if (!name || !redirects.length || !redirects.every(O.goodRedirect)) return c.html(loginsPage(c, "Enter a name and complete addresses that start with https://. For tests, http://localhost works, too."), 422);
  const made = O.addClient(name, redirects, f.str("kind") !== "public");
  logAction(u.id, "Site for logins added", name, "/admin/logins");
  return c.html(loginsPage(c, "", { name, ...made }));
});
post("/admin/logins/clients/:key/delete", (c) => {
  const u = c.needAdmin(), x = O.client(c.params.key);
  if (!x) throw notFound();
  db.run("DELETE FROM clients WHERE id = ?", x.id);
  logAction(u.id, "Site for logins deleted", x.name, "/admin/logins");
  return c.redirect("/admin/logins", "Deleted.");
});
