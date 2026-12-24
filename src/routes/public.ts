/** Rules, privacy, imprint, contact, and reports of illegal content. All of it works without an account. */
import { tr, trPairs } from "../i18n.ts";
import { teamBox } from "./tools.ts";
import { get, HttpError, notFound, post, type Ctx } from "../http.ts";
import { html, raw } from "../html.ts";
import { db } from "../db.ts";
import { config } from "../config.ts";
import { HOUR, Limiter, plural, fullDate } from "../util.ts";
import { field, layout, problem, select, when, editor } from "../views/layout.ts";
import { logAction } from "../forum.ts";
import { settings } from "../settings.ts";
import * as P from "../pages.ts";
import * as C from "../cases.ts";
import { adminPage } from "./admin.ts";
import { ownList } from "./own-pages.ts";

/* ---------- Pages ---------- */

const agreeForm = (c: Ctx) => c.access.mustAgree && html`<form method="post" action="/rules/agree" class="panel form"><p>Please agree to these rules to keep writing here.</p><button class="btn">I agree to the rules</button></form>`;
for (const slug of ["rules", "privacy", "imprint"]) get(`/${slug}`, (c) => {
  const p = P.page(slug);
  if (!p) throw notFound();
  const title = tr(P.PAGES[slug].title);
  return c.html(layout(c, { title, narrow: true, meta: { description: `${title} of ${settings().name}` }, body: html`<h1>${title}</h1><div class="prose page">${raw(p.html)}</div>
    <p class="hint">Last changed on ${fullDate(p.updated_at)}</p>${slug === "rules" && agreeForm(c)}` }));
});
post("/rules/agree", (c) => {
  P.agree(c.need().id);
  return c.redirect("/", "Thanks. You can write again.");
});

/* ---------- Contact and reports ---------- */

const perIp = new Limiter(5, HOUR), perEmail = new Limiter(3, 24 * HOUR);
const EMAIL = /^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/;
interface Values { name?: string; email?: string; text?: string; target?: string; category?: string }
const trap = () => html`<div class="trap" aria-hidden="true"><label>Leave this field empty <input name="website" tabindex="-1" autocomplete="off"></label></div>`;
const person = (c: Ctx, v: Values, required: boolean) => html`${field({ label: tr("Your name"), name: "name", value: v.name ?? c.user?.username, attrs: `${required ? "required " : ""}autocomplete="name" maxlength="100"` })}
  ${field({ label: tr("Your email address"), name: "email", type: "email", value: v.email ?? c.user?.email, hint: tr("Only used to answer you."), attrs: `${required ? "required " : ""}autocomplete="email" maxlength="200"` })}`;

/** Honeypot, then limits. Returns an error message or an empty string. */
function limit(c: Ctx, email: string): string {
  if (perIp.blocked(c.net) || (email && perEmail.blocked(email.toLowerCase()))) return "You've sent several messages already. Try again later.";
  perIp.hit(c.net);
  if (email) perEmail.hit(email.toLowerCase());
  return "";
}

const contactPage = (c: Ctx, v: Values = {}, error = "") => layout(c, { title: tr("Contact"), narrow: true, meta: { description: tr`Get in touch with ${settings().name}` }, body: html`<h1>Contact</h1>
  ${raw(P.page("contact")?.html ? `<div class="prose page">${P.page("contact")!.html}</div>` : "")}${problem(error)}
  <form method="post" action="/contact" class="panel form"><p>Your message goes to the administrators. To report illegal content, use <a href="/report">this form</a>.</p>
    ${person(c, v, true)}<div class="field"><label for="f-text">Message</label><textarea id="f-text" name="text" rows="6" maxlength="5000" required>${"\n"}${v.text ?? ""}</textarea></div>${trap()}
    <button class="btn">Send message</button></form>` });
get("/contact", (c) => c.html(contactPage(c)));
post("/contact", async (c) => {
  const f = await c.form();
  const v = { name: f.str("name", 100), email: f.str("email"), text: f.text("text").slice(0, 5000) };
  let error = f.str("website") ? "That didn't work. Try again." : !v.name || !v.text ? "Enter your name and a message." : !EMAIL.test(v.email) ? "Enter a valid email address." : "";
  if (error) return c.html(contactPage(c, v, error), 422);
  if ((error = limit(c, v.email))) return c.html(contactPage(c, v, error), 429);
  return c.redirect(`/case/${C.open({ ...v, kind: "contact", userId: c.user?.id ?? null }).token}`);
});

const reportPage = (c: Ctx, v: Values = {}, error = "") => layout(c, { title: tr("Report illegal content"), narrow: true, meta: { description: tr`Report illegal content on ${settings().name}` }, body: html`<h1>Report illegal content</h1>
  <p>Use this form if you believe something here is against the law. You don't need an account. For posts that are only rude or off topic, log in and use “Report” below the post.</p>${problem(error)}
  <form method="post" action="/report" class="panel form">
    ${field({ label: tr("Address of the content"), name: "target", value: v.target, hint: tr("Copy it from the address bar, or click the number at the top right of a post and copy that."), attrs: 'required maxlength="500"' })}
    ${select(tr("What is it about?"), "category", [["", tr("Please choose")], ...trPairs(Object.entries(C.CATEGORIES))], v.category ?? "")}
    <div class="field"><label for="f-text">Why do you think it is illegal?</label><textarea id="f-text" name="text" rows="6" maxlength="5000" required>${"\n"}${v.text ?? ""}</textarea></div>
    ${person(c, v, false)}<p class="hint">We need your name and email address, except for reports about the sexual abuse of children, which you can send without them. The author does not learn who reported the content.</p>
    <label class="check"><input type="checkbox" name="faith" required> I believe in good faith that what I wrote here is correct and complete.</label>${trap()}
    <button class="btn">Send report</button></form>` });
get("/report", (c) => c.html(reportPage(c, { target: Number(c.q("post")) ? `${config.siteUrl}/post/${Number(c.q("post"))}` : "" })));
post("/report", async (c) => {
  const f = await c.form();
  const v = { name: f.str("name", 100), email: f.str("email"), text: f.text("text").slice(0, 5000), target: f.str("target", 500), category: f.str("category") };
  const anonymous = v.category === "child";
  let error = f.str("website") ? "That didn't work. Try again." : !v.target ? "Enter the address of the content." : !Object.hasOwn(C.CATEGORIES, v.category) ? "Choose what it is about."
    : !v.text ? "Explain why you think the content is illegal." : !anonymous && !v.name ? "Enter your name." : (v.email || !anonymous) && !EMAIL.test(v.email) ? "Enter a valid email address."
    : !f.has("faith") ? "Please confirm that your report is correct and complete." : "";
  if (error) return c.html(reportPage(c, v, error), 422);
  if ((error = limit(c, v.email))) return c.html(reportPage(c, v, error), 429);
  // Someone who reports without a name should stay unknown, even when logged in.
  const userId = anonymous && !v.email ? null : c.user?.id ?? null;
  return c.redirect(`/case/${C.open({ ...v, kind: "illegal", userId }).token}`);
});

get("/case/:token", (c) => {
  const x = C.byToken(c.params.token);
  if (!x) throw notFound();
  const illegal = x.kind === "illegal";
  return c.html(layout(c, { title: illegal ? "Your report" : "Your message", narrow: true, body: html`<h1>${illegal ? tr("Your report") : tr("Your message")}</h1>
    <p class="note ok" role="status">${x.answered_at ? tr("We have answered. You can read the answer below.") : illegal ? tr("We received your report. A person will look at it.") : tr("We received your message. A person will look at it.")}</p>
    ${!x.answered_at && html`<p><b>Keep the address of this page.</b> The answer will appear here${x.email && config.smtpUrl && html` and be sent to ${x.email}`}. Anyone who has the address can read this page.</p>`}
    <section class="panel form"><h2>What you sent</h2>${illegal && html`<p>${tr(C.CATEGORIES[x.category] ?? "")}: ${x.target}</p>`}<p class="pre">${x.text}</p><p class="hint">Sent ${when(x.created_at)}</p></section>
    ${x.answered_at && html`<section class="panel form"><h2>Our answer</h2>${illegal && html`<p><b>${tr(C.OUTCOMES[x.outcome])}</b></p>`}<p class="pre">${x.answer}</p>
      <p class="hint">Answered ${when(x.answered_at)} by a person, not automatically.${illegal && html` If you disagree, <a href="/contact">write to us</a>. You can also take the matter to an authority or a court.`}</p></section>`}` }));
});

/* ---------- For the team ---------- */

/** Shown at the top of the moderation page. */
export function caseList(c: Ctx) {
  const list = C.waiting(c.access);
  return list.length > 0 && html`<h2>Reports of illegal content and messages</h2>${list.map((x) => html`<article class="panel form report"><h3>${x.kind === "illegal" ? tr`Illegal content? ${tr(C.CATEGORIES[x.category] ?? "")}` : tr("Contact form")}</h3>
    <p class="hint">${x.name || tr("Without a name")}${x.email && html`, ${x.email}`}, ${when(x.created_at)}</p>${x.kind === "illegal" && html`<p>${x.post_id ? html`<a href="/post/${x.post_id}">${x.target}</a>` : x.target}${!!x.gone && html` <span class="tag">Already removed</span>`}</p>`}
    <p class="pre">${x.text}</p>${x.body && html`<blockquote>${x.author} wrote: ${x.body.slice(0, 600)}</blockquote>`}
    ${x.post_id && !x.gone && html`<p><a class="btn quiet" href="/post/${x.post_id}/remove">Remove the content first</a></p>`}${teamBox(c, `case:${x.id}`)}
    <form method="post" action="/mod/case/${x.id}">${x.kind === "illegal" && html`<fieldset><legend>Your decision</legend><label class="check"><input type="radio" name="outcome" value="removed" required> The content was removed</label><label class="check"><input type="radio" name="outcome" value="kept"> The content stays</label></fieldset>`}
      <div class="field"><label for="c-${x.id}">Answer${x.kind === "illegal" ? tr(", with reasons") : ""}</label><textarea id="c-${x.id}" name="answer" rows="4" maxlength="5000" required></textarea></div><button class="btn">Send answer</button></form></article>`)}`;
}
post("/mod/case/:id", async (c) => {
  const me = c.needStaff();
  const x = C.waitingCase(c.access, c.id);
  if (!x) throw notFound("This doesn't exist or was already answered.");
  const f = await c.form();
  const error = C.answer(x, me.id, f.str("outcome"), f.text("answer").slice(0, 5000));
  if (error) throw new HttpError(422, error);
  return c.redirect("/mod", "Answer sent.");
});

/* ---------- Admin ---------- */

get("/admin/pages", (c) => {
  c.needAdmin();
  const live = P.published();
  return c.html(adminPage(c, tr("Pages"), html`${ownList()}<h2>Rules and legal pages</h2><p>These pages are linked at the bottom of every page once they have text. The starting texts are a help, not legal advice.</p>
    <ul class="hits panel">${Object.entries(P.PAGES).map(([slug, p]) => html`<li><h3><a href="/admin/pages/${slug}">${tr(p.title)}</a> <span class="tag${live.has(slug) ? " good" : ""}">${live.has(slug) ? tr("Published") : slug === "contact" ? tr("Form only") : tr("Not published")}</span></h3><p>${tr(p.hint)}</p></li>`)}</ul>`));
});
function pageForm(c: Ctx, slug: string, body?: string, error = "") {
  const info = Object.hasOwn(P.PAGES, slug) ? P.PAGES[slug] : undefined;
  if (!info) throw notFound();
  const old = P.page(slug);
  const text = body ?? old?.body ?? info.starter;
  const members: number = slug === "rules" ? db.value("SELECT COUNT(*) FROM users WHERE deleted_at IS NULL") : 0;
  return adminPage(c, info.title, html`<h2>${tr(info.title)}</h2>${problem(error)}
    ${!old && !body && text && html`<p class="note">This is a starting text. ${text.includes("[[") && tr("Fill in the parts in [[double brackets]]. ")}Read all of it and change what doesn't fit. It is not legal advice.</p>`}
    <form method="post" class="panel form">${editor(text, "", info.title, "body", false)}
      ${slug === "rules" && html`<label class="check"><input type="checkbox" name="again"${!old && raw(" checked")}> Ask existing members (${plural(members, "account", "accounts")}) to agree before they write again</label>`}
      <div class="row"><button class="btn">Publish</button><a class="btn quiet" href="/admin/pages">Cancel</a></div><p class="hint">Save an empty text to take the page offline.</p></form>`);
}
get("/admin/pages/:slug", (c) => { c.needAdmin(); return c.html(pageForm(c, c.params.slug)); });
post("/admin/pages/:slug", async (c) => {
  const me = c.needAdmin();
  const { slug } = c.params;
  if (!Object.hasOwn(P.PAGES, slug)) throw notFound();
  const f = await c.form();
  const body = f.text("body");
  const error = P.savePage(slug, body, f.has("again"));
  if (error) return c.html(pageForm(c, slug, body, error), 422);
  logAction(me.id, body ? "Page published" : "Page taken offline", P.PAGES[slug].title, "/admin/pages");
  return c.redirect("/admin/pages", body ? "Page published." : "Page taken offline.");
});
