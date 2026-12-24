/** Warnings, removals with a reason, objections, spam clean-up and blocking. */
import { tr } from "../i18n.ts";
import { get, post, forbidden, notFound, HttpError, type Ctx } from "../http.ts";
import { html, type Raw } from "../html.ts";
import { db, type Row } from "../db.ts";
import { fullDate, plural, shortDate, url } from "../util.ts";
import { field, layout, problem, select, when } from "../views/layout.ts";
import { adminPage } from "./admin.ts";
import * as M from "../moderation.ts";

/** The member a team member wants to act on. */
export function target(c: Ctx): Row {
  const me = c.needStaff();
  const u = db.get("SELECT u.*, (g.is_staff OR g.areas <> '') is_staff FROM users u JOIN groups g ON g.id = u.group_id WHERE u.id = ?", c.id);
  if (!u || u.deleted_at) throw notFound("This member doesn't exist.");
  if (u.id === me.id || (u.is_staff && !c.access.isAdmin)) throw forbidden("You can't do this with this member.");
  return u;
}
const home = (u: Row) => url("member", u.id, u.username);

/* ---------- Warnings, bans, spam ---------- */

function quoted(c: Ctx, id: number, userId: number): Row | undefined {
  const p = id ? db.get("SELECT p.*, t.title, t.forum_id FROM posts p JOIN topics t ON t.id = p.topic_id WHERE p.id = ? AND p.user_id = ?", id, userId) : undefined;
  return p && c.access.can("view", p.forum_id) ? p : undefined;
}
const warnPage = (c: Ctx, u: Row, p?: Row, error = "") => layout(c, { title: tr`Warn ${u.username}`, narrow: true, body: html`<h1>Warn ${u.username}</h1>${problem(error)}
  <p>${u.username} currently has ${plural(M.activePoints(u.id), "point", "points")}. ${M.banRules().map((r) => tr`${r.points} points: ${r.days ? tr`banned for ${plural(r.days, "day", "days")}` : tr("permanent ban")}. `)}</p>
  ${p && html`<blockquote><b>${p.title}</b><br>${p.body.slice(0, 400)}</blockquote>`}
  <form method="post" action="/member/${u.id}/warn" class="panel form"><input type="hidden" name="post" value="${p?.id ?? ""}">
    ${select(tr("What happened"), "type", M.warningTypes().map((t): [number, string] => [t.id, `${tr(t.title)} (${plural(t.points, "point", "points")}, ${t.days ? tr`expires after ${plural(t.days, "day", "days")}` : tr("never expires")})`]), "")}
    <div class="field"><label for="f-reason">Reason</label><textarea id="f-reason" name="reason" rows="4" maxlength="1000" required aria-describedby="h-reason"></textarea><small id="h-reason">${u.username} will read this. Say what went wrong and what you expect.</small></div>
    <button class="btn">Send warning</button></form>` });
get("/member/:id/warn", (c) => { const u = target(c); return c.html(warnPage(c, u, quoted(c, Number(c.q("post")) || 0, u.id))); });
post("/member/:id/warn", async (c) => {
  const u = target(c);
  const f = await c.form();
  const p = quoted(c, f.int("post"), u.id);
  const type = db.get("SELECT * FROM warning_types WHERE id = ?", f.int("type"));
  const reason = f.text("reason").slice(0, 1000);
  if (!type || !reason) return c.html(warnPage(c, u, p, "Choose what happened and give a reason."), 422);
  const banned = M.warn(u, c.user!.id, type, reason, p?.id ?? null);
  return c.redirect(home(u), banned ? tr`${u.username} was warned and is now banned, following the rules for points.` : tr`${u.username} was warned.`);
});
post("/member/:id/ban", async (c) => {
  const u = target(c);
  const f = await c.form();
  const reason = f.str("reason");
  if (!reason) throw new HttpError(422, "Give a reason for the ban.");
  M.ban(u, c.user!.id, Math.min(Math.max(0, f.int("days")), 3650), reason);
  return c.redirect(home(u), tr`${u.username} is banned.`);
});
post("/member/:id/unban", (c) => {
  const u = target(c);
  M.unban(u, c.user!.id);
  return c.redirect(home(u), "Ban lifted.");
});
post("/member/:id/spam", (c) => {
  const u = target(c);
  if (u.is_staff || (!M.looksNew(u) && !c.access.isAdmin)) throw forbidden("Only administrators can do this with long-standing members.");
  M.removeSpammer(u, c.user!.id);
  return c.redirect(home(u), tr`Everything by ${u.username} was removed and the account is banned.`);
});

/* ---------- Blocking ---------- */

post("/member/:id/block", async (c) => {
  const me = c.need();
  const on = (await c.form()).str("on") === "1";
  const u = db.get("SELECT u.*, (g.is_staff OR g.areas <> '') is_staff FROM users u JOIN groups g ON g.id = u.group_id WHERE u.id = ? AND u.deleted_at IS NULL", c.id);
  if (!u) throw notFound("This member doesn't exist.");
  if (!on) db.run("DELETE FROM blocks WHERE user_id = ? AND blocked_id = ?", me.id, u.id);
  else {
    if (u.id === me.id || u.is_staff) throw forbidden("You can't block team members or yourself.");
    db.run("INSERT OR IGNORE INTO blocks VALUES (?, ?)", me.id, u.id);
  }
  return c.redirect(home(u), on ? tr`You blocked ${u.username}. Their posts are collapsed and they can't message you.` : tr`You no longer block ${u.username}.`);
});

/* ---------- Decisions, as seen by the member ---------- */

const AFFECTED = "SELECT p.body, t.title FROM posts p JOIN topics t ON t.id = p.topic_id WHERE p.id = ?";
function decisionPage(c: Ctx, d: Row, action: string, error = ""): Raw {
  const p = d.post_id && db.get(AFFECTED, d.post_id);
  return layout(c, { title: tr("Decision by the moderators"), narrow: true, body: html`<h1>${M.what(d)}</h1>${problem(error)}
    ${d.withdrawn_at && html`<p class="note ok">This decision was withdrawn on ${shortDate(d.withdrawn_at)}.</p>`}
    <section class="panel form"><h2>Reason</h2><p class="pre">${d.reason}</p>
      ${p && html`<h2>What it is about</h2><blockquote><b>${p.title}</b><br><span class="pre">${p.body.slice(0, 2000)}</span></blockquote>`}
      <p class="hint">Decided ${when(d.created_at)}${d.parent_id ? tr(", automatically after a warning by a moderator") : tr(" by a moderator")}.${!!d.reported && tr(" Another member had reported the post.")}${
        d.kind === "warning" && ` ${d.ends_at ? tr`The points expire on ${shortDate(d.ends_at)}.` : tr("The points don't expire.")}`}</p></section>
    ${d.objection && html`<section class="panel form"><h2>Your objection</h2><p class="pre">${d.objection}</p>
      ${d.answered_at ? html`<h2>Answer</h2><p>${d.withdrawn_at ? tr("Your objection was accepted.") : tr("The decision stands.")}</p><p class="pre">${d.answer}</p>` : html`<p class="hint">A moderator will look at it and answer here.</p>`}</section>`}
    ${M.canObject(d) && html`<form method="post" action="${action}" class="panel form"><h2>Not right?</h2><div class="field"><label for="f-text">Tell us why the decision is wrong</label>
      <textarea id="f-text" name="text" rows="5" maxlength="3000" required aria-describedby="h-text"></textarea><small id="h-text">You can object once, until ${fullDate(d.created_at + M.OBJECTION_TIME)}.</small></div><button class="btn">Send objection</button></form>`}` });
}
const own = (c: Ctx) => {
  const d = db.get("SELECT * FROM decisions WHERE id = ? AND user_id = ?", c.id, c.need().id);
  if (!d) throw notFound();
  return d;
};
/** The secret link in the email also works for banned members, who can't log in. */
const byToken = (c: Ctx) => {
  const d = db.get("SELECT d.* FROM decisions d JOIN users u ON u.id = d.user_id WHERE d.token = ? AND u.deleted_at IS NULL", c.params.token);
  if (!d) throw notFound();
  return d;
};
async function objectTo(c: Ctx, d: Row, action: string) {
  const text = (await c.form()).text("text").slice(0, 3000);
  if (!M.canObject(d)) throw new HttpError(409, "You can't object to this decision anymore.");
  if (!text) return c.html(decisionPage(c, d, action, "Write a few words first."), 422);
  M.object(d, text);
  return c.redirect(action, "Thanks. A moderator will look at it.");
}
get("/decision/:id", (c) => {
  const d = own(c);
  db.run("UPDATE decisions SET read_at = COALESCE(read_at, ?) WHERE id = ?", Date.now(), d.id);
  return c.html(decisionPage(c, d, `/decision/${d.id}`));
});
post("/decision/:id", (c) => objectTo(c, own(c), `/decision/${c.id}`));
get("/objection/:token", (c) => c.html(decisionPage(c, byToken(c), `/objection/${c.params.token}`)));
post("/objection/:token", (c) => objectTo(c, byToken(c), `/objection/${c.params.token}`));

post("/mod/objection/:id", async (c) => {
  const me = c.need();
  const d = M.objectionFor(c.access, c.id);
  if (!d) throw notFound("This objection doesn't exist or was already answered.");
  const f = await c.form();
  const text = f.text("answer").slice(0, 3000);
  if (!text) throw new HttpError(422, "Write an answer for the member.");
  M.answer(d, me.id, f.str("action") === "withdraw", text);
  return c.redirect("/mod", "Answer sent.");
});

/* ---------- Admin: rules for warnings ---------- */

const rulesPage = (c: Ctx, error = "") => adminPage(c, tr("Warnings"), html`${problem(error)}<h2>Reasons for warnings</h2>
  <div class="panel scroll"><table><thead><tr><th>Reason</th><th>Points</th><th>Expires after</th><th><span class="sr">Actions</span></th></tr></thead><tbody>${M.warningTypes().map((t) => html`<tr><td>${tr(t.title)}</td><td>${t.points}</td><td>${t.days ? plural(t.days, "day", "days") : tr("Never")}</td>
    <td><form method="post" action="/admin/warnings/type/${t.id}/delete"><button class="btn quiet small">Delete</button></form></td></tr>`)}</tbody></table></div>
  <form method="post" action="/admin/warnings/type" class="panel form inline">${field({ label: tr("Reason"), name: "title", attrs: 'required maxlength="80"' })}${field({ label: tr("Points"), name: "points", type: "number", value: 1, attrs: 'required min="0" max="100"' })}
    ${field({ label: tr("Days until it expires"), name: "days", type: "number", value: 90, hint: tr("0 = never"), attrs: 'required min="0" max="3650"' })}<button class="btn">Add reason</button></form>
  <h2>Automatic bans</h2>
  <div class="panel scroll"><table><thead><tr><th>From</th><th>Ban</th><th><span class="sr">Actions</span></th></tr></thead><tbody>${M.banRules().map((r) => html`<tr><td>${plural(r.points, "point", "points")}</td><td>${r.days ? plural(r.days, "day", "days") : tr("Permanent")}</td>
    <td><form method="post" action="/admin/warnings/rule/${r.points}/delete"><button class="btn quiet small">Delete</button></form></td></tr>`)}</tbody></table></div>
  <form method="post" action="/admin/warnings/rule" class="panel form inline">${field({ label: tr("From points"), name: "points", id: "f-from", type: "number", attrs: 'required min="1" max="1000"' })}
    ${field({ label: tr("Ban for days"), name: "days", id: "f-ban", type: "number", hint: tr("0 = permanent"), attrs: 'required min="0" max="3650"' })}<button class="btn">Save rule</button></form>`);
const within = (n: number, min: number, max: number) => Math.min(Math.max(min, n), max);
get("/admin/warnings", (c) => { c.needAdmin(); return c.html(rulesPage(c)); });
post("/admin/warnings/type", async (c) => {
  c.needAdmin();
  const f = await c.form();
  if (!f.str("title")) return c.html(rulesPage(c, "Enter a reason."), 422);
  db.run("INSERT INTO warning_types (title, points, days) VALUES (?, ?, ?)", f.str("title", 80), within(f.int("points"), 0, 100), within(f.int("days"), 0, 3650));
  return c.redirect("/admin/warnings", "Reason added.");
});
post("/admin/warnings/type/:id/delete", (c) => {
  c.needAdmin();
  db.run("DELETE FROM warning_types WHERE id = ?", c.id);
  return c.redirect("/admin/warnings", "Reason deleted. Warnings already given stay.");
});
post("/admin/warnings/rule", async (c) => {
  c.needAdmin();
  const f = await c.form();
  db.run("INSERT OR REPLACE INTO ban_rules VALUES (?, ?)", within(f.int("points"), 1, 1000), within(f.int("days"), 0, 3650));
  return c.redirect("/admin/warnings", "Rule saved.");
});
post("/admin/warnings/rule/:id/delete", (c) => {
  c.needAdmin();
  db.run("DELETE FROM ban_rules WHERE points = ?", c.id);
  return c.redirect("/admin/warnings", "Rule deleted.");
});
