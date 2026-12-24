/** Administrators write to many members at once, and members decide about news by email. */
import { counted, tr } from "../i18n.ts";
import { get, post, notFound, HttpError, type Ctx, type Form } from "../http.ts";
import { html, raw, type Raw } from "../html.ts";
import { mailEnabled } from "../config.ts";
import { db, type Row } from "../db.ts";
import * as F from "../forum.ts";
import * as L from "../mailings.ts";
import { byMailToken } from "../mails.ts";
import { saveSettings, settings } from "../settings.ts";
import { fmt, HOUR, Limiter, plural, shortDate } from "../util.ts";
import { editor, field, layout, problem, userLink, when } from "../views/layout.ts";
import { adminPage } from "./admin.ts";

const wayName = (m: Row) => m.way === "email" ? m.kind === "news" ? tr("Email, news") : tr("Email, important notice") : m.kind === "news" ? tr("Private message, news") : tr("Private message, important notice");
const stateName = (m: Row) => ({ draft: tr("Draft"), sending: tr("Being sent"), stopped: tr("Stopped"), done: tr("Sent") } as Record<string, string>)[m.state];
const mailingOr404 = (c: Ctx, ...states: string[]): Row => {
  c.needAdmin();
  const m = L.mailing(c.id);
  if (!m) throw notFound("This message doesn't exist any more.");
  if (states.length && !states.includes(m.state)) throw new HttpError(409, "That is no longer possible. Reload the page.");
  return m;
};

get("/admin/mailings", (c) => {
  c.needAdmin();
  const list = L.mailings(), agreed: number = db.value("SELECT COUNT(*) FROM users WHERE news_at IS NOT NULL AND deleted_at IS NULL");
  return c.html(adminPage(c, tr("Messages to members"), html`<h2>Messages to members</h2><p>Write to all members or to some of them, as a private message or an email. You see how many get it before anything is sent.</p>
    <div class="row start"><a class="btn" href="/admin/mailings/new">New message</a></div>
    ${list.length ? html`<div class="panel scroll"><table><thead><tr><th>Subject</th><th>Kind</th><th>State</th><th class="right">Sent</th></tr></thead><tbody>${list.map((m) => html`<tr><td><a href="/admin/mailings/${m.id}">${m.title}</a><br><span class="hint">${m.username}, ${when(m.created_at)}</span></td>
      <td>${wayName(m)}</td><td>${stateName(m)}</td><td class="right">${m.state === "draft" ? "" : tr`${fmt(m.sent)} of ${fmt(m.people)}`}</td></tr>`)}</tbody></table></div>` : html`<p class="empty panel">Nothing sent yet.</p>`}
    ${mailEnabled ? html`<form method="post" action="/admin/mailings/settings" class="panel form"><h2>Emails</h2>
      <label class="check"><input type="checkbox" name="news"${settings().news === "1" && raw(" checked")} aria-describedby="h-news"> Offer news by email</label><small id="h-news" class="under">Members are asked at sign-up and in their settings whether they want news by email. The box is never ticked beforehand. Without this consent nobody gets news by email. ${tr`${plural(agreed, "member has", "members have")} agreed so far.`}</small>
      ${field({ label: tr("Emails per hour, at most"), name: "rate", type: "number", value: L.perHour(), hint: tr("Your mail provider knows how many are allowed. The rest waits its turn."), attrs: 'required min="1" max="20000"' })}<button class="btn">Save</button></form>` : html`<p class="hint">Email is not set up, so only private messages are possible.</p>`}`));
});
post("/admin/mailings/settings", async (c) => {
  const u = c.needAdmin(), f = await c.form();
  saveSettings({ news: f.has("news") ? "1" : "0", mailingRate: String(Math.min(Math.max(1, f.int("rate")), 20_000)) });
  F.logAction(u.id, "Settings changed", tr("Messages to members"), "/admin/mailings");
  return c.redirect("/admin/mailings", "Settings saved.");
});

type Draft = { id?: number; way: string; kind: string; title: string; body: string; filter: L.Filter };
const radio = (name: string, value: string, now: string, label: string, hint: string) => html`<label class="check"><input type="radio" name="${name}" value="${value}"${now === value && raw(" checked")}> <span>${label}<br><small>${hint}</small></span></label>`;
function writePage(c: Ctx, v: Draft, error = ""): Raw {
  const x = v.filter, number = (name: string, label: string, value: number | null) => field({ label, name, type: "number", value: value === null || (value === 0 && name !== "maxPosts") ? "" : value, attrs: 'min="0" max="1000000"' });
  const groups = db.all("SELECT id, name FROM groups WHERE id <> 1 ORDER BY id");
  return adminPage(c, tr("Messages to members"), html`<h2>${v.id ? tr("Change message") : tr("New message to members")}</h2>${problem(error)}<form method="post" action="${v.id ? `/admin/mailings/${v.id}/edit` : "/admin/mailings/new"}" class="panel form">
    <fieldset class="ask"><legend>How it arrives</legend>${radio("way", "message", v.way, tr("Private message"), tr("In the forum. Answers come to you."))}${mailEnabled && radio("way", "email", v.way, tr("Email"), tr("Only to confirmed addresses. As plain text, with a greeting at the beginning."))}</fieldset>
    <fieldset class="ask"><legend>What it is</legend>${radio("kind", "news", v.kind, tr("News"), tr("Everything that is nice to know: events, new forums, a look back. By email only for members who agreed to news, with a link to unsubscribe."))}
      ${radio("kind", "notice", v.kind, tr("Important notice about the forum"), tr("Only for what members must know: changed rules, a security problem, the forum moves or closes. It reaches everyone, also those who don't want news. Advertising in it is against the law in many countries."))}</fieldset>
    ${field({ label: tr("Subject"), name: "title", value: v.title, attrs: 'required minlength="3" maxlength="120"' })}${editor(v.body, "", tr("Text"))}<p class="hint">{name} becomes the name of the member.</p>
    <fieldset class="ask"><legend>Who gets it</legend><p class="hint">Leave everything empty for all members. Members who are banned never get it.</p>
      <div class="pick">${groups.map((g) => html`<label><input type="checkbox" name="group" value="${g.id}"${x.groups.includes(g.id) && raw(" checked")}> ${tr(g.name)}</label>`)}</div>
      <div class="inline two">${number("seenIn", tr("Seen in the last … days"), x.seenIn)}${number("notSeen", tr("Not seen for … days"), x.notSeen)}${number("joinedIn", tr("Joined in the last … days"), x.joinedIn)}${number("memberFor", tr("Member for at least … days"), x.memberFor)}${number("minPosts", tr("At least … posts"), x.minPosts)}${number("maxPosts", tr("At most … posts"), x.maxPosts)}</div></fieldset>
    <div class="row"><button class="btn">Continue to the preview</button><a class="btn quiet" href="${v.id ? `/admin/mailings/${v.id}` : "/admin/mailings"}">Cancel</a></div><p class="hint">Nothing is sent yet.</p></form>`);
}
function read(f: Form): Draft {
  const n = (k: string) => Math.min(Math.max(0, f.int(k)), 1_000_000);
  return { way: f.str("way") === "email" ? "email" : "message", kind: f.str("kind"), title: f.str("title", 400), body: f.text("body"),
    filter: { groups: f.ints("group").slice(0, 100), seenIn: n("seenIn"), notSeen: n("notSeen"), joinedIn: n("joinedIn"), memberFor: n("memberFor"), minPosts: n("minPosts"), maxPosts: f.str("maxPosts") === "" ? null : n("maxPosts") } };
}
const wrong = (v: Draft) => !["news", "notice"].includes(v.kind) ? "Choose whether these are news or an important notice." : v.way === "email" && !mailEnabled ? "Email is not set up." : F.checkTitle(v.title) || F.checkBody(v.body);

get("/admin/mailings/new", (c) => { c.needAdmin(); return c.html(writePage(c, { way: "message", kind: "", title: "", body: "", filter: L.NOBODY_LEFT_OUT })); });
post("/admin/mailings/new", async (c) => {
  const u = c.needAdmin(), v = read(await c.form()), error = wrong(v);
  if (error) return c.html(writePage(c, v, error), 422);
  const { id } = db.run("INSERT INTO mailings (by_id, way, kind, title, body, filter, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", u.id, v.way, v.kind, v.title, v.body, JSON.stringify(v.filter), Date.now());
  return c.redirect(`/admin/mailings/${id}`);
});
get("/admin/mailings/:id/edit", (c) => { const m = mailingOr404(c, "draft"); return c.html(writePage(c, { ...m, filter: L.filterOf(m) } as unknown as Draft)); });
post("/admin/mailings/:id/edit", async (c) => {
  const m = mailingOr404(c, "draft"), v = read(await c.form()), error = wrong(v);
  if (error) return c.html(writePage(c, { ...v, id: m.id }, error), 422);
  db.run("UPDATE mailings SET way = ?, kind = ?, title = ?, body = ?, filter = ?, by_id = ? WHERE id = ? AND state = 'draft'", v.way, v.kind, v.title, v.body, JSON.stringify(v.filter), c.user!.id, m.id);
  return c.redirect(`/admin/mailings/${m.id}`);
});

get("/admin/mailings/:id", (c) => {
  const m = mailingOr404(c), n = m.state === "draft" ? L.count({ ...m, by_id: c.user!.id }) : undefined, p = L.progress(m.id), all = p.waiting + p.sent + p.left, act = (path: string, label: string, look = "", confirm = "") =>
    html`<form method="post" action="/admin/mailings/${m.id}/${path}"${confirm && html` data-confirm="${confirm}"`}><button class="btn${look}">${label}</button></form>`;
  const some = (count: number, text: Raw | string) => count > 0 && html`<li>${text}</li>`;
  return c.html(adminPage(c, m.title, html`<p><a href="/admin/mailings">All messages to members</a></p><h2>${m.title}</h2><p class="hint">${wayName(m)}. ${m.username}, ${when(m.created_at)}</p>
    ${n ? html`<section class="panel form"><p class="big"><b>${fmt(n.get)}</b> ${counted(n.get, "member gets this", "members get this")}</p>
      ${n.fit > n.get && html`<p>${tr`${fmt(n.fit)} fit your choice, but some can't get it:`}</p><ul class="points">${some(n.unconfirmed, tr`${fmt(n.unconfirmed)} without a confirmed email address`)}${some(n.noConsent, tr`${fmt(n.noConsent)} who didn't agree to news by email`)}</ul>`}
      ${m.way === "email" && n.get > L.perHour() && html`<p class="hint">${tr`At ${fmt(L.perHour())} emails per hour this takes about ${plural(Math.max(1, Math.ceil(n.get / L.perHour())), "hour", "hours")}.`}</p>`}
      <div class="row">${n.get > 0 && act("send", tr`Send to ${plural(n.get, "member", "members")}`, "", tr("Send it now? What has arrived can't be taken back."))}${act("test", tr("Send a test to me"), " quiet")}<a class="btn quiet" href="/admin/mailings/${m.id}/edit">Change</a>${act("delete", tr("Delete"), " quiet", tr("Delete this draft?"))}</div></section>`
    : html`<section class="panel form"><p class="big"><b>${stateName(m)}</b></p><progress max="${all || 1}" value="${p.sent + p.left}" aria-label="${tr("Progress")}"></progress>
      <p>${tr`${fmt(p.sent)} of ${fmt(all)} sent.`}${p.waiting > 0 && ` ${tr`${fmt(p.waiting)} still to come.`}`}${p.left > 0 && ` ${tr`${fmt(p.left)} were left out, because they left, were banned or changed their mind in the meantime.`}`}${m.done_at && html`<br><span class="hint">Finished: ${when(m.done_at)}</span>`}</p>
      ${m.way === "email" && html`<p class="hint">“Sent” means handed over to the outgoing mail. What can't be delivered is in the error log under System.</p>`}
      <div class="row">${m.state === "sending" && act("stop", tr("Stop sending"), " danger")}${m.state === "stopped" && act("resume", tr("Send the rest"))}${m.state !== "sending" && act("delete", tr("Delete from this list"), " quiet", m.state === "stopped" ? tr("Delete it? The rest is never sent.") : "")}${m.state === "sending" && html`<a class="btn quiet" href="/admin/mailings/${m.id}">Reload</a>`}</div></section>`}
    <h2>Preview</h2>${m.way === "email" ? html`<pre class="panel form letter">${L.asText(m.body.replaceAll("{name}", c.user!.username))}</pre>` : html`<div class="panel form prose">${raw(F.render(m.body.replaceAll("{name}", c.user!.username)).html)}</div>`}`));
});
const tests = new Limiter(20, HOUR);
post("/admin/mailings/:id/test", (c) => {
  const m = mailingOr404(c, "draft"), u = c.user!;
  if (tests.blocked(String(u.id))) throw new HttpError(429, "Too many tests. Try again in an hour.");
  tests.hit(String(u.id));
  L.test({ ...m, title: tr`Test: ${m.title}`.slice(0, 120) }, u);
  return c.redirect(`/admin/mailings/${m.id}`, m.way === "email" ? tr`The test is on its way to ${u.email}.` : "The test is in your messages.");
});
post("/admin/mailings/:id/send", (c) => {
  const m = mailingOr404(c, "draft");
  if (m.way === "email" && !mailEnabled) throw new HttpError(422, "Email is not set up.");
  // Answers go to whoever pressed the button
  db.run("UPDATE mailings SET by_id = ? WHERE id = ?", c.user!.id, m.id);
  const n = L.start({ ...m, by_id: c.user!.id });
  F.logAction(c.user!.id, "Message to members sent", `${m.title} (${n})`, `/admin/mailings/${m.id}`);
  return c.redirect(`/admin/mailings/${m.id}`, tr`It is being sent to ${plural(n, "member", "members")}.`);
});
post("/admin/mailings/:id/stop", (c) => {
  const m = mailingOr404(c, "sending");
  L.stop(m.id); F.logAction(c.user!.id, "Message to members stopped", m.title, `/admin/mailings/${m.id}`);
  return c.redirect(`/admin/mailings/${m.id}`, "Stopped. Nobody else gets it unless you go on.");
});
post("/admin/mailings/:id/resume", (c) => {
  const m = mailingOr404(c, "stopped");
  L.goOn(m.id); F.logAction(c.user!.id, "Message to members sent", m.title, `/admin/mailings/${m.id}`);
  return c.redirect(`/admin/mailings/${m.id}`, "The rest is being sent.");
});
post("/admin/mailings/:id/delete", (c) => {
  const m = mailingOr404(c, "draft", "stopped", "done");
  db.run("DELETE FROM mailings WHERE id = ?", m.id);
  return c.redirect("/admin/mailings", "Deleted.");
});

/* ---------- Consent ---------- */

/** For the forms where accounts are created. Never ticked beforehand. */
export const newsBox = (on = false): Raw | false => L.offersNews() && html`<label class="check"><input type="checkbox" name="news"${on && raw(" checked")}> ${tr`Send me news from ${settings().name} by email, now and then. I can unsubscribe at any time.`}</label>`;
export const newsSection = (u: Row): Raw | false => mailEnabled && (L.offersNews() || !!u.news_at) && html`<form method="post" action="/account/news" class="panel form" id="news"><h2>News by email</h2>
  <label class="check"><input type="checkbox" name="news"${!!u.news_at && raw(" checked")}> ${tr`Send me news from ${settings().name} by email, now and then. I can unsubscribe at any time.`}</label>
  ${u.news_at ? html`<p class="hint">${tr`You agreed on ${shortDate(u.news_at)}.`}</p>` : ""}<p class="hint">Important notices about the forum itself, for example about security, arrive either way.</p><button class="btn">Save</button></form>`;
post("/account/news", async (c) => {
  const u = c.need(), on = (await c.form()).has("news");
  L.setNews(u.id, on && (L.offersNews() || !!u.news_at));
  return c.redirect("/account/notifications#news", on ? "You'll get news by email from now on." : "You won't get any more news by email.");
});
const GONE = "This link has expired or was already used.";
get("/unsubscribe/:token/news", (c) => {
  const u = byMailToken(c.params.token);
  if (!u) throw notFound(GONE);
  return c.html(layout(c, { title: tr("No more news"), narrow: true, body: html`<h1>No more news</h1><form method="post" class="panel form"><p>Stop sending news to <b>${u.username}</b>? Your other emails stay as they are.</p><button class="btn">Unsubscribe</button></form>` }));
});
// Mail programs call this with one click (RFC 8058), like the link for all emails
post("/unsubscribe/:token/news", (c) => {
  const u = byMailToken(c.params.token);
  if (!u) throw notFound(GONE);
  L.setNews(u.id, false);
  return c.redirect("/", "You won't get any more news by email.");
}, { crossSite: true });
