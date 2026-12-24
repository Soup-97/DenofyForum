import { asset, barColor, styleLink } from "../style.ts";
import { counted, language, languages, tr } from "../i18n.ts";
import { mayInvite } from "../community.ts";
import { current } from "../announcements.ts";
import type { Ctx } from "../http.ts";
import type { Row } from "../db.ts";
import { html, raw, type Raw } from "../html.ts";
import { mailEnabled } from "../config.ts";
import { settings } from "../settings.ts";
import { lonely, unreadConversations, unreadNotices } from "../forum.ts";
import { openCases } from "../moderation.ts";
import { head, type Meta } from "../seo.ts";
import { published } from "../pages.ts";
import { navLinks } from "../hooks.ts";
import { ago, fullDate, plural, url } from "../util.ts";

const PATHS: Record<string, string> = {
  bell: "M6 9a6 6 0 1 1 12 0c0 5 2 6 2 7H4c0-1 2-2 2-7M10 20a2 2 0 0 0 4 0",
  feed: "M5 5a14 14 0 0 1 14 14M5 11a8 8 0 0 1 8 8M6 18h.01",
  mail: "M3 6h18v12H3zM3 7l9 6 9-6",
  search: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M15.5 15.5 21 21",
  pin: "M9 3h6l-1 6 4 4H6l4-4zM12 13v8",
  lock: "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3",
  check: "M4 12.5 9.5 18 20 6.5",
  plus: "M12 5v14M5 12h14",
};
export const icon = (name: string) =>
  raw(`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${PATHS[name]}"/></svg>`);

export const when = (t: number) => html`<time datetime="${new Date(t).toISOString()}" title="${fullDate(t)}">${ago(t)}</time>`;

export function avatar(u: { id: number; username: string; avatar_at?: number | null }, size = "m"): Raw {
  if (u.avatar_at) return html`<img class="av av-${size}" src="/avatar/${u.id}?v=${u.avatar_at}" alt="" loading="lazy">`;
  return html`<span class="av av-${size} av-c${u.id % 6}" aria-hidden="true">${[...u.username].slice(0, 2).join("").toUpperCase()}</span>`;
}
export const userLink = (id: number, name: string) => html`<a class="user" href="${url("member", id, name)}">${name}</a>`;

/** Tally marks: show how much is new to this member. Groups of five, a plus above ten. */
export function tally(n: number): Raw {
  if (!n) return html``;
  const shown = Math.min(n, 10);
  let d = "";
  let x = 2;
  for (let i = 1; i <= shown; i++) {
    if (i % 5 === 0) { d += `M${x - 17} 12.5L${x - 1} 3.5`; x += 4; }
    else { d += `M${x} 2.5L${x + 0.6} 13.5`; x += 4; }
  }
  return html`<span class="tally" title="${plural(n, "new post", "new posts")}">${raw(
    `<svg viewBox="0 0 ${x} 16" width="${x}" height="16" aria-hidden="true"><path d="${d}"/></svg>`)}${n > 10 ? "+" : ""}<span class="sr">${plural(n, "new post", "new posts")}</span></span>`;
}

export function pager(c: Ctx, page: number, pages: number, label = "Pages"): Raw {
  if (pages < 2) return html``;
  const href = (n: number) => {
    const p = new URLSearchParams(c.url.searchParams);
    p.delete("quote");
    n === 1 ? p.delete("page") : p.set("page", String(n));
    return c.path + (p.size ? "?" + p : "");
  };
  const nums = [...new Set([1, page - 1, page, page + 1, pages])].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
  return html`<nav class="pager" aria-label="${label}">
    ${page > 1 && html`<a href="${href(page - 1)}" rel="prev">Previous</a>`}
    ${nums.map((n, i) => html`${i > 0 && n - nums[i - 1] > 1 && html`<span>…</span>`}${n === page
      ? html`<span class="now" aria-current="page">${n}</span>` : html`<a href="${href(n)}">${n}</a>`}`)}
    ${page < pages && html`<a href="${href(page + 1)}" rel="next">Next</a>`}
  </nav>`;
}

export const feedLink = (href: string, label: string) => html`<p class="feed"><a href="${href}">${icon("feed")}${label}</a></p>`;

export type Crumb = [href: string, label: string];
interface Page { title: string; body: Raw; crumbs?: Crumb[]; narrow?: boolean; topic?: { id: number; last: number };
  /** Pages that search engines may list. Everything without it is marked as not for them. */
  meta?: Meta }

export function layout(c: Ctx, p: Page): Raw {
  const s = settings();
  const u = c.user;
  const n = u ? unreadNotices(c.access) : 0;
  const m = u ? unreadConversations(u.id) : 0;
  const cases = u && c.access.moderatesAny ? openCases(c.access) + lonely(c.access).length : 0;
  const pages = published(), look = styleLink(c.path !== "/admin/style"), logo = asset("logo"), icon512 = asset("icon");
  const nav = (href: string, label: string, on = c.path.startsWith(href)) => html`<a href="${href}"${on && raw(' aria-current="page"')}>${label}</a>`;
  return html`<html lang="${language()}" data-accent="${s.accent}" data-theme="${u?.theme ?? "auto"}" data-size="${u?.font_size ?? "m"}">
<head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${p.title === s.name ? p.title : `${p.title} – ${s.name}`}</title>
  ${head(p.title, c.path, c.page, p.meta)}
  ${icon512 ? html`<link rel="icon" href="${icon512}" type="image/png">` : html`<link rel="icon" href="/static/icon.svg" type="image/svg+xml">`}<link rel="apple-touch-icon" href="${icon512 || "/static/icon-192.png"}">
  <link rel="manifest" href="/manifest.webmanifest"><meta name="theme-color" content="${barColor(s)}">
  <link rel="stylesheet" href="/static/style.css">${look && html`<link rel="stylesheet" href="${look}" data-look-css>`}
  ${language() !== "en" && html`<script src="/words/${language()}.js" defer></script>`}<script src="/static/app.js" defer></script>
</head>
<body${u && html` data-user="${u.id}"`}${u && c.access.fileMb > 0 && !c.access.mustConfirm && html` data-upload="${c.access.fileMb}"`}${p.topic && html` data-topic="${p.topic.id}" data-last="${p.topic.last}"`}>
  <a class="skip" href="#content">Skip to content</a>
  <header class="top"><div class="wrap">
    <a class="brand" href="/">${logo ? html`<img src="${logo}" alt="${s.name}">` : s.name}</a>
    <nav class="main" aria-label="Main menu">
      ${nav("/", tr("Forums"), c.path === "/" || /^\/(forum|topic)/.test(c.path))}
      ${nav("/new", u ? tr("New") : tr("Latest"), ["/new", "/unanswered", "/highlights"].includes(c.path))}
      ${nav("/members", tr("Members"), c.path.startsWith("/member") || c.path === "/groups")}
      ${navLinks.map((l) => nav(l.href, l.label))}
      ${u && c.access.moderatesAny && nav("/mod", cases ? tr`Moderation (${cases})` : tr("Moderation"))}
      ${c.access.isAdmin && nav("/admin", tr("Admin"))}
    </nav>
    <form class="find" action="/search" role="search"><label class="sr" for="q">Search</label>${icon("search")}
      <input id="q" name="q" type="search" placeholder="Search" value="${c.path === "/search" ? c.q("q") : ""}"></form>
    <div class="me">${u ? html`
      <a class="ico" href="/messages" aria-label="Messages, ${m} unread">${icon("mail")}<b data-count="messages"${!m && raw(" hidden")}>${m}</b></a>
      <a class="ico" href="/notifications" aria-label="Notifications, ${n} unread">${icon("bell")}<b data-count="notices"${!n && raw(" hidden")}>${n}</b></a>
      <details class="menu"><summary aria-label="Account of ${u.username}">${avatar(u as any, "s")}</summary><div>
        <strong>${u.username}</strong>
        <a href="${url("member", u.id, u.username)}">My profile</a><a href="/bookmarks">Bookmarks</a><a href="/following">Following</a>${mayInvite(c.access) && html`<a href="/invites">Invite someone</a>`}<a href="/drafts">Drafts</a><a href="/files">My files</a><a href="/account">Settings</a><a href="/account/security">Security</a>
        <form method="post" action="/logout"><button class="plain">Log out</button></form></div></details>`
    : html`<a href="/login">Log in</a>${s.registration === "1" && html`<a class="btn light" href="/register">Sign up</a>`}`}</div>
  </div></header>
  <main id="content" class="wrap${p.narrow ? " narrow" : ""}">
    ${p.crumbs && html`<nav class="crumbs" aria-label="Breadcrumb"><a href="/">Forums</a>${p.crumbs.map(([h, l]) => html`<a href="${h}">${l}</a>`)}</nav>`}
    ${u && mailEnabled && !u.email_verified_at && html`<form method="post" action="/account/confirm" class="note confirm"><span>${c.access.mustConfirm
      ? tr("Confirm your email address to start posting.") : tr("Confirm your email address to get notifications by email.")} Use the link we emailed to <b>${u.email}</b> or request a new one.</span>
      <button class="btn quiet small">Send link</button> <a href="/account">Wrong address?</a></form>`}
    ${s.maintenance === "1" && html`<p class="note bad">Maintenance mode is on. Only administrators see the forum. <a href="/admin/system">Turn it off</a></p>`}
    ${c.access.mustAgree && c.path !== "/rules" && html`<p class="note">Our rules have changed. <a href="/rules">Read them and agree</a> to keep writing.</p>`}
    ${c.access.paused && c.path !== "/account/2fa" && html`<p class="note bad">Your team rights are on hold until you set up two-factor login. <a href="/account/security">Set it up now</a></p>`}
    ${current(u?.id ?? 0, c.cookie("closed")).map((a) => html`<section class="note announce" aria-label="Announcement"><div class="prose">${raw(a.html)}</div><form method="post" action="/announcement/${a.id}/close"><input type="hidden" name="back" value="${c.req.method === "GET" ? c.path + c.url.search : "/"}"><button class="btn quiet small">Close</button></form></section>`)}
    ${c.flash && html`<p class="note ok" role="status">${c.flash}</p>`}
    ${p.body}
  </main>
  <footer class="wrap"><nav aria-label="About this forum">${pages.has("rules") && html`<a href="/rules">Rules</a>`}${pages.has("privacy") && html`<a href="/privacy">Privacy</a>`}${pages.has("imprint") && html`<a href="/imprint">Imprint</a>`}
    <a href="/contact">Contact</a><a href="/report">Report illegal content</a><a href="/developers">For developers</a></nav><span>Powered by Denofy, free software under the MIT License</span>
    ${!u && languages.size > 1 && html`<form method="post" action="/language" class="speak"><input type="hidden" name="back" value="${c.path}"><label for="language">Language</label> <select id="language" name="language">${[...languages.values()].map((x) => html`<option value="${x.code}" lang="${x.code}"${x.code === language() && raw(" selected")}>${x.name}</option>`)}</select> <button class="btn quiet small">Change</button></form>`}</footer>
</body></html>`;
}

export function errorPage(c: Ctx, status: number, message: string): Raw {
  const title = status === 404 ? "Not found" : status === 403 ? "No access" : "That didn't work";
  return layout(c, { title: tr(title), narrow: true, body: html`<h1>${tr(title)}</h1><p>${message}</p><p><a class="btn" href="/">Back to the forums</a></p>` });
}

/* ---------- Forms ---------- */

export const problem = (error?: string) => error ? html`<p class="note bad" role="alert">${tr(error)}</p>` : html``;

interface Field { label: string; name: string; id?: string; value?: unknown; type?: string; hint?: string; attrs?: string }
export const field = (f: Field) => {
  const id = f.id ?? `f-${f.name}`;
  return html`<div class="field"><label for="${id}">${f.label}</label>
  <input id="${id}" name="${f.name}" type="${f.type ?? "text"}" value="${f.value ?? ""}" ${raw(f.attrs ?? "")}${f.hint && html` aria-describedby="h-${id}"`}>
  ${f.hint && html`<small id="h-${id}">${f.hint}</small>`}</div>`;
};

export const select = (label: string, name: string, options: [string | number, string][], value: unknown) => html`<div class="field">
  <label for="f-${name}">${label}</label><select id="f-${name}" name="${name}">${options.map(([v, l]) =>
    html`<option value="${v}"${String(v) === String(value) && raw(" selected")}>${l}</option>`)}</select></div>`;

/** Text editor. `draft` is the key under which the browser keeps the draft. */
export const editor = (value = "", draft = "", label = "Text", name = "body", mentions = true) => html`<div class="editor" data-editor>
  <div class="tools" hidden>
    ${[["bold", tr("Bold"), "B"], ["italic", tr("Italic"), "I"], ["link", tr("Link"), tr("Link")], ["quote", tr("Quote"), tr("Quote")], ["code", tr("Code"), "</>"], ["list", tr("List"), tr("List")], ["table", tr("Table"), tr("Table")], ["spoiler", tr("Spoiler"), tr("Spoiler")]]
      .map(([k, t, l]) => html`<button type="button" data-md="${k}" title="${t}" aria-label="${t}">${l}</button>`)}
    <button type="button" data-emoji aria-expanded="false" title="Emoji" aria-label="Emoji">☺</button><button type="button" data-file title="Add images or files" hidden>File</button>
    <button type="button" class="end" data-preview aria-pressed="false">Preview</button></div>
  <label class="sr" for="f-${name}">${tr(label)}</label>
  <textarea id="f-${name}" name="${name}" rows="8" required${draft && html` data-draft="${draft}"`}>${"\n"}${value}</textarea>
  <div class="preview prose" hidden></div>
  <p class="hint" data-status role="status"></p>
  <small>You can use Markdown.${mentions && tr(" Mention someone with @name.")}</small></div>`;

export const labelTag = (name?: string, color = 0) => name ? html`<span class="tag label av-c${color}">${name}</span>` : html``;
/** The labels of a topic from a list, which come as JSON. */
export const labelTags = (t: Row) => (JSON.parse(t.labels) as { name: string; color: number }[]).map((l) => labelTag(l.name, l.color));
export const goneTag = (x: Row) => x.pending === 2 ? html`<span class="tag bad">Hidden after reports</span>` : x.pending ? html`<span class="tag bad">Awaiting approval</span>` : x.deleted_at ? html`<span class="tag bad">Deleted</span>` : html``;

export function topicRow(t: Row, withForum = false, choose = false): Raw {
  const fresh = t.new_count > 0;
  const href = url("topic", t.id, t.title) + (fresh ? "?new=1" : "");
  return html`<li class="topic${fresh ? " fresh" : ""}${t.deleted_at ? " gone" : ""}">
    ${avatar({ id: t.user_id, username: t.username, avatar_at: t.avatar_at })}
    <div class="what"><h3>${choose && html`<input type="checkbox" name="topic" value="${t.id}" aria-label="Choose ${t.title}"> `}${labelTags(t)}<a href="${href}">${t.title}</a>${tally(t.new_count)}</h3>
      <p>${t.pinned ? html`<span class="tag">${icon("pin")}Pinned</span>` : ""}${t.locked ? html`<span class="tag">${icon("lock")}Locked</span>` : ""}${
        t.solution_id ? html`<span class="tag good">${icon("check")}Solved</span>` : ""}${goneTag(t)}
        ${t.username}${withForum && html` in <a href="${url("forum", t.forum_id, t.forum_title)}">${t.forum_title}</a>`}, ${when(t.created_at)}</p></div>
    <p class="num"><b>${t.reply_count}</b> ${counted(t.reply_count, "reply", "replies")}${!!t.voting && html`<br><b>${t.vote_count}</b> ${counted(t.vote_count, "vote", "votes")}`}</p>
    <p class="last"><a href="/post/${t.last_post_id}">${when(t.last_post_at)}</a><span>${t.last_username}</span></p></li>`;
}
export const topicRows = (list: Row[], empty: string, withForum = false, choose = false) =>
  list.length ? html`<ul class="topics panel">${list.map((t) => topicRow(t, withForum, choose))}</ul>` : html`<p class="empty panel">${empty}</p>`;
