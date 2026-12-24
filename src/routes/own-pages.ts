/** Own pages: showing them, and putting them together. Works without JavaScript: every change of the blocks goes to the server and back. */
import { counted, tr, trPairs } from "../i18n.ts";
import { get, notFound, post, type Ctx, type Form } from "../http.ts";
import { html, raw, type Raw } from "../html.ts";
import { GUEST } from "../access.ts";
import { db, type Row } from "../db.ts";
import { href as fileHref, maySeePage } from "../files.ts";
import * as F from "../forum.ts";
import { symbol } from "../icons.ts";
import * as O from "../own-pages.ts";
import { guest } from "../seo.ts";
import { saveSettings, settings } from "../settings.ts";
import { fmt, MIN, url } from "../util.ts";
import { avatar, chosenSymbol, editor, field, layout, ownLinks, problem, select, symbolPicker, topicRows, userLink, when } from "../views/layout.ts";
import { seesOnlineSql } from "../who.ts";
import { adminPage } from "./admin.ts";
import { cards } from "./areas.ts";
import { welcome } from "./community.ts";
import { forumOverview, home, newsTiles } from "./forums.ts";

/* ---------- Showing ---------- */

function brief(list: Row[], active: boolean): Raw {
  return html`<ul class="brief panel">${list.map((t) => html`<li>${avatar(active ? { id: t.last_user_id, username: t.last_username, avatar_at: t.last_avatar_at } : { id: t.user_id, username: t.username, avatar_at: t.avatar_at }, "s")}<p><a href="${active ? `/post/${t.last_post_id}` : url("topic", t.id, t.title)}">${t.title}</a><span>${active ? t.last_username : t.username}, ${when(active ? t.last_post_at : t.created_at)}</span></p></li>`)}</ul>`;
}
function inside(c: Ctx, b: O.PageBlock): Raw {
  if (b.type === "text") return html`<div class="prose">${raw(F.render(b.text).html)}</div>`;
  if (b.type === "banner") return html`<div class="intro${b.image ? " hero" : " plainhero"}">${b.image && html`<img src="${b.image}" alt="">`}<div><h2>${b.title}</h2>${b.text && html`<div class="prose">${raw(F.render(b.text).html)}</div>`}</div>${b.button && b.href && html`<a class="btn" href="${b.href}">${b.button}</a>`}</div>`;
  if (b.type === "links") return html`<ul class="doors">${ownLinks(b.lines).map((l) => html`<li><a class="panel" href="${l.href}">${l.sign && symbol(l.sign)}<span>${l.label}</span></a></li>`)}</ul>`;
  if (b.type === "forums") return forumOverview(c);
  if (b.type === "numbers") {
    const n = [["members", db.value("SELECT COUNT(*) FROM users WHERE deleted_at IS NULL")], ["topics", db.value("SELECT COALESCE(SUM(topic_count), 0) FROM nodes WHERE private_topics = 0")], ["posts", db.value("SELECT COALESCE(SUM(post_count), 0) FROM nodes WHERE private_topics = 0")]] as [string, number][];
    return html`<dl class="figures">${n.map(([k, v]) => html`<div class="panel"><dt>${k === "members" ? counted(v, "member", "members") : k === "topics" ? counted(v, "topic", "topics") : counted(v, "post", "posts")}</dt><dd>${fmt(v)}</dd></div>`)}</dl>`;
  }
  if (b.type === "online") {
    const seen = db.all(`SELECT id, username FROM users u WHERE last_seen_at > ? AND deleted_at IS NULL AND ${seesOnlineSql(c.access)} ORDER BY last_seen_at DESC LIMIT 40`, Date.now() - 10 * MIN);
    return html`<p class="online panel">${seen.length ? seen.map((u, i) => html`${i > 0 && ", "}${userLink(u.id, u.username)}`) : tr("Nobody is logged in")}</p>`;
  }
  if (b.forum && !c.access.can("view", b.forum)) return html``;
  if (b.look === "tiles" && b.forum) return newsTiles(c, b.forum, b.count, false);
  const where = F.visibleTopics(c.access) + (b.forum ? ` AND t.forum_id = ${Number(b.forum)}` : ""), order = b.order === "active" ? "t.last_post_id DESC" : b.order === "votes" ? "t.vote_count DESC, t.id DESC" : "t.id DESC", list = F.topicList(c.access, where, order, b.count);
  if (!list.length) return html``;
  return b.look === "list" ? brief(list, b.order === "active") : b.forum || b.look === "cards" ? cards(list, c.access.nodes.get(b.forum)) : topicRows(list, "", true);
}
function show(c: Ctx, p: Row, first: boolean): Raw {
  const list = O.blocksOf(p), banner = list[0]?.type === "banner", open = !!p.live && maySeePage(guest(), p);
  // An area this visitor can't see leaves no empty heading behind
  const parts = list.map((b) => ({ b, body: inside(c, b) })).filter((x) => x.body.s);
  return layout(c, { title: p.title, meta: open ? { canonical: first ? "/" : O.href(p), description: p.description || undefined } : undefined, body: html`
    ${!p.live && html`<p class="note">This page isn't published yet. Only administrators see it.</p>`}${c.access.areas.has("looks") && html`<p class="edit"><a class="btn quiet small" href="/admin/pages/own/${p.id}">Edit page</a></p>`}
    ${banner ? html`<h1 class="sr">${p.title}</h1>` : html`<div class="head"><div><h1>${p.title}</h1>${p.description && html`<p>${p.description}</p>`}</div></div>`}${first && welcome(c)}
    <div class="blocks">${parts.map(({ b, body }) => html`<section class="w-${b.width}">${b.title && b.type !== "banner" && html`<h2>${b.title}</h2>`}${body}</section>`)}</div>` });
}
get("/page/:slug", (c) => {
  const p = O.bySlug(c.params.slug);
  if (!p || !maySeePage(c.access, p)) throw notFound("This page doesn't exist, or you're not allowed to see it.");
  return c.html(show(c, p, false));
});
get("/", (c) => { const p = O.front(c.access); return p ? c.html(show(c, p, true)) : home(c); });
get("/forums", (c) => O.front(c.access) ? home(c) : c.redirect("/"));

/* ---------- Admin ---------- */

/** For the page that lists rules, imprint and so on. */
export const ownList = (): Raw => {
  const first = Number(settings().frontPage), list = O.all();
  return html`<div class="row own"><h2>Own pages</h2><a class="btn" href="/admin/pages/own/new">New page</a></div>
    ${list.length ? html`<ul class="hits panel">${list.map((p) => html`<li><h3><a href="/admin/pages/own/${p.id}">${p.title}</a> <span class="tag${p.live ? " good" : ""}">${p.live ? tr("Published") : tr("Not published")}</span>${p.id === first && html` <span class="tag">First page</span>`}${!!p.menu && html` <span class="tag">In the menu</span>`}</h3><p><a href="${O.href(p)}">${O.href(p)}</a></p></li>`)}</ul>`
      : html`<p class="empty panel">None yet. Put pages together from texts, pictures and the latest topics, for example as the first page of your site.</p>`}`;
};

const EMPTY: O.PageInput = { slug: "", title: "", description: "", blocks: [], groups: [], live: false, menu: false, icon: "", position: 0 };
const fromRow = (p: Row): O.PageInput => ({ id: p.id, slug: p.slug, title: p.title, description: p.description, blocks: O.blocksOf(p), groups: p.groups ? p.groups.split(",").map(Number) : [], live: !!p.live, menu: !!p.menu, icon: p.icon, position: p.position });

function blockForm(c: Ctx, b: O.PageBlock, i: number, n: number, at: string): Raw {
  const name = (k: string) => `b${i}-${k}`, title = tr(O.BLOCKS.find(([k]) => k === b.type)![1]);
  const move = (what: string, label: string, to: number) => html`<button class="btn quiet small" name="do" value="${what}-${i}" formnovalidate formaction="${at}#b${to}">${label}<span class="sr"> ${title}, ${i + 1}</span></button>`;
  const heading = field({ label: b.type === "banner" ? tr("Heading") : tr("Heading (optional)"), name: name("title"), value: b.title, attrs: `maxlength="120"${b.type === "banner" ? " required" : ""}` });
  const places: [number, string][] = [[0, tr("All forums and areas")], ...[...c.access.nodes.values()].filter((x) => x.type === "forum").map((x): [number, string] => [x.id, x.title])];
  const pictures = b.type === "banner" ? db.all("SELECT * FROM files WHERE (user_id = ? AND mime LIKE 'image/%') OR key = ? ORDER BY id DESC LIMIT 60", c.user!.id, b.image.slice(6, 28)) : [];
  return html`<fieldset class="panel form block" id="b${i}"><legend>${i + 1}. ${title}</legend><input type="hidden" name="${name("type")}" value="${b.type}">
    ${heading}${b.type === "text" && editor(b.text, "", tr("Text"), name("text"), false)}
    ${b.type === "banner" && html`<div class="field"><label for="f-${name("text")}">Text</label><textarea id="f-${name("text")}" name="${name("text")}" rows="2" maxlength="1000">${"\n"}${b.text}</textarea></div>
      ${select(tr("Picture behind it"), name("image"), [["", tr("None")], ...pictures.map((f): [string, string] => [fileHref(f), f.name])], b.image)}<p class="hint">Choose from your files. <a href="/files" target="_blank">Upload a picture</a>, best 1600 pixels wide, then save this page once.</p>
      <div class="inline two">${field({ label: tr("Text on the button"), name: name("button"), value: b.button, attrs: 'maxlength="60"' })}${field({ label: tr("The button leads to"), name: name("href"), value: b.href, attrs: 'maxlength="500" placeholder="/register"' })}</div>`}
    ${b.type === "links" && html`<div class="field"><label for="f-${name("lines")}">Links, one per line</label><textarea id="f-${name("lines")}" name="${name("lines")}" rows="4" maxlength="3000" spellcheck="false" aria-describedby="h-${name("lines")}">${"\n"}${b.lines}</textarea><small id="h-${name("lines")}">Name, address and, if you like, a symbol, with vertical lines between them. Example: Rules | /rules | scroll</small></div>`}
    ${b.type === "topics" && html`<div class="inline two">${select(tr("From"), name("forum"), places, b.forum)}${select(tr("Look"), name("look"), trPairs(O.LOOKS), b.look)}${select(tr("Order"), name("order"), trPairs(O.ORDERS), b.order)}${field({ label: tr("How many"), name: name("count"), type: "number", value: b.count, attrs: 'min="1" max="20"' })}</div>`}
    ${select(tr("Width"), name("width"), trPairs(O.WIDTHS), b.width)}
    <div class="row">${i > 0 && move("up", tr("Up"), i - 1)}${i < n - 1 && move("down", tr("Down"), i + 1)}${move("remove", tr("Remove"), Math.max(0, i - 1))}</div></fieldset>`;
}
function pageForm(c: Ctx, p: O.PageInput, error = "", unsaved = false): Raw {
  const at = `/admin/pages/own/${p.id ?? "new"}`, groups = db.all("SELECT id, name FROM groups WHERE is_admin = 0 ORDER BY id"), first = !!p.id && Number(settings().frontPage) === p.id;
  return adminPage(c, tr("Pages"), html`<h2>${p.title || tr("New page")}</h2><p><a href="/admin/pages">All pages</a>${!!p.id && html` · <a href="${O.href(p as unknown as Row)}">Look at it</a>`}</p>${problem(error)}${unsaved && html`<p class="note" role="status">The blocks have changed. Save the page to keep this.</p>`}
    <form method="post" action="${at}" class="builder"><section class="panel form">
      ${field({ label: tr("Title"), name: "title", value: p.title, attrs: 'required maxlength="100"' })}${field({ label: tr("Address"), name: "slug", value: p.slug, hint: tr("After /page/ in the address. Left empty, it follows the title. Links to an old address stop working."), attrs: 'maxlength="60"' })}
      ${field({ label: tr("Description"), name: "description", value: p.description, hint: tr("Below the title and in search engines."), attrs: 'maxlength="200"' })}
      <label class="check"><input type="checkbox" name="live"${p.live && raw(" checked")}> Published</label><label class="check"><input type="checkbox" name="first"${first && raw(" checked")}> Use as the first page of the site. The forums then have an entry of their own in the menu</label>
      <label class="check"><input type="checkbox" name="menu"${p.menu && raw(" checked")}> Show in the menu</label>
      <details${(p.groups.length > 0 || (p.icon && p.icon !== "chat")) && raw(" open")}><summary>Symbol, order and who can see it</summary>${symbolPicker(p.icon)}${field({ label: tr("Order"), name: "position", type: "number", value: p.position, hint: tr("Smaller numbers come first.") })}
        <fieldset class="pick"><legend>Only for these groups. Without a choice, everyone can see it</legend>${groups.map((g) => html`<label><input type="checkbox" name="group" value="${g.id}"${p.groups.includes(g.id) && raw(" checked")}> ${tr(g.name)}</label>`)}</fieldset></details>
      <button class="btn">Save page</button></section>
    ${p.blocks.map((b, i) => blockForm(c, b, i, p.blocks.length, at))}
    ${p.blocks.length < O.MAX_BLOCKS && html`<section class="panel form inline" id="b${p.blocks.length}">${select(tr("Add a block"), "add", trPairs(O.BLOCKS), "text")}<button class="btn quiet" name="do" value="add" formnovalidate formaction="${at}#b${p.blocks.length}">Add</button></section>`}
    <button class="btn">Save page</button></form>
    ${!!p.id && html`<form method="post" action="${at}/delete" data-confirm="Delete “${p.title}”?"><button class="btn danger">Delete page</button></form>`}`);
}
function readPage(c: Ctx, f: Form, old?: Row): O.PageInput {
  const blocks: O.PageBlock[] = [];
  for (let i = 0; i <= O.MAX_BLOCKS && f.has(`b${i}-type`); i++) blocks.push(O.block({ ...Object.fromEntries(["type", "width", "title", "image", "button", "href", "forum", "count", "look", "order"].map((k) => [k, f.str(`b${i}-${k}`, 500)])), text: f.text(`b${i}-text`), lines: f.text(`b${i}-lines`) }));
  const title = f.str("title", 100), known = new Set(db.all("SELECT id FROM groups WHERE is_admin = 0").map((g) => g.id)), chosen = f.ints("group").filter((g) => known.has(g));
  return { id: old?.id, slug: O.cleanSlug(f.str("slug", 60), title), title, description: f.str("description", 200), blocks, groups: chosen.includes(GUEST) && chosen.length === known.size ? [] : chosen, live: f.has("live") || f.has("first"), menu: f.has("menu"), icon: chosenSymbol(f.str("icon", 40), old?.icon), position: f.int("position") };
}
async function savePage(c: Ctx, old?: Row) {
  const me = c.needAdmin(), f = await c.form(), p = readPage(c, f, old), [what, nr] = f.str("do").split("-"), i = Number(nr);
  if (what) {
    // Only the blocks change here; the rest of the form comes back as it was typed
    const b = p.blocks;
    if (what === "add" && b.length < O.MAX_BLOCKS) b.push(O.block({ type: f.str("add") }));
    if (what === "remove") b.splice(i, 1);
    if (what === "up" && i > 0 && b[i]) [b[i - 1], b[i]] = [b[i], b[i - 1]];
    if (what === "down" && b[i + 1]) [b[i + 1], b[i]] = [b[i], b[i + 1]];
    return c.html(pageForm(c, { ...p, slug: f.str("slug", 60) }, "", true));
  }
  const wrong = p.blocks.flatMap((b) => b.type === "links" ? b.lines.split("\n") : []).find((l) => l.trim() && !ownLinks(l).length), lost = p.blocks.some((b, n) => b.type === "banner" && f.str(`b${n}-href`, 500) && !b.href);
  const error = O.pageProblem(p) || (wrong ? tr`This line doesn't work: “${wrong.trim()}”. Nothing was saved.` : lost ? "The button needs a complete address, or one of this forum such as /register." : "");
  if (error) return c.html(pageForm(c, p, error), 422);
  const id = O.save(p, me.id), was = Number(settings().frontPage) === id;
  if (f.has("first") !== was) saveSettings({ frontPage: f.has("first") ? String(id) : "0" });
  F.logAction(me.id, old ? "Page changed" : "Page created", p.title, `/admin/pages/own/${id}`);
  return c.redirect(`/admin/pages/own/${id}`, p.live ? "Page saved and published." : "Page saved. It isn't published yet.");
}
const pageOr404 = (c: Ctx) => { c.needAdmin(); const p = O.byId(c.id); if (!p) throw notFound(); return p; };
get("/admin/pages/own/new", (c) => { c.needAdmin(); return c.html(pageForm(c, EMPTY)); });
post("/admin/pages/own/new", (c) => savePage(c));
get("/admin/pages/own/:id", (c) => { const p = pageOr404(c); return c.html(pageForm(c, fromRow(p))); });
post("/admin/pages/own/:id", (c) => savePage(c, pageOr404(c)));
post("/admin/pages/own/:id/delete", (c) => {
  const p = pageOr404(c);
  db.run("DELETE FROM own_pages WHERE id = ?", p.id);
  if (Number(settings().frontPage) === p.id) saveSettings({ frontPage: "0" });
  F.logAction(c.user!.id, "Page deleted", p.title, "/admin/pages");
  return c.redirect("/admin/pages", "Page deleted.");
});
