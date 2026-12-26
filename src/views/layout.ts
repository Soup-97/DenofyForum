import { SYMBOLS, icon, isSymbol, site, symbol } from "../icons.ts";
import { asset, barColor, layoutOf, postsOf, styleLink } from "../style.ts";
import { DEFAULT_THEME, hasTheme, theme } from "../themes.ts";
import { counted, language, languages, tr } from "../i18n.ts";
import { mayInvite } from "../community.ts";
import { current } from "../announcements.ts";
import type { Ctx } from "../http.ts";
import { db, type Row } from "../db.ts";
import { html, raw, type Raw } from "../html.ts";
import { config, mailEnabled } from "../config.ts";
import { settings } from "../settings.ts";
import { lonely, unreadConversations, unreadNotices } from "../forum.ts";
import { openCases } from "../moderation.ts";
import { head, type Meta } from "../seo.ts";
import { published } from "../pages.ts";
import { block, navLinks, scripts, styles } from "../hooks.ts";
import { front, href as pageHref, inMenu } from "../own-pages.ts";
import { ago, fmt, fullDate, plural, url } from "../util.ts";

export { icon } from "../icons.ts";
export const when = (t: number) => html`<time datetime="${new Date(t).toISOString()}" title="${fullDate(t)}">${ago(t)}</time>`;

export function avatar(u: { id: number; username: string; avatar_at?: number | null }, size = "m"): Raw {
  if (u.avatar_at) return html`<img class="av av-${size}" data-m="${u.id}" src="/avatar/${u.id}?v=${u.avatar_at}" alt="" loading="lazy">`;
  return html`<span class="av av-${size} av-c${u.id % 6}" data-m="${u.id}" aria-hidden="true">${[...u.username].slice(0, 2).join("").toUpperCase()}</span>`;
}
/** Every forum has a colour of its own, which it keeps. */
export const hue = (id: number) => `fc${id % 8}`;
/** The symbol of a forum. */
export const forumSign = (n: Row) => html`<span class="sign-f ${hue(n.id ?? 7)}" aria-hidden="true">${symbol(n.icon || "chat")}</span>`;
/** Choice of a symbol. An emoji from earlier stays until something else is chosen. */
export const symbolPicker = (now: string) => html`<fieldset class="symbols"><legend>Symbol</legend><div>${[...(now && !isSymbol(now) ? [[now, now] as const] : []), ...Object.entries(SYMBOLS).map(([k, x]) => [k, tr(x.label)] as const)].map(([k, l]) =>
  html`<label title="${l}"><input type="radio" name="icon" value="${k}"${k === (now || "chat") && raw(" checked")}><span class="sr">${l}</span>${isSymbol(k) ? symbol(k) : html`<span aria-hidden="true">${k}</span>`}</label>`)}</div></fieldset>`;
/** What may be stored after a choice: a known symbol, or what was there before. */
export const chosenSymbol = (value: string, before = ""): string => isSymbol(value) || value === before ? value : "";
/** A group can give its members' names a colour. */
export const userLink = (id: number, name: string) => { const color = db.value("SELECT g.color FROM users u JOIN groups g ON g.id = u.group_id WHERE u.id = ?", id); return html`<a class="user${color ? ` gc-${color}` : ""}" href="${url("member", id, name)}">${name}</a>`; };

/** How much is new to this member. */
export const tally = (n: number): Raw => n ? html`<span class="tally" title="${plural(n, "new post", "new posts")}"><span aria-hidden="true">${n > 99 ? "99+" : n}</span><span class="sr">${plural(n, "new post", "new posts")}</span></span>` : html``;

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
interface Page { title: string; body: Raw; crumbs?: Crumb[]; narrow?: boolean; /** One small form in the middle, like the login. */ tight?: boolean; side?: Raw; topic?: { id: number; last: number };
  /** Pages that search engines may list. Everything without it is marked as not for them. */
  meta?: Meta }

/** Where the forums are listed: on the first page, unless an own page is there. */
export const forumsAt = (c: Ctx): string => front(c.access) ? "/forums" : "/";
/** The theme for this visitor: one an administrator is trying out, their own choice, or that of the forum. */
export function themeOf(c: Ctx): string {
  if (config.safeMode) return DEFAULT_THEME;
  const s = settings(), trying = c.access.areas.has("looks") ? c.cookie("try") : "", own = s.themeChoice === "1" ? c.user?.skin : "";
  return [trying, own, s.theme].find((x) => x && hasTheme(x)) ?? DEFAULT_THEME;
}

interface Item { href: string; label: string; icon: string; on: boolean; text?: string; sign?: string; /** For the team: a symbol of its own at the right. */ tool?: number }
/** The administrators' own entries for the menu. */
export const ownLinks = (text: string): Item[] => text.split("\n").flatMap((line) => {
  const [label, href = "", sign = ""] = line.split("|").map((x) => x.trim());
  if (!label || !/^(https?:\/\/[^\s"<>]+|\/(?!\/)[^\s"<>\\]*)$/.test(href) || (sign && !isSymbol(sign))) return [];
  return [{ href, label: label.slice(0, 40), sign, icon: href.startsWith("/") ? "dot" : "out", on: false }];
}).slice(0, 12);
const itemSign = (x: Item) => x.sign ? symbol(x.sign) : icon(x.icon);
/** Menu and forums at the side. */
function sidebar(c: Ctx, items: Item[], crumbs: Crumb[] = []): Raw {
  const all = [...c.access.nodes.values()], here = /^\/forum\/(\d+)/.exec(c.path)?.[1] ?? /^\/forum\/(\d+)/.exec(crumbs.at(-1)?.[0] ?? "")?.[1];
  const inside = (parent: number | null) => all.filter((n) => n.parent_id === parent && n.type === "forum" && !n.menu && c.access.can("view", n.id)); // those in the menu are above already
  const list = (forums: Row[]): Raw => html`<ul>${forums.map((n) => { const kids = inside(n.id); return html`<li><a href="${url("forum", n.id, n.title)}"${String(n.id) === here && raw(' aria-current="page"')}>${forumSign(n)}<span>${n.title}</span></a>${kids.length > 0 && list(kids)}</li>`; })}</ul>`;
  const loose = inside(null);
  return html`<nav class="side" aria-label="Menu and forums"><ul>${items.map((x) => html`<li><a href="${x.href}"${x.on && !(here && x.href === forumsAt(c)) && raw(' aria-current="page"')}>${itemSign(x)}<span>${x.text ?? x.label}</span></a></li>`)}</ul>
    ${loose.length > 0 && list(loose)}${all.filter((n) => n.type === "category").map((n) => { const f = inside(n.id); return f.length > 0 && html`<h2>${n.title}</h2>${list(f)}`; })}${block("side", c, {})}</nav>`;
}

/** Pages about topics have a second row below the menu: ways to look at them, wherever one is. */
const TALK = /^\/(forums|forum\/.+|topic\/.+|post\/.+|new|new-topic|unanswered|highlights|following|bookmarks|drafts)$/;
function lists(c: Ctx): Raw {
  const ways: [string, string][] = [["/new", c.user ? tr("New") : tr("Latest")], ["/unanswered", tr("Unanswered")], ["/highlights", tr("Highlights")],
    ...(c.user ? [["/following", tr("Following")], ["/bookmarks", tr("Bookmarks")], ["/drafts", tr("Drafts")]] as [string, string][] : [])];
  return html`<nav class="sub" aria-label="Lists of topics"><div class="wrap"><a href="${forumsAt(c)}"${c.path === forumsAt(c) && raw(' aria-current="page"')}>${tr("Overview")}</a>${ways.map(([href, label]) => html`<a href="${href}"${c.path === href && raw(' aria-current="page"')}>${label}</a>`)}</div></nav>`;
}

/** Addresses of profiles elsewhere, one per line. */
export const socialLinks = (text: string): string[] => text.split("\n").map((x) => x.trim()).filter((x) => /^https:\/\/[^\s"<>]+$/.test(x) && URL.canParse(x)).slice(0, 10);

function foot(c: Ctx, s: Record<string, string>, pages: Set<string>): Raw {
  const forums = [...c.access.nodes.values()].filter((n) => n.type === "forum" && c.access.can("view", n.id) && c.access.nodes.get(n.parent_id)?.type !== "forum").slice(0, 6);
  const list = (title: string, links: (Raw | false | "")[]) => html`<div><h2>${title}</h2><ul>${links.filter(Boolean).map((l) => html`<li>${l}</li>`)}</ul></div>`, a = (href: string, label: string) => html`<a href="${href}">${label}</a>`;
  const logo = asset("logo"), social = socialLinks(s.socialLinks), own = ownLinks(s.footerLinks);
  return html`<footer class="wrap"><div class="foot"><div class="about"><p class="brand">${logo ? html`<img src="${logo}" alt="${s.name}">` : s.name}</p>${(s.footerText || s.tagline) && html`<p>${s.footerText || tr(s.tagline)}</p>`}
      ${social.length > 0 && html`<ul class="social">${social.map((x) => { const at = site(x); return html`<li><a href="${x}" rel="me noopener" aria-label="${at.name}" title="${at.name}">${at.sign}</a></li>`; })}</ul>`}</div>
    <nav aria-label="About this forum">
      ${forums.length > 0 && list(tr("Forums"), forums.map((n) => a(url("forum", n.id, n.title), n.title)))}
      ${list(tr("Community"), [a("/new", c.user ? tr("New") : tr("Latest")), a("/highlights", tr("Highlights")), a("/members", tr("Members")), a("/search", tr("Search")), !c.user && s.registration === "1" && a("/register", tr("Sign up")), ...own.map((l) => a(l.href, l.label))])}
      ${list(tr("Help and legal"), [pages.has("rules") && a("/rules", tr("Rules")), a("/contact", tr("Contact")), a("/report", tr("Report illegal content")), pages.has("privacy") && a("/privacy", tr("Privacy")), pages.has("imprint") && a("/imprint", tr("Imprint")), a("/developers", tr("For developers"))])}</nav></div>
    ${block("footer", c, {})}
    <div class="base"><span>© ${new Date().getFullYear()} ${s.name}</span><span>Powered by <a href="https://github.com/Soup-97/DenofyForum" rel="noopener">Denofy</a>, free software under the MIT License</span>
    ${!c.user && languages.size > 1 && html`<form method="post" action="/language" class="speak"><input type="hidden" name="back" value="${c.path}"><label for="language">Language</label> <select id="language" name="language">${[...languages.values()].map((x) => html`<option value="${x.code}" lang="${x.code}"${x.code === language() && raw(" selected")}>${x.name}</option>`)}</select> <button class="btn quiet small">Change</button></form>`}</div></footer>`;
}

export function layout(c: Ctx, p: Page): Raw {
  const s = settings();
  const u = c.user;
  const skin = themeOf(c), t = theme(skin), at = layoutOf(t), trying = c.access.areas.has("looks") && !!c.cookie("try") && c.cookie("try") === skin;
  const n = u ? unreadNotices(c.access) : 0;
  const m = u ? unreadConversations(u.id) : 0;
  const cases = u && c.access.moderatesAny ? openCases(c.access) + lonely(c.access).length : 0;
  const pages = published(), look = styleLink(skin, c.path !== "/admin/style"), logo = asset("logo"), icon512 = asset("icon");
  const first = front(c.access), place = Number(/^\/forum\/(\d+)/.exec(c.path)?.[1] ?? /^\/forum\/(\d+)/.exec(p.crumbs?.at(-1)?.[0] ?? "")?.[1]), areas = [...c.access.nodes.values()].filter((n) => n.menu && n.type === "forum" && c.access.can("view", n.id));
  const items: Item[] = [
    ...(first ? [{ href: "/", label: tr("Home"), sign: first.icon || "house", icon: "dot", on: c.path === "/" }] : []),
    { href: first ? "/forums" : "/", label: tr("Forums"), icon: "forums", on: c.path === (first ? "/forums" : "/") || (/^\/(forum|topic)\//.test(c.path) && !areas.some((n) => n.id === place)) },
    ...areas.map((n) => ({ href: url("forum", n.id, n.title), label: n.title, sign: n.icon || "news", icon: "dot", on: n.id === place })),
    ...inMenu(c.access).filter((x) => x.id !== first?.id).map((x) => ({ href: pageHref(x), label: x.title, sign: x.icon, icon: "dot", on: c.path === pageHref(x) })),
    { href: "/new", label: u ? tr("New") : tr("Latest"), icon: "news", on: ["/new", "/unanswered", "/highlights"].includes(c.path) },
    { href: "/members", label: tr("Members"), icon: "people", on: c.path.startsWith("/member") || c.path === "/groups" },
    ...navLinks.map((l) => ({ href: l.href, label: tr(l.label), icon: "dot", on: c.path === l.href || c.path.startsWith(l.href + "/") })),
    ...ownLinks(s.menuLinks).map((x) => ({ ...x, on: c.path === x.href })),
    ...(u && c.access.moderatesAny ? [{ href: "/mod", label: cases ? tr`Moderation (${cases})` : tr("Moderation"), tool: cases, icon: "shield", on: c.path.startsWith("/mod") }] : []),
    ...(c.access.areas.size ? [{ href: "/admin", label: tr("Admin"), tool: 0, icon: "gear", on: c.path.startsWith("/admin") }] : []),
  ];
  // What doesn't fit at the top goes to "More", on tablets sooner than on wide screens: about 8 pixels for a letter, 28 around a word
  const mainly = items.filter((x) => x.tool === undefined);
  const fit = (room: number) => { const i = mainly.findIndex((x) => (room -= x.label.length * 8 + 28) < 0); return i < 0 ? mainly.length : i; };
  const wide = fit(760), slim = Math.min(wide, fit(360));
  const talk = TALK.test(c.path) || c.path === forumsAt(c);
  const quick = [items[0], items.find((x) => x.href === (first ? "/forums" : "/new"))!];
  const link = (x: Item, withIcon = false, only = "") => html`<a href="${x.href}"${only && html` class="${only}"`}${x.on && raw(' aria-current="page"')}>${withIcon && itemSign(x)}${x.label}</a>`;
  return html`<html lang="${language()}" data-accent="${s.accent}" data-theme="${u?.theme ?? "auto"}" data-size="${u?.font_size ?? "m"}">
<head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${p.title === s.name ? p.title : `${p.title} – ${s.name}`}</title>
  ${head(p.title, c.path, c.page, p.meta)}
  ${icon512 ? html`<link rel="icon" href="${icon512}" type="image/png">` : html`<link rel="icon" href="/static/icon.svg" type="image/svg+xml">`}<link rel="apple-touch-icon" href="${icon512 || "/static/icon-192.png"}">
  <link rel="manifest" href="/manifest.webmanifest"><meta name="theme-color" content="${barColor(skin)}">
  <link rel="stylesheet" href="/static/style.css">${look && html`<link rel="stylesheet" href="${look}" data-look-css>`}${styles.map((x) => html`<link rel="stylesheet" href="${x}">`)}
  ${language() !== "en" && html`<script src="/words/${language()}.js" defer></script>`}<script src="/static/app.js" defer></script>${scripts.map((x) => html`<script src="${x}" defer></script>`)}
</head>
<body data-layout="${at}" data-posts="${postsOf(t)}"${u && html` data-user="${u.id}"`}${u && c.access.fileMb > 0 && !c.access.mustConfirm && !c.noFiles && c.access.fineSomewhere("attach") && html` data-upload="${c.access.fileMb}"`}${p.topic && html` data-topic="${p.topic.id}" data-last="${p.topic.last}"`}>
  <a class="skip" href="#content">Skip to content</a>
  <header class="top"><div class="wrap">
    <a class="brand" href="/">${logo ? html`<img src="${logo}" alt="${s.name}">` : html`<span class="logo" aria-hidden="true">${[...s.name][0]?.toUpperCase()}</span><span class="name">${s.name}</span>`}</a>
    <form class="find" action="/search" role="search"><label class="sr" for="q">Search</label>${icon("search")}
      <input id="q" name="q" type="search" placeholder="Search" value="${c.path === "/search" ? c.q("q") : ""}"></form>
    <nav class="main" aria-label="Main menu">
      <div class="strip">${mainly.slice(0, wide).map((x, i) => link(x, false, i < slim ? "" : "wide"))}</div>${slim < mainly.length && html`<details class="menu rest${wide === mainly.length ? " slim" : ""}"><summary${mainly.slice(slim).some((x) => x.on) && html` class="on${mainly.slice(wide).some((x) => x.on) ? "" : " early"}"`}>More</summary><div>${mainly.slice(slim).map((x, i) => link(x, false, i + slim < wide ? "slim" : ""))}</div></details>`}
    </nav>
    <div class="me">${items.filter((x) => x.tool !== undefined).map((x) => html`<a class="ico tool" href="${x.href}" title="${x.label}" aria-label="${x.label}"${x.on && raw(' aria-current="page"')}>${icon(x.icon)}${!!x.tool && html`<b>${x.tool}</b>`}</a>`)}${u ? html`
      <a class="ico" href="/messages" aria-label="Messages, ${m} unread">${icon("mail")}<b data-count="messages"${!m && raw(" hidden")}>${m}</b></a>
      <a class="ico" href="/notifications" aria-label="Notifications, ${n} unread">${icon("bell")}<b data-count="notices"${!n && raw(" hidden")}>${n}</b></a>
      <details class="menu"><summary aria-label="Account of ${u.username}">${avatar(u as any, "s")}</summary><div>
        <strong>${u.username}</strong>
        <a href="${url("member", u.id, u.username)}">My profile</a><a href="/bookmarks">Bookmarks</a><a href="/following">Following</a>${mayInvite(c.access) && html`<a href="/invites">Invite someone</a>`}<a href="/drafts">Drafts</a><a href="/files">My files</a><a href="/account">Settings</a><a href="/account/security">Security</a>${block("menu", c, {})}
        <form method="post" action="/logout"><button class="plain">Log out</button></form></div></details>`
    : html`<a href="/login">Log in</a>${s.registration === "1" && html`<a class="btn light" href="/register">Sign up</a>`}`}</div>
  </div></header>
  ${talk && lists(c)}
  <div class="frame">${at === "side" && (p.side ?? sidebar(c, items, p.crumbs))}<main id="content" class="wrap${p.narrow ? " narrow" : ""}${p.tight ? " tight" : ""}">
    ${trying && html`<form method="post" action="/admin/themes/${skin}" class="note confirm"><span>You're trying out the theme <b>${tr(t.name)}</b>. Nobody else sees it.</span><button class="btn small" name="do" value="use">Use it for the forum</button><button class="btn quiet small" name="do" value="stop">Stop trying</button></form>`}
    ${config.safeMode && c.access.isAdmin && html`<p class="note bad">The forum runs in safe mode, without extensions, themes and own CSS. Restart it without SAFE_MODE to leave.</p>`}
    ${p.crumbs && html`<nav class="crumbs" aria-label="Breadcrumb"><a href="${forumsAt(c)}">Forums</a>${p.crumbs.map(([h, l]) => html`<a href="${h}">${l}</a>`)}</nav>`}
    ${u && mailEnabled && !u.email_verified_at && html`<form method="post" action="/account/confirm" class="note confirm"><span>${c.access.mustConfirm
      ? tr("Confirm your email address to start posting.") : tr("Confirm your email address to get notifications by email.")} Use the link we emailed to <b>${u.email}</b> or request a new one.</span>
      <button class="btn quiet small">Send link</button> <a href="/account">Wrong address?</a></form>`}
    ${s.maintenance === "1" && html`<p class="note bad">Maintenance mode is on. Only administrators see the forum. <a href="/admin/system">Turn it off</a></p>`}
    ${c.access.mustAgree && c.path !== "/rules" && html`<p class="note">Our rules have changed. <a href="/rules">Read them and agree</a> to keep writing.</p>`}
    ${c.access.paused && c.path !== "/account/2fa" && html`<p class="note bad">Your team rights are on hold until you set up two-factor login. <a href="/account/security">Set it up now</a></p>`}
    ${current(u?.id ?? 0, c.cookie("closed")).map((a) => html`<section class="note announce" aria-label="Announcement"><div class="prose">${raw(a.html)}</div><form method="post" action="/announcement/${a.id}/close"><input type="hidden" name="back" value="${c.req.method === "GET" ? c.path + c.url.search : "/"}"><button class="btn quiet small">Close</button></form></section>`)}
    ${c.flash && html`<p class="note ok" role="status">${c.flash}</p>`}
    ${block("page.top", c, {})}${p.body}${block("page.bottom", c, {})}
  </main></div>
  ${foot(c, s, pages)}
  <nav class="dock" aria-label="Quick menu">${quick.map((x) => link(x, true))}${u ? html`<a href="/new-topic" class="write">${icon("plus")}Write</a>
    <a href="/notifications"${c.path === "/notifications" && raw(' aria-current="page"')}><span class="ico">${icon("bell")}<b data-count="notices"${!n && raw(" hidden")}>${n}</b></span>Alerts</a>` : link(items.find((x) => x.href === "/members")!, true)}
    <details class="menu"><summary>${icon("menu")}Menu</summary><div>${items.filter((x) => !quick.includes(x) && (u || x.href !== "/members")).map((x) => link(x, true))}${!u && html`<a href="/login">Log in</a>${s.registration === "1" && html`<a href="/register">Sign up</a>`}`}</div></details></nav>
</body></html>`;
}

export function errorPage(c: Ctx, status: number, message: string): Raw {
  const title = status === 404 ? "Not found" : status === 403 ? "No access" : "That didn't work";
  return layout(c, { title: tr(title), narrow: true, body: html`<h1>${tr(title)}</h1><p>${message}</p><p><a class="btn" href="${forumsAt(c)}">Back to the forums</a></p>` });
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
export const editor = (value = "", draft = "", label = "Text", name = "body", mentions = true, must = true) => html`<div class="editor" data-editor="${mentions ? "mentions" : ""}">
  <div class="tools" hidden>
    ${[["bold", tr("Bold")], ["italic", tr("Italic")], ["strike", tr("Strike through")], ["heading", tr("Heading")], ["link", tr("Link")], ["quote", tr("Quote")], ["code", tr("Code")], ["list", tr("List")], ["numbers", tr("Numbered list")], ["table", tr("Table")], ["spoiler", tr("Spoiler")]]
      .map(([k, t]) => html`<button type="button" data-md="${k}" title="${t}" aria-label="${t}">${icon(k)}</button>`)}
    <button type="button" data-emoji aria-expanded="false" title="Emoji" aria-label="Emoji">${icon("smile")}</button><button type="button" data-file title="Add images or files" aria-label="Add images or files" hidden>${icon("file")}</button>
    <button type="button" class="end" data-preview aria-pressed="false">Preview</button><button type="button" class="end" data-rich hidden></button></div>
  <label class="sr" for="f-${name}">${tr(label)}</label>
  <textarea id="f-${name}" name="${name}" rows="${must ? 8 : 4}"${must && raw(" required")}${draft && html` data-draft="${draft}"`}>${"\n"}${value}</textarea>
  <div class="preview prose" hidden></div>
  <p class="hint" data-status role="status"></p>
  <small>You can use Markdown.${mentions && tr(" Mention someone with @name.")}</small></div>`;

export const labelTag = (name?: string, color = 0) => name ? html`<span class="tag label av-c${color}">${name}</span>` : html``;
/** The labels of a topic from a list, which come as JSON. */
export const labelTags = (t: Row) => (JSON.parse(t.labels) as { name: string; color: number }[]).map((l) => labelTag(l.name, l.color));
export const goneTag = (x: Row) => x.pending === 2 ? html`<span class="tag bad">Hidden after reports</span>` : x.pending ? html`<span class="tag bad">Awaiting approval</span>` : x.deleted_at ? html`<span class="tag bad">Deleted</span>` : html``;

/** The last pages of a long topic, right in the list. */
function jumps(t: Row): Raw {
  const pages = Math.ceil((t.reply_count + 1) / config.postsPerPage);
  return pages < 2 || t.kind ? html`` : html`<span class="jumps">${[2, 3, 4].filter((n) => n < pages).slice(0, pages > 4 ? 2 : 3).map((n) => html`<a href="${url("topic", t.id, t.title)}?page=${n}" aria-label="Page ${n}">${n}</a>`)}${pages > 4 && html`<span>…</span>`}<a href="${url("topic", t.id, t.title)}?page=${pages}" aria-label="Page ${pages}">${pages}</a></span>`;
}
export function topicRow(t: Row, withForum = false, choose = false, votes = !!t.voting): Raw {
  const fresh = t.new_count > 0;
  const href = url("topic", t.id, t.title) + (fresh ? "?new=1" : ""), last = t.reply_count > 0;
  return html`<li class="topic${fresh ? " fresh" : ""}${t.pinned && !withForum ? " stuck" : ""}${t.deleted_at ? " gone" : ""}">
    ${avatar({ id: t.user_id, username: t.username, avatar_at: t.avatar_at })}
    <div class="what"><h3>${choose && html`<input type="checkbox" name="topic" value="${t.id}" aria-label="Choose ${t.title}"> `}${labelTags(t)}<a href="${href}">${t.title}</a>${tally(t.new_count)}</h3>
      <p>${t.pinned ? html`<span class="tag">${icon("pin")}Pinned</span>` : ""}${t.locked ? html`<span class="tag">${icon("lock")}Locked</span>` : ""}${
        t.solution_id && !t.kind ? html`<span class="tag good">${icon("check")}Solved</span>` : ""}${goneTag(t)}<span class="by">${t.username}, ${when(t.created_at)}</span>
        ${withForum && html`<a class="in ${hue(t.forum_id)}" href="${url("forum", t.forum_id, t.forum_title)}">${symbol(t.forum_icon || "chat")}${t.forum_title}</a>`}${jumps(t)}</p></div>
    <p class="num">${votes && html`<span>${!!t.voting && html`${icon("votes")}<b>${fmt(t.vote_count)}</b> <span class="sr">${counted(t.vote_count, "vote", "votes")}</span>`}</span> `}<span>${icon("replies")}<b>${fmt(t.reply_count)}</b> <span class="sr">${t.kind ? counted(t.reply_count, "comment", "comments") : counted(t.reply_count, "reply", "replies")}</span></span> <span class="seen">${icon("eye")}<b>${fmt(t.view_count)}</b> <span class="sr">${counted(t.view_count, "view", "views")}</span></span></p>
    <p class="last">${avatar(last ? { id: t.last_user_id, username: t.last_username, avatar_at: t.last_avatar_at } : { id: t.user_id, username: t.username, avatar_at: t.avatar_at }, "s")}<span class="sr">${tr("Last post")}: </span><a href="/post/${t.last_post_id}">${when(t.last_post_at)}</a><span>${last ? t.last_username : t.username}</span></p></li>`;
}
export function topicRows(list: Row[], empty: string, withForum = false, choose = false): Raw {
  if (!list.length) return html`<p class="empty panel">${empty}</p>`;
  const votes = list.some((t) => t.voting);
  return html`<div class="cap cols" aria-hidden="true"><span>Topic</span><span class="num">${votes && html`<span>Votes</span>`}<span>Replies</span><span>Views</span></span><span>Last post</span></div><ul class="topics panel">${list.map((t) => topicRow(t, withForum, choose, votes))}</ul>`;
}
