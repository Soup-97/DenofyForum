/** First steps after the setup: name, email, forums, who may join. Every step can be skipped, and the guide stays in the menu. */
import { GUEST, defaultRights } from "../access.ts";
import { config, mailEnabled } from "../config.ts";
import { db } from "../db.ts";
import { logAction } from "../forum.ts";
import { get, post, type Ctx } from "../http.ts";
import { html, raw, type Raw } from "../html.ts";
import { languages, tr } from "../i18n.ts";
import { deliver } from "../mail.ts";
import { saveSettings, settings } from "../settings.ts";
import { plural } from "../util.ts";
import { adminPage } from "../views/admin.ts";
import { field, problem, select } from "../views/layout.ts";

interface Plan { title: string; text: string; icon: string; /** Only the team starts topics. */ team?: boolean; intro?: boolean; wishes?: boolean }
interface Suggestion { label: string; about: string; parts: { title: string; forums: Plan[] }[] }
const news: Plan = { title: "News", text: "What's new here. The team writes, everyone can answer.", icon: "news", team: true };
const hello: Plan = { title: "Introductions", text: "Say hello and tell us who you are.", icon: "hello", intro: true };
const other: Plan = { title: "Off topic", text: "Everything that fits nowhere else.", icon: "coffee" };
export const SUGGESTIONS: Record<string, Suggestion> = {
  small: { label: "Small community", about: "A few forums that suit almost everything", parts: [{ title: "Community", forums: [news, hello, { title: "General", text: "The place for everything about our topic.", icon: "chat" }, { title: "Questions and answers", text: "Ask, and help others.", icon: "help" }, other] }] },
  help: { label: "Help and support", about: "For a product, a program or a service", parts: [
    { title: "Welcome", forums: [news] },
    { title: "Help", forums: [{ title: "First steps", text: "Setting up and getting started.", icon: "rocket" }, { title: "Problems and solutions", text: "Something doesn't work? Describe it here.", icon: "wrench" }, { title: "Ideas and wishes", text: "What is missing? Vote for the ideas of others.", icon: "idea", wishes: true }] },
    { title: "Community", forums: [{ title: "Show and tell", text: "What you've made.", icon: "camera" }, other] }] },
  club: { label: "Club or association", about: "News, dates and everything around meeting", parts: [
    { title: "Our club", forums: [news, { title: "Dates and meetings", text: "Who comes, who brings what?", icon: "calendar" }, hello] },
    { title: "Exchange", forums: [{ title: "General", text: "The place for everything about our topic.", icon: "chat" }, { title: "Buy, sell, lend", text: "Offers and requests among members.", icon: "cart" }, other] }] },
  games: { label: "Games and teams", about: "For players who look for others", parts: [
    { title: "Welcome", forums: [news, hello] },
    { title: "Playing", forums: [{ title: "Looking for players", text: "Find people for the next round.", icon: "game" }, { title: "Tips and guides", text: "What helped you may help others.", icon: "book" }, { title: "Technical questions", text: "Installation, settings, hardware.", icon: "wrench" }] },
    { title: "Everything else", forums: [other] }] },
};
const plansOf = (set: Suggestion) => set.parts.flatMap((p, i) => p.forums.map((f, j) => ({ ...f, part: p.title, at: `${i}-${j}` })));

/** Steps this administrator can take: limited ones may not create forums. */
const steps = (c: Ctx) => ([["name", "Name and description"], ["mail", "Email"], ["forums", "First forums"], ["people", "Who may join"]] as [string, string][]).filter(([k]) => k !== "forums" || c.access.areas.has("forums"));

function frame(c: Ctx, step: string, body: Raw, error = ""): Raw {
  const all = steps(c), i = all.findIndex(([k]) => k === step), next = all[i + 1]?.[0] ?? "done";
  return adminPage(c, tr("First steps"), html`<ol class="steps" aria-label="Steps">${all.map(([k, l], n) => html`<li><a href="/admin/start?step=${k}"${k === step && raw(' aria-current="step"')}><b>${n + 1}</b>${tr(l)}</a></li>`)}</ol>${problem(error)}${body}
    ${step !== "done" && html`<div class="row"><a href="/admin/start?step=${next}">Skip this step</a>${settings().guide === "open" && html`<form method="post" action="/admin/start/end"><button class="plain link">Skip everything</button></form>`}</div><p class="hint">You can do all of this later. The guide stays in the menu of the administration.</p>`}`);
}

const namePage = (c: Ctx, error = "") => { const s = settings(); return frame(c, "name", html`<form method="post" action="/admin/start/name" class="panel form"><h2>What is your forum called?</h2>
  ${field({ label: tr("Forum name"), name: "name", value: s.name, attrs: 'required maxlength="40"' })}
  ${field({ label: tr("Description"), name: "tagline", value: tr(s.tagline), hint: tr("One sentence about what it's for. It stands on the first page, and search engines show it."), attrs: 'maxlength="120"' })}
  ${languages.size > 1 && select(tr("Language"), "language", [...languages.values()].map((l): [string, string] => [l.code, l.name]), s.language)}
  <button class="btn">Save and continue</button></form>`, error); };

const mailPage = (c: Ctx, error = "", sent = false) => frame(c, "mail", html`<section class="panel form"><h2>Can the forum send email?</h2>
  <p>It needs email to confirm addresses, for forgotten passwords, and to tell members about replies.</p>
  ${mailEnabled ? html`<p>${config.smtpUrl ? html`Set up: sent through <b>${new URL(config.smtpUrl).hostname}</b> from ${config.mailFrom}.` : html`Development mode: mails are written to <code>${config.mailDir}</code> and not sent.`}</p>
    ${sent && html`<p class="note ok" role="status">Sent to ${c.user!.email}. Look into your inbox, and into the spam folder, too.</p>`}
    <form method="post" action="/admin/start/mail" class="row"><button class="btn${sent ? " quiet" : ""}">Send a test to ${c.user!.email}</button>${sent && html`<a class="btn" href="/admin/start?step=${steps(c)[2][0]}">It arrived, continue</a>`}</form>`
  : html`<p class="note">Not set up yet. That is done where the server runs, not here:</p><ol><li>Get the data of a mail server, for example from your email provider.</li><li>Set <code>SMTP_URL</code>, <code>MAIL_FROM</code> and <code>BASE_URL</code>.</li><li>Restart the forum and come back here for a test.</li></ol><p>Until then, everything works except what needs email. You can continue without it.</p>`}</section>`, error);

function forumsPage(c: Ctx, error = ""): Raw {
  const have = [...c.access.nodes.values()].filter((n) => n.type === "forum").length, key = Object.hasOwn(SUGGESTIONS, c.q("set")) ? c.q("set") : "small", set = SUGGESTIONS[key];
  return frame(c, "forums", html`${have > 0 && html`<p class="note">You already have ${plural(have, "forum", "forums")}. What you choose here is added to them.</p>`}
    <h2>Which forums do you need?</h2><p>Few forums are better than many empty ones. Start small, more can come at any time.</p>
    <nav class="doors" aria-label="Suggestions">${Object.entries(SUGGESTIONS).map(([k, x]) => html`<a class="panel" href="/admin/start?step=forums&set=${k}"${k === key && raw(' aria-current="true"')}><span><b>${tr(x.label)}</b><br><small>${tr(x.about)}</small></span></a>`)}</nav>
    <form method="post" action="/admin/start/forums" class="panel form"><input type="hidden" name="set" value="${key}">${set.parts.map((p, i) => html`<fieldset><legend>${tr(p.title)}</legend>${p.forums.map((f, j) => html`<div class="proposal"><input type="checkbox" name="on" value="${i}-${j}" id="on-${i}-${j}" aria-label="Create “${tr(f.title)}”" checked>
      <div>${field({ label: tr("Name"), name: `title-${i}-${j}`, value: tr(f.title), attrs: 'maxlength="80"' })}<p class="hint">${tr(f.text)}</p></div></div>`)}</fieldset>`)}
      <button class="btn">Create the forums</button></form><p><a href="/admin/forums">Or set up everything yourself</a></p>`, error);
}

const peoplePage = (c: Ctx, error = "") => { const s = settings(); return frame(c, "people", html`<form method="post" action="/admin/start/people" class="panel form"><h2>Who may join?</h2>
  ${select(tr("Registration"), "registration", [["1", tr("Open to everyone")], ["invite", tr("Only with an invitation")], ["0", tr("Closed")]], s.registration)}
  ${select(tr("Who can invite others"), "invites", [["staff", tr("Only the team")], ["regular", tr("The team and regular members")], ["members", tr("All members")]], s.invites)}
  ${select(tr("Approve new members' posts"), "approval", [["0", tr("Off: everything appears right away")], ["1", tr("First post is reviewed")], ["3", tr("First 3 posts are reviewed")], ["10", tr("First 10 posts are reviewed")]], s.approval)}
  <button class="btn">Save and finish</button></form>`, error); };

const donePage = (c: Ctx) => frame(c, "done", html`<h2>That's it. Your forum is ready.</h2><p>What many do next:</p><nav class="doors" aria-label="Next">${([
  ["/invites", "Invite the first people", "With a link that you send them", true], ["/admin/themes", "Choose a look", "Themes, colours and your logo", c.access.areas.has("looks")],
  ["/admin/pages", "Rules, privacy, imprint", "With texts to start from", c.access.areas.has("looks")], ["/account/security", "Secure your account", "Two-factor login or a passkey", true],
  ["/admin/system", "Check the server", "Backups and what is missing", c.access.isAdmin], ["/", "Look at the forum", "And write the first topic", true]] as [string, string, string, boolean][])
  .filter(([, , , ok]) => ok).map(([h, l, t]) => html`<a class="panel" href="${h}"><span><b>${tr(l)}</b><br><small>${tr(t)}</small></span></a>`)}</nav>`);

const PAGES: Record<string, (c: Ctx, error?: string) => Raw> = { name: namePage, mail: mailPage, forums: forumsPage, people: peoplePage, done: donePage };
get("/admin/start", (c) => {
  c.needAdmin();
  const step = Object.hasOwn(PAGES, c.q("step")) && (c.q("step") !== "forums" || c.access.areas.has("forums")) ? c.q("step") : "name";
  if (step === "done" && settings().guide === "open") saveSettings({ guide: "done" });
  return c.html(PAGES[step](c));
});
post("/admin/start/name", async (c) => {
  c.needAdmin();
  const f = await c.form(), name = f.str("name", 40), line = f.str("tagline", 120);
  if (!name) return c.html(namePage(c, "Enter a name."), 422);
  saveSettings({ name, ...(line === tr(settings().tagline) ? {} : { tagline: line }), ...(languages.has(f.str("language")) ? { language: f.str("language") } : {}) });
  return c.redirect("/admin/start?step=mail", "Saved.");
});
post("/admin/start/mail", async (c) => {
  const u = c.needAdmin();
  if (!mailEnabled) return c.redirect("/admin/start?step=mail");
  try { await deliver({ to: u.email, subject: tr`Test email from ${settings().name}`, text: tr`Hello ${u.username},\n\nif you can read this, sending email works.\n` }); }
  catch (e) { return c.html(mailPage(c, tr`Sending failed: ${e instanceof Error ? e.message : String(e)}`), 502); }
  return c.html(mailPage(c, "", true));
});
post("/admin/start/forums", async (c) => {
  c.needAdmin(["forums"]);
  const f = await c.form(), set = Object.hasOwn(SUGGESTIONS, f.str("set")) ? SUGGESTIONS[f.str("set")] : undefined, on = new Set(f.all("on"));
  const wanted = set ? plansOf(set).filter((x) => on.has(x.at)).map((x) => ({ ...x, name: f.str(`title-${x.at}`, 80) || tr(x.title) })) : [];
  if (!wanted.length) return c.html(forumsPage(c, "Choose at least one forum, or skip this step."), 422);
  db.tx(() => {
    const at = new Map<string, number>(), groups = db.all("SELECT * FROM groups WHERE is_admin = 0");
    let position: number = db.value("SELECT COALESCE(MAX(position), 0) FROM nodes");
    for (const x of wanted) {
      if (!at.has(x.part)) at.set(x.part, db.run("INSERT INTO nodes (type, title, position) VALUES ('category', ?, ?)", tr(x.part), ++position).id);
      const id = db.run("INSERT INTO nodes (type, title, description, parent_id, position, icon, voting) VALUES ('forum', ?, ?, ?, ?, ?, ?)", x.name, tr(x.text), at.get(x.part)!, ++position, x.icon, x.wishes ? 1 : 0).id;
      for (const g of groups) { const r = defaultRights(g), may = g.id !== GUEST; db.run("INSERT INTO permissions (node_id, group_id, view, topic, reply, moderate) VALUES (?, ?, 1, ?, ?, ?)", id, g.id, may && (!x.team || g.is_staff) ? 1 : 0, may ? 1 : 0, r.moderate && (c.access.isAdmin || c.access.group.is_staff) ? 1 : 0); }
      if (x.intro && settings().introForum === "0") saveSettings({ introForum: String(id) });
      logAction(c.user!.id, "Forum created", x.name, `/admin/forums/${id}`);
    }
  });
  return c.redirect("/admin/start?step=people", tr`${plural(wanted.length, "forum", "forums")} created.`);
});
post("/admin/start/people", async (c) => {
  c.needAdmin();
  const f = await c.form();
  saveSettings({ registration: ["0", "invite"].includes(f.str("registration")) ? f.str("registration") : "1", invites: ["members", "regular"].includes(f.str("invites")) ? f.str("invites") : "staff", approval: String(Math.min(Math.max(0, f.int("approval")), 100)), ...(settings().guide === "open" ? { guide: "done" } : {}) });
  return c.redirect("/admin/start?step=done", "Saved.");
});
post("/admin/start/end", (c) => { c.needAdmin(); saveSettings({ guide: "done" }); return c.redirect("/admin", "You'll find the first steps in the menu whenever you want them."); });
