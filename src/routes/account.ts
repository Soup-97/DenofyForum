import { languages, tr } from "../i18n.ts";
import { get, post, forbidden, notFound, safePath, type Ctx } from "../http.ts";
import { checkSignup, checkText, REFUSED } from "../rules.ts";
import { knownSpammer } from "../spamcheck.ts";
import { html, raw } from "../html.ts";
import { db, type Row } from "../db.ts";
import { avatar, field, layout, problem, select } from "../views/layout.ts";
import {
  SESSION_DAYS, createUser, deviceName, endSession, rememberDevice, login, needsSetup, resetUser, setPassword, signups, startSession, checkAccount, checkPassword, forgetDevices, otherLogins, removeOtherLogins, setupCode,
} from "../auth.ts";
import { emit } from "../hooks.ts";
import { readImage } from "../images.ts";
import { hasTheme, themes } from "../themes.ts";
import { deleteUser, exportUser, isLastAdmin } from "../privacy.ts";
import { mailEnabled } from "../config.ts";
import { sendConfirmation, sendPasswordChanged } from "../mails.ts";
import { settings } from "../settings.ts";
import { agree, published, rulesPublished } from "../pages.ts";
import * as C from "../community.ts";
import { pushSection } from "./community.ts";
import { startChallenge } from "../twofactor.ts";
import { reauth, reauthFields } from "./reauth.ts";
import { passkeyButton, serviceButtons } from "./connect.ts";
import { offersNews, setNews } from "../mailings.ts";
import { newsBox, newsSection } from "./mailings.ts";

export function signIn(c: Ctx, userId: number) {
  const old = c.cookie("sid");
  if (old) endSession(old);
  const device = deviceName(String(c.req.headers["user-agent"] ?? ""));
  c.setCookie("sid", startSession(userId, device), SESSION_DAYS * 86400);
  c.setCookie("dev", rememberDevice(db.get("SELECT * FROM users WHERE id = ?", userId)!, c.cookie("dev"), device), 365 * 86400);
}

const loginPage = (c: Ctx, next: string, name = "", error = "", objection = "") => layout(c, { title: tr("Log in"), narrow: true, body: html`
  <h1>Log in</h1>${problem(error)}${objection && html`<p><a href="/objection/${objection}">See the details or object to this decision</a></p>`}
  <form method="post" action="/login" class="panel form"><input type="hidden" name="next" value="${next}">
    ${field({ label: tr("Name or email"), name: "name", value: name, attrs: 'required autocomplete="username"' })}
    ${field({ label: tr("Password"), name: "password", type: "password", attrs: 'required autocomplete="current-password"' })}
    <button class="btn">Log in</button></form>${passkeyButton(next)}${serviceButtons(next)}
  ${mailEnabled ? html`<p><a href="/forgot">Forgot your password?</a></p>` : html`<p>Forgot your password? An administrator can give you a reset link.</p>`}
  ${settings().registration === "1" && html`<p>No account yet? <a href="/register">Sign up now</a></p>`}${settings().registration === "invite" && html`<p>No account yet? You need an invitation from a member.</p>`}` });

get("/login", (c) => {
  if (needsSetup()) return c.redirect("/setup");
  return c.user ? c.redirect("/") : c.html(loginPage(c, safePath(c.q("next"))));
});
post("/login", async (c) => {
  const f = await c.form();
  const next = safePath(f.str("next", 4000));
  const { user, error, objection } = await login(f.str("name"), f.secret("password"), c.ip, c.cookie("dev"));
  if (!user) return c.html(loginPage(c, next, f.str("name"), error, objection), 422);
  if (user.totp_at) {
    c.setCookie("mfa", startChallenge(user.id), 600);
    return c.redirect(`/login/code?next=${encodeURIComponent(next)}`);
  }
  signIn(c, user.id);
  return c.redirect(next);
});
post("/logout", (c) => {
  if (c.cookie("sid")) endSession(c.cookie("sid"));
  c.setCookie("sid", "", 0);
  return c.redirect("/", "You are logged out.");
});

const accountFields = (v: { username?: string; email?: string }) => html`
  ${field({ label: tr("Name"), name: "username", value: v.username, hint: tr("3 to 24 characters. This is how others see you."), attrs: 'required autocomplete="username" maxlength="24"' })}
  ${field({ label: tr("Email"), name: "email", type: "email", value: v.email, hint: tr("Only administrators can see this."), attrs: 'required autocomplete="email"' })}
  ${field({ label: tr("Password"), name: "password", type: "password", hint: tr("At least 10 characters."), attrs: 'required minlength="10" autocomplete="new-password"' })}`;

const registerPage = (c: Ctx, v = {}, error = "", i?: Row) => layout(c, { title: tr("Sign up"), narrow: true, body: html`
  <h1>Create account</h1>${i && html`<p class="note"><b>${i.username}</b> has invited you.</p>`}${problem(error)}
  <form method="post" action="/register" class="panel form">${i && html`<input type="hidden" name="invite" value="${i.token}">`}${accountFields(v)}
    ${settings().signupQuestion && field({ label: settings().signupQuestion, name: "answer", hint: tr("This keeps out automated sign-ups."), attrs: 'required autocomplete="off"' })}
    <div class="trap" aria-hidden="true"><label>Leave this field empty <input name="website" tabindex="-1" autocomplete="off"></label></div>
    ${rulesPublished() && html`<label class="check"><input type="checkbox" name="rules" required> I agree to the <a href="/rules" target="_blank">rules</a></label>`}
    ${published().has("privacy") && html`<p class="hint">What we do with your data is in the <a href="/privacy" target="_blank">privacy policy</a>.</p>`}
    ${newsBox(!!(v as Row).news)}<button class="btn">Create account</button></form>
  <p>Already a member? <a href="/login">Log in</a></p>` });

const CLOSED = () => settings().registration === "invite" ? "You need an invitation from a member to sign up here." : "Registration is currently closed.";
get("/register", (c) => {
  if (needsSetup()) return c.redirect("/setup");
  if (c.user) return c.redirect("/");
  if (settings().registration !== "1") throw forbidden(CLOSED());
  return c.html(registerPage(c));
});
const NOT_OPEN = "This invitation has expired or was already used.";
get("/invite/:token", (c) => {
  if (c.user) return c.redirect("/", "You already have an account. The invitation is for somebody else.");
  const i = C.invite(c.params.token);
  if (!i || settings().registration === "0") throw notFound(NOT_OPEN);
  return c.html(registerPage(c, {}, "", i));
});
post("/register", async (c) => {
  if (needsSetup()) return c.redirect("/setup");
  const f = await c.form(), i = f.has("invite") ? C.invite(f.str("invite")) : undefined;
  if (f.has("invite") && !i) throw notFound(NOT_OPEN);
  if (settings().registration !== "1" && !(i && settings().registration === "invite")) throw forbidden(CLOSED());
  const v = { username: f.str("username", 60), email: f.str("email"), news: f.has("news") };
  if (f.str("website")) return c.html(registerPage(c, v, "That didn't work. Try again."), 422);
  const answers = settings().signupAnswer.toLowerCase().split(",").map((a) => a.trim());
  if (settings().signupQuestion && !answers.includes(f.str("answer").toLowerCase())) return c.html(registerPage(c, v, "The answer to the question isn't right."), 422);
  if (rulesPublished() && !f.has("rules")) return c.html(registerPage(c, v, "Please agree to the rules to sign up."), 422);
  if (signups.blocked(c.net)) return c.html(registerPage(c, v, "There were many sign-ups from your connection just now. Try again in an hour."), 429);
  const refused = checkSignup(v.username, v.email, c.ip);
  if (refused) return c.html(registerPage(c, v, refused), 422);
  const invalid = checkAccount(v.username, v.email) || checkPassword(f.secret("password"));
  const suspect = !invalid && await knownSpammer(c.ip, v.email);
  if (suspect && settings().spamDb === "refuse") { signups.hit(c.net); return c.html(registerPage(c, v, "Your address or connection is listed in a spam database. If you think this is a mistake, use the contact form."), 422); }
  if (i && !C.takeInvite(i.id)) throw notFound(NOT_OPEN);
  const { id, error } = await createUser(v.username, v.email, f.secret("password"));
  if (!id) { if (i) C.giveBackInvite(i.id); return c.html(registerPage(c, v, error, i), 422); }
  if (i) {
    db.run("UPDATE users SET invited_by = ? WHERE id = ?", i.user_id, id);
    if (i.group_id) C.joinGroup(id, i.group_id);
    C.alert(i.user_id, () => tr`${v.username} accepted your invitation`, `/member/${id}`);
  }
  if (suspect) db.run("UPDATE users SET held = 1 WHERE id = ?", id);
  if (v.news && offersNews()) setNews(id, true);
  signups.hit(c.net);
  if (rulesPublished()) agree(id);
  emit("user.registered", { userId: id });
  sendConfirmation(db.get("SELECT * FROM users WHERE id = ?", id)!);
  signIn(c, id);
  return c.redirect("/", tr`Welcome, ${v.username}!`);
});

const setupPage = (c: Ctx, v: { username?: string; email?: string; code?: string } = {}, error = "") => layout(c, { title: tr("Setup"), narrow: true, body: html`
  <h1>Set up forum</h1><p>Create the first account. It will administer the forum.</p>${problem(error)}
  <form method="post" action="/setup" class="panel form">${field({ label: tr("Setup code"), name: "code", value: v.code ?? c.q("code"), hint: tr("Shown where the server was started, in the terminal or the log. It proves that this is your forum."), attrs: 'required autocomplete="off" spellcheck="false" maxlength="40"' })}
    ${accountFields(v)}<button class="btn">Set up forum</button></form>` });
get("/setup", (c) => { if (!needsSetup()) throw notFound(); return c.html(setupPage(c)); });
post("/setup", async (c) => {
  if (!needsSetup()) throw notFound();
  const f = await c.form();
  const v = { username: f.str("username", 60), email: f.str("email"), code: f.str("code", 40) };
  if (v.code !== setupCode) return c.html(setupPage(c, v, "The setup code isn't right. A new one is made every time the server starts."), 422);
  const { id, error } = await createUser(v.username, v.email, f.secret("password"), true);
  if (!id) return c.html(setupPage(c, v, error), 422);
  sendConfirmation(db.get("SELECT * FROM users WHERE id = ?", id)!);
  signIn(c, id);
  return c.redirect("/admin/forums", "All set. Now create your first forum.");
});

const forgetOthers = (u: Row, chosen: boolean) => otherLogins(u.id) && html`<label class="check"><input type="checkbox" name="others"${chosen && raw(" checked")}> Also remove my passkeys and connected accounts. Do this if somebody else could have used your account</label>`;
const resetPage = (c: Ctx, u: Row, error = "") => layout(c, { title: tr("New password"), narrow: true, body: html`
  <h1>New password for ${u.username}</h1>${problem(error)}<form method="post" class="panel form">
    ${field({ label: tr("New password"), name: "password", type: "password", hint: tr("At least 10 characters."), attrs: 'required minlength="10" autocomplete="new-password"' })}
    ${forgetOthers(u, true)}<button class="btn">Save password</button></form>` });
const EXPIRED = "This link has expired or was already used.";
get("/reset/:token", (c) => {
  const u = resetUser(c.params.token);
  if (!u) throw notFound(EXPIRED);
  return c.html(resetPage(c, u));
});
post("/reset/:token", async (c) => {
  const u = resetUser(c.params.token);
  if (!u) throw notFound(EXPIRED);
  const f = await c.form(), pw = f.secret("password");
  const error = checkPassword(pw);
  if (error) return c.html(resetPage(c, u, error), 422);
  await setPassword(u.id, pw);
  forgetDevices(u.id);
  if (f.has("others")) removeOtherLogins(u.id);
  sendPasswordChanged(u);
  return c.redirect("/login", "Password saved. Log in with it.");
});

/* ---------- Settings ---------- */

const SEES: Record<string, string> = { all: "Everyone can see this.", members: "Members can see this.", staff: "Only you and the team can see this." };
function ownField(f: Row, value: string) {
  const name = `pf-${f.id}`, hint = [f.hint, tr(SEES[f.audience] ?? "")].filter(Boolean).join(" ");
  if (f.kind === "choice") return html`${select(f.title, name, [["", tr("No answer")], ...f.choices.split("\n").map((x: string): [string, string] => [x, x])], value)}`;
  if (f.kind === "long") return html`<div class="field"><label for="f-${name}">${f.title}</label><textarea id="f-${name}" name="${name}" rows="3" maxlength="1000" aria-describedby="h-f-${name}">${"\n"}${value}</textarea><small id="h-f-${name}">${hint}</small></div>`;
  return field({ label: f.title, name, value, hint, type: f.kind === "link" ? "url" : "text", attrs: `maxlength="${f.kind === "link" ? 300 : 100}"` });
}
const accountPage = (c: Ctx, error = "") => {
  const u = c.need();
  return layout(c, { title: tr("Settings"), narrow: true, body: html`<h1>Settings</h1>${problem(error)}
  <p><a class="btn quiet" href="/account/security">Security: two-factor login, passkeys and devices</a> <a class="btn quiet" href="/account/keys">API keys</a></p>
  <section class="panel form"><h2>Avatar</h2>
    <div class="row">${avatar(u as any, "l")}<div data-avatar><label class="btn quiet" for="avatar">Choose image</label>
      <input class="sr" id="avatar" type="file" accept="image/png,image/jpeg,image/webp"><p class="hint" role="status">Will be cropped to 256 × 256 pixels.</p></div>
    ${u.avatar_at && html`<form method="post" action="/account/avatar/remove"><button class="btn quiet">Remove</button></form>`}</div>
    <h2 class="gap">Cover</h2>${u.cover_at && html`<img class="cover" src="/cover/${u.id}?v=${u.cover_at}" alt="Your cover" width="1200" height="300">`}<div class="row"><div><label class="btn quiet" for="cover">Choose image</label>
      <input class="sr" id="cover" type="file" accept="image/png,image/jpeg,image/webp"><p class="hint" role="status">A wide picture at the top of your profile, cropped to 1200 × 300 pixels.</p></div>${u.cover_at && html`<form method="post" action="/account/cover/remove"><button class="btn quiet">Remove cover</button></form>`}</div></section>
  <form method="post" action="/account" class="panel form"><h2>Profile</h2>
    ${field({ label: tr("Title"), name: "title", value: u.title, hint: tr("Shown under your name, for example “Woodworker”."), attrs: 'maxlength="40"' })}
    ${field({ label: tr("Location"), name: "location", value: u.location, attrs: 'maxlength="60"' })}
    <div class="field"><label for="f-bio">About me</label><textarea id="f-bio" name="bio" rows="4" maxlength="1000">${"\n"}${u.bio}</textarea></div>
    ${C.fields().map((f) => ownField(f, db.value("SELECT value FROM profile_values WHERE user_id = ? AND field_id = ?", u.id, f.id) ?? ""))}
    ${select(tr("Text size"), "font_size", [["s", tr("Small")], ["m", tr("Normal")], ["l", tr("Large")], ["xl", tr("Very large")]], u.font_size)}
    ${select(tr("Appearance"), "theme", [["auto", tr("Same as device")], ["light", tr("Light")], ["dark", tr("Dark")]], u.theme)}
    ${settings().themeChoice === "1" && select(tr("Theme"), "skin", [["", tr("The forum's theme")], ...themes().map((x): [string, string] => [x.id, tr(x.theme.name)])], u.skin)}
    ${languages.size > 1 && select(tr("Language"), "language", [["", tr("The forum's language")], ...[...languages.values()].map((l): [string, string] => [l.code, l.name])], u.language)}
    <button class="btn">Save profile</button></form>
  ${mailEnabled && html`<form method="post" action="/account/notifications" class="panel form"><h2>Email notifications</h2>
    <p>You get an email when something is still unread after a few minutes.</p>
    ${[["mentions", tr("Someone mentions me or marks my reply as the solution, reminders, and news about my groups")], ["replies", tr("New replies in topics I follow")], ["topics", tr("New topics in forums, labels and from members I follow")], ["messages", tr("New private messages")], ["weekly", tr("Once a week: the highlights of the forum")]].map(([k, l]) =>
      html`<label class="check"><input type="checkbox" name="${k}"${u["mail_" + k] ? raw(" checked") : ""}> ${l}</label>`)}
    <button class="btn">Save email settings</button></form>`}
  ${newsSection(u)}${pushSection(u)}
  <form method="post" action="/account/email" class="panel form"><h2>Email address</h2>
    <p>${u.email}${mailEnabled && html` <span class="tag${u.email_verified_at ? " good" : " bad"}">${u.email_verified_at ? tr("Confirmed") : tr("Not confirmed")}</span>`}</p>
    ${field({ label: tr("New address"), name: "email", type: "email", attrs: 'required autocomplete="email"' })}
    ${reauthFields(u, "email")}
    <button class="btn">Change address</button></form>
  <form method="post" action="/account/password" class="panel form"><h2>${u.no_password ? tr("Choose a password") : tr("Change password")}</h2>
    ${reauthFields(u, "pw")}
    ${field({ label: tr("New password"), name: "password", type: "password", hint: tr("At least 10 characters. Other devices will be logged out."), attrs: 'required minlength="10" autocomplete="new-password"' })}
    ${!u.no_password && forgetOthers(u, false)}<button class="btn">${u.no_password ? tr("Save password") : tr("Change password")}</button></form>
  <section class="panel form"><h2>Your data</h2><p>Download everything the forum has stored about you as a JSON file.</p>
    <a class="btn quiet" href="/account/data" download>Download data</a></section>
  <form method="post" action="/account/delete" class="panel form" data-confirm="Delete your account permanently?"><h2>Delete account</h2>
    <p>Your name, email, profile and avatar are removed immediately and permanently. Your posts stay without your name. Text remains where others quoted or mentioned you, and in private messages you sent.</p>
    <label class="check"><input type="checkbox" name="posts"> Also remove the text of my posts</label>
    ${reauthFields(u, "delete", "confirm")}
    <button class="btn danger">Delete account</button></form>` });
};
get("/account", (c) => c.html(accountPage(c)));
post("/account", async (c) => {
  const u = c.need();
  const f = await c.form();
  const theme = ["auto", "light", "dark"].includes(f.str("theme")) ? f.str("theme") : "auto";
  const values = C.fields().filter((x) => f.has(`pf-${x.id}`)).map((x) => ({ x, v: x.kind === "long" ? f.text(`pf-${x.id}`).slice(0, 1000) : f.str(`pf-${x.id}`, x.kind === "link" ? 300 : 100) }));
  if (!c.access.isStaff && checkText(`${f.str("title", 40)} ${f.str("location", 60)} ${f.text("bio")} ${values.map((x) => x.v).join(" ")}`)) return c.html(accountPage(c, REFUSED), 422);
  const wrong = values.map(({ x, v }) => C.checkValue(x, v)).find(Boolean);
  if (wrong) return c.html(accountPage(c, wrong), 422);
  for (const { x, v } of values) C.setValue(u.id, x.id, v);
  if (["s", "m", "l", "xl"].includes(f.str("font_size"))) db.run("UPDATE users SET font_size = ? WHERE id = ?", f.str("font_size"), u.id);
  if (f.has("language") && (f.str("language") === "" || languages.has(f.str("language")))) db.run("UPDATE users SET language = ? WHERE id = ?", f.str("language"), u.id);
  if (settings().themeChoice === "1" && f.has("skin") && (f.str("skin") === "" || hasTheme(f.str("skin")))) db.run("UPDATE users SET skin = ? WHERE id = ?", f.str("skin"), u.id);
  db.run("UPDATE users SET title = ?, location = ?, bio = ?, theme = ? WHERE id = ?", f.str("title", 40), f.str("location", 60), f.text("bio").slice(0, 1000), theme, u.id);
  return c.redirect("/account", "Profile saved.");
});
post("/account/password", async (c) => {
  const u = c.need();
  const f = await c.form();
  const error = checkPassword(f.secret("password")) || await reauth(u, f);
  if (error) return c.html(accountPage(c, error), 422);
  await setPassword(u.id, f.secret("password"));
  if (f.has("others")) { removeOtherLogins(u.id); forgetDevices(u.id); }
  sendPasswordChanged(u);
  signIn(c, u.id);
  return c.redirect("/account", "Password changed.");
});

get("/account/data", (c) => {
  const res = c.json(exportUser(c.need()));
  res.headers["Content-Disposition"] = 'attachment; filename="my-forum-data.json"';
  return res;
});
post("/account/delete", async (c) => {
  const u = c.need();
  const f = await c.form();
  if (isLastAdmin(u)) return c.html(accountPage(c, "You are the only administrator. Appoint someone else first."), 422);
  const error = await reauth(u, f, "confirm");
  if (error) return c.html(accountPage(c, `${tr(error)} ${tr("Your account was not deleted.")}`), 422);
  await deleteUser(u, f.has("posts"));
  c.setCookie("sid", "", 0);
  return c.redirect("/", "Your account has been deleted.");
});

/** Goes by the content, not by what the browser claims, and leaves out where and when a photo was taken. */
function picture(b: Buffer): { mime: string; data: Buffer } | undefined {
  try { const x = readImage(b); return x && x.mime !== "image/gif" ? x : undefined; } catch { return undefined; }
}
const NO_PICTURE = () => tr("Please choose a PNG, JPEG or WebP image.");
post("/account/avatar", async (c) => {
  const u = c.need();
  const x = picture(await c.raw(600_000));
  if (!x) return c.json({ error: NO_PICTURE() }, 422);
  db.tx(() => {
    db.run("INSERT INTO avatars VALUES (?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET mime = excluded.mime, data = excluded.data", u.id, x.mime, x.data);
    db.run("UPDATE users SET avatar_at = ? WHERE id = ?", Date.now(), u.id);
  });
  return c.json({ ok: true });
});
post("/account/avatar/remove", (c) => {
  const u = c.need();
  db.run("DELETE FROM avatars WHERE user_id = ?", u.id);
  db.run("UPDATE users SET avatar_at = NULL WHERE id = ?", u.id);
  return c.redirect("/account", "Avatar removed.");
});
post("/account/cover", async (c) => {
  const u = c.need(), x = picture(await c.raw(1_500_000));
  if (!x) return c.json({ error: NO_PICTURE() }, 422);
  db.tx(() => {
    db.run("INSERT INTO covers VALUES (?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET mime = excluded.mime, data = excluded.data", u.id, x.mime, x.data);
    db.run("UPDATE users SET cover_at = ? WHERE id = ?", Date.now(), u.id);
  });
  return c.json({ ok: true });
});
post("/account/cover/remove", (c) => {
  const u = c.need();
  db.run("DELETE FROM covers WHERE user_id = ?", u.id);
  db.run("UPDATE users SET cover_at = NULL WHERE id = ?", u.id);
  return c.redirect("/account", "Cover removed.");
});
get("/cover/:id", (c) => {
  const a = db.get("SELECT mime, data FROM covers WHERE user_id = ?", c.id);
  if (!a) throw notFound();
  return { status: 200, headers: { "Content-Type": a.mime, "Cache-Control": "public, max-age=31536000, immutable" }, body: a.data };
});
get("/avatar/:id", (c) => {
  const a = db.get("SELECT mime, data FROM avatars WHERE user_id = ?", c.id);
  if (!a) throw notFound();
  return { status: 200, headers: { "Content-Type": a.mime, "Cache-Control": "public, max-age=31536000, immutable" }, body: a.data };
});
