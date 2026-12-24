/** What members decide about themselves: name, privacy and notifications. And the small card that shows them everywhere. */
import { tr } from "../i18n.ts";
import { get, HttpError, notFound, post, type Ctx } from "../http.ts";
import { html, raw, type Raw } from "../html.ts";
import { checkName, isBanned } from "../auth.ts";
import * as C from "../community.ts";
import { mailEnabled } from "../config.ts";
import { db, type Row } from "../db.ts";
import { logAction } from "../forum.ts";
import * as N from "../names.ts";
import { KINDS, wants } from "../notices.ts";
import { checkReserved } from "../rules.ts";
import { settings } from "../settings.ts";
import { fmt, fullDate, plural, shortDate, url } from "../util.ts";
import { avatar, field, layout, problem, select, userLink, when } from "../views/layout.ts";
import * as W from "../who.ts";
import { mustMayChange } from "../admin-rights.ts";
import { adminPage } from "./admin.ts";
import { pushSection } from "./community.ts";
import { newsSection } from "./mailings.ts";
import { reauth, reauthFields } from "./reauth.ts";

/* ---------- The card ---------- */

export const reactionsOf = (id: number): number => db.value("SELECT COUNT(*) FROM reactions r JOIN posts p ON p.id = r.post_id WHERE p.user_id = ? AND p.deleted_at IS NULL", id);
export const solutionsOf = (id: number): number => db.value("SELECT COUNT(*) FROM topics t JOIN posts p ON p.id = t.solution_id WHERE p.user_id = ? AND t.deleted_at IS NULL", id);
/** Names from before, for everyone to see for a while. The team sees all of them. */
export const formerly = (c: Ctx, u: Row): Raw => {
  const list = c.access.isStaff ? N.oldNames(u.id) : N.formerNames(u);
  return list.length ? html`<p class="hint">Formerly ${list.map((o, i) => html`${i > 0 && ", "}${o.name} (until ${shortDate(o.changed_at)})`)}</p>` : html``;
};

get("/member/:id/card", (c) => {
  const u = db.get("SELECT u.*, g.name group_name, (g.is_staff OR g.areas <> '') is_staff FROM users u JOIN groups g ON g.id = u.group_id WHERE u.id = ? AND u.deleted_at IS NULL", c.id);
  if (!u) throw notFound("This member doesn't exist.");
  const page = url("member", u.id, u.username);
  if (c.req.headers["sec-fetch-mode"] === "navigate") return c.redirect(page); // only a piece of a page
  const mine = c.user?.id === u.id, all = W.seesProfile(c.access, u), now = c.user && !mine ? C.watching(c.user.id, "member", u.id) : 0;
  const title = u.title || C.rankFor(C.ranks(), u.post_count);
  return { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" }, body: html`<div class="who">${avatar(u as any, "l")}<div><p class="name"><b>${u.username}</b>${u.is_staff ? html` <span class="tag team">${tr(u.group_name)}</span>` : ""}${isBanned(u) && html` <span class="tag bad">Banned</span>`}</p>${title && html`<p>${title}</p>`}
    ${formerly(c, u)}<p class="hint">Joined ${shortDate(u.created_at)}</p>${W.seesOnline(c.access, u) && html`<p class="hint">Last seen: ${when(u.last_seen_at)}</p>`}</div></div>
    <dl class="stats"><div><dt>Posts</dt><dd>${fmt(u.post_count)}</dd></div>${all && html`<div><dt>Reactions</dt><dd>${fmt(reactionsOf(u.id))}</dd></div><div><dt>Solutions</dt><dd>${fmt(solutionsOf(u.id))}</dd></div>`}</dl>
    <div class="row"><a class="btn small" href="${page}">Profile</a>${!mine && c.access.fine("message") && W.mayWrite(c.access, u) && html`<a class="btn quiet small" href="/messages/new?to=${encodeURIComponent(u.username)}">Send message</a>`}
      ${c.user && !mine && html`<form method="post" action="/watch"><input type="hidden" name="kind" value="member"><input type="hidden" name="ref" value="${u.id}"><button class="btn quiet small" name="level" value="${now ? 0 : 1}" title="${now ? tr("Back to normal") : tr("Hear about every new topic")}">${now > 0 ? tr("Following") : now < 0 ? tr("Muted") : tr("Follow")}</button></form>`}</div>`.s };
});

/* ---------- Name ---------- */

const mayRename = () => settings().nameChange === "1";
const shownFor = () => { const days = Number(settings().nameShow); return days ? tr`Your profile shows the old name for ${plural(days, "day", "days")}.` : tr("The old name isn't shown on your profile, but the team can see it."); };
function namePage(c: Ctx, error = "", value = ""): Raw {
  const u = c.need(), next = N.nextChange(u), old = N.oldNames(u.id);
  return layout(c, { title: tr("Name"), narrow: true, body: html`<p><a href="/account">All settings</a></p><h1>Name</h1>${problem(error)}
    ${!mayRename() ? html`<p class="empty panel">Your name is <b>${u.username}</b>. Members can't change their name here themselves. Ask the team if you need another one.</p>`
    : next ? html`<p class="empty panel">Your name is <b>${u.username}</b>. You can change it again after ${fullDate(next)}.</p>`
    : html`<form method="post" action="/account/name" class="panel form"><p>Your name is <b>${u.username}</b>.</p>
      ${field({ label: tr("New name"), name: "username", value, hint: tr("3 to 24 characters."), attrs: 'required maxlength="24" autocomplete="username"' })}
      <ul class="checks"><li>${shownFor()}</li><li>It stays reserved for you, so nobody else can pose as you. Mentions of it still lead to you.</li><li>In texts others wrote, the old name stays.</li>${Number(settings().nameWait) > 0 && html`<li>${tr`The next change is possible after ${plural(Number(settings().nameWait), "day", "days")}.`}</li>`}</ul>
      ${reauthFields(u, "name")}<button class="btn">Change name</button></form>`}
    ${old.length > 0 && html`<h2>Earlier names</h2><ul class="people one panel">${old.map((o) => html`<li><p><b>${o.name}</b><span>until ${fullDate(o.changed_at)}${o.by_id !== null && html`, changed by the administrators`}</span></p></li>`)}</ul>`}` });
}
get("/account/name", (c) => c.html(namePage(c)));
post("/account/name", async (c) => {
  const u = c.need(), f = await c.form(), name = f.str("username", 60);
  if (!mayRename()) throw new HttpError(403, "Members can't change their name here themselves.");
  const wrong = () => N.nextChange(u) ? "You changed your name not long ago." : name === db.value("SELECT username FROM users WHERE id = ?", u.id) ? "That is already your name." : checkName(name, u.id) || checkReserved(name);
  const error = wrong() || await reauth(u, f) || wrong(); // once more, because checking the password takes a moment
  if (error) return c.html(namePage(c, error, name), 422);
  N.rename(u, name);
  return c.redirect("/account/name", tr`Your name is now ${name}.`);
});

/* ---------- Name, for administrators ---------- */

const memberOr404 = (c: Ctx) => { const u = db.get("SELECT * FROM users WHERE id = ? AND deleted_at IS NULL", c.id); if (!u) throw notFound(); return u; };
function adminName(c: Ctx, u: Row, error = "", value = ""): Raw {
  const old = N.oldNames(u.id);
  return adminPage(c, tr("Members"), html`<p><a href="/admin/members?name=${encodeURIComponent(u.username)}">Back to the members</a></p><h2>${tr`Name of ${u.username}`}</h2>${problem(error)}
    <form method="post" action="/admin/members/${u.id}/name" class="panel form">${field({ label: tr("New name"), name: "username", value, hint: tr("3 to 24 characters. Names that are reserved at sign-up are fine here."), attrs: 'required maxlength="24" autocomplete="off"' })}
      <p class="hint">${mailEnabled ? tr("The member gets a notification and an email, and logs in with the new name from then on.") : tr("The member gets a notification and logs in with the new name from then on.")}</p><button class="btn">Change name</button></form>
    <h2>Earlier names</h2>${old.length ? html`<ul class="people one panel">${old.map((o) => html`<li><p><b>${o.name}</b><span>until ${fullDate(o.changed_at)}, ${o.by_id === null ? tr("changed by the member") : tr("changed by the administrators")}</span></p>
      <form method="post" action="/admin/members/${u.id}/name/${o.id}/release" data-confirm="Forget the name “${o.name}”? Anybody can take it then."><button class="btn quiet small">Forget<span class="sr"> ${o.name}</span></button></form></li>`)}</ul>
      <p class="hint">These names are reserved. Once forgotten, a name disappears from the profile, and others can take it.</p>` : html`<p class="empty panel">None. The name was never changed.</p>`}`);
}
get("/admin/members/:id/name", (c) => { c.needAdmin(); const u = memberOr404(c); mustMayChange(c.access, u); return c.html(adminName(c, u)); });
post("/admin/members/:id/name", async (c) => {
  const me = c.needAdmin(), u = memberOr404(c), name = (await c.form()).str("username", 60);
  mustMayChange(c.access, u);
  const error = name === u.username ? "That is already the name." : checkName(name, u.id);
  if (error) return c.html(adminName(c, u, error, name), 422);
  N.rename(u, name, me.id);
  if (u.id !== me.id) C.alert(u.id, () => tr`The administrators changed your name from ${u.username} to ${name}`, "/account/name", "name");
  return c.redirect(`/admin/members/${u.id}/name`, tr`${u.username} is now called ${name}.`);
});
post("/admin/members/:id/name/:name/release", (c) => {
  const me = c.needAdmin(), u = memberOr404(c), old = db.get("SELECT * FROM old_names WHERE id = ? AND user_id = ?", Number(c.params.name) || 0, u.id);
  mustMayChange(c.access, u);
  if (!old || !N.release(u.id, old.id)) throw notFound();
  logAction(me.id, "Earlier name forgotten", u.username, url("member", u.id, u.username));
  return c.redirect(`/admin/members/${u.id}/name`, tr`${old.name} is free again.`);
});

/* ---------- Privacy ---------- */

get("/account/privacy", (c) => {
  const u = c.need(), n: number = db.value("SELECT COUNT(*) FROM watches WHERE user_id = ? AND kind = 'member' AND level = 1", u.id);
  const choice = (label: string, k: keyof typeof W.CHOICES, hint: string) => { const id = `f-${k}`; return html`<div class="field"><label for="${id}">${label}</label><select id="${id}" name="${k}" aria-describedby="h-${id}">${W.choicesFor(k).map(([v, l]) => html`<option value="${v}"${v === u[k] && raw(" selected")}>${tr(l)}</option>`)}</select><small id="h-${id}">${hint}</small></div>`; };
  return c.html(layout(c, { title: tr("Your privacy"), narrow: true, body: html`<p><a href="/account">All settings</a></p><h1>Your privacy</h1>
    <form method="post" action="/account/privacy" class="panel form">
      ${choice(tr("Who sees the details on my profile"), "see_profile", tr("Location, cover, about me, your answers in the profile, groups, badges, how many reactions and solutions you have, and the list of your recent posts."))}
      ${choice(tr("Who sees when I'm online and when I was last here"), "see_online", tr("Others don't find you in the list of members who are online."))}
      ${choice(tr("Who may write private messages to me"), "may_write", tr("Whoever you write to can always answer you."))}
      <p class="hint">${tr`“Members I follow” are those you chose to follow on their profile.`} <a href="/following">${n ? tr`You follow ${plural(n, "member", "members")}.` : tr("You don't follow anybody yet.")}</a></p>
      <button class="btn">Save</button></form>
    <section class="panel form"><h2>What these settings can't hide</h2><ul class="checks">
      <li>The team of this forum always sees everything here and can always write to you. It needs that to look after the forum.</li>
      <li>Your name, picture, title, main group, the day you joined and the number of your posts are visible to everyone who can see the forum.</li>
      <li>What you write can be read and found through the search by everyone who can see the forum it is in, together with the time.</li>
      <li>${tr("People who saw something before may remember it or have saved it.")}</li></ul>
      <p>To keep a single member away from you, open their profile and choose “Block”.</p></section>` }));
});
post("/account/privacy", async (c) => {
  const u = c.need(), f = await c.form();
  for (const [k, allowed] of Object.entries(W.CHOICES)) if ((allowed as readonly string[]).includes(f.str(k))) db.run(`UPDATE users SET ${k} = ? WHERE id = ?`, f.str(k), u.id);
  return c.redirect("/account/privacy", "Privacy settings saved.");
});

/* ---------- Notifications ---------- */

get("/account/notifications", (c) => {
  const u = c.need();
  const box = (name: string, on: unknown, label: string) => html`<td><input type="checkbox" name="${name}" aria-label="${label}"${on && raw(" checked")}></td>`;
  const always = html`<td><span class="hint">${tr("Always")}</span></td>`, never = html`<td><span aria-hidden="true">–</span><span class="sr">${tr("Not possible")}</span></td>`;
  return c.html(layout(c, { title: tr("Notifications"), narrow: true, body: html`<p><a href="/account">All settings</a></p><h1>What you hear about</h1>
    <form method="post" action="/account/notifications" class="panel form"><input type="hidden" name="all" value="1">
      <div class="scroll"><table class="rights notices"><thead><tr><th>What</th><th>${tr("Here")}</th>${mailEnabled && html`<th>${tr("Email")}</th>`}<th>${tr("Device")}</th></tr></thead><tbody>
      ${KINDS.map((k) => { const label = tr(k.label); return html`<tr><th scope="row">${label}</th>${k.here === false ? always : box(`here-${k.key}`, wants(u, "here", k.key), tr`${label}: here on the forum`)}
        ${mailEnabled && (k.mail ? box(k.mail, wants(u, "mail", k.key), tr`${label}: by email`) : always)}${box(`push-${k.key}`, wants(u, "push", k.key), tr`${label}: on your devices`)}</tr>`; })}
      ${mailEnabled && html`<tr><th scope="row">Once a week: the highlights of the forum</th>${never}${box("weekly", u.mail_weekly, tr("Once a week: the highlights of the forum"))}${never}</tr>`}</tbody></table></div>
      <ul class="checks"><li><b>Here:</b> behind the bell and in the list of notifications.</li>
        ${mailEnabled && html`<li><b>Email:</b> only if it is still unread after a few minutes, several together in one email.${!u.email_verified_at && html` You have to <a href="/account">confirm your address</a> first.`} Emails about the safety of your account always arrive.</li>`}
        <li><b>Device:</b> messages from the browsers you turned on <a href="#push">below</a>, even when the forum is closed.</li><li>What became of your reports is only shown here.</li></ul>
      <button class="btn">Save</button></form>${newsSection(u)}${pushSection(u)}` }));
});
post("/account/notifications", async (c) => {
  const u = c.need(), f = await c.form();
  db.tx(() => {
    if (mailEnabled) {
      for (const k of KINDS) if (k.mail) db.run(`UPDATE users SET mail_${k.mail} = ? WHERE id = ?`, f.has(k.mail) ? 1 : 0, u.id);
      // The first weekly letter comes a week after somebody asked for it.
      db.run("UPDATE users SET mail_weekly = ?, weekly_at = CASE WHEN mail_weekly = 0 THEN ? ELSE weekly_at END WHERE id = ?", f.has("weekly") ? 1 : 0, Date.now(), u.id);
    }
    if (!f.has("all")) return; // a page from before the update only knew about emails
    const off = (way: string, kinds: typeof KINDS) => kinds.filter((k) => !f.has(`${way}-${k.key}`)).map((k) => k.key).join(" ");
    db.run("UPDATE users SET here_off = ?, push_off = ? WHERE id = ?", off("here", KINDS.filter((k) => k.here !== false)), off("push", KINDS), u.id);
    // What was only sent by email and never opened would keep new replies in the same topic quiet
    for (const table of ["notifications", "alerts"]) db.run(`DELETE FROM ${table} WHERE user_id = ? AND hidden = 1 AND created_at < ?`, u.id, Date.now() - 3600_000);
  });
  return c.redirect("/account/notifications", "Notification settings saved.");
});
