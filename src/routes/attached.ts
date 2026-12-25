/** Albums and downloads: their lists, forms and pages. The entry itself is shown by the topic page, see forums.ts. */
import { tr } from "../i18n.ts";
import { forbidden, get, notFound, post, Redirect, type Ctx, type Form } from "../http.ts";
import { html, raw, type Raw } from "../html.ts";
import { db, type Row } from "../db.ts";
import { needsFiles } from "../areas.ts";
import * as X from "../attached.ts";
import * as files from "../files.ts";
import * as F from "../forum.ts";
import * as P from "../posting.ts";
import { symbol } from "../icons.ts";
import { pictureOf, plain, shorten } from "../seo.ts";
import { fmt, plural, url } from "../util.ts";
import { avatar, editor, field, goneTag, icon, labelTags, layout, problem, tally, userLink, when } from "../views/layout.ts";
import { crumbs, postOr404, postUrl, throttle, topicOr404, WAITING } from "./forums.ts";

const link = (t: Row) => url("topic", t.id, t.title) + (t.new_count > 0 && t.reply_count > 0 ? "?new=1" : "");
const tags = (t: Row) => html`${t.pinned ? html`<span class="tag">${icon("pin")}Pinned</span>` : ""}${goneTag(t)}${labelTags(t)}`;

/* ---------- Showing ---------- */

/** `value` from 0 to 5, shown to the nearest half. */
export const stars = (value: number, count?: number): Raw => {
  const text = count === undefined ? tr`${value} of 5 stars` : tr`${value.toFixed(1)} of 5 stars, ${plural(count, "rating", "ratings")}`;
  return html`<span class="stars s${Math.round(value * 2)}" role="img" aria-label="${text}" title="${text}"></span>`;
};
const rated = (t: Row) => { const r = X.ratingOf(t.id); return r.count ? html`<span class="rated">${stars(r.average, r.count)} <span aria-hidden="true">${r.average.toFixed(1)} (${fmt(r.count)})</span></span>` : html``; };

/** The picture that stands for an entry in lists and link previews. */
export function pictureFor(postId: number, markup: string, small = true): string | undefined {
  const f = X.coverOf(postId);
  return f ? small ? X.smallHref(f) : files.href(f) : pictureOf(markup);
}

/** Pictures of one post as a grid. Each leads to its own page. */
function grid(postId: number, list: Row[]): Raw {
  return html`<ul class="album${list.length === 1 ? " single" : ""}">${list.map((f, i) => html`<li><a href="/picture/${postId}/${f.key}"><img src="${list.length === 1 ? files.href(f) : X.smallHref(f)}" alt="${f.note || tr`Picture ${i + 1} of ${list.length}`}" loading="lazy" width="${f.width}" height="${f.height}"></a>${f.note && html`<p aria-hidden="true">${f.note}</p>`}</li>`)}</ul>`;
}
const mayLoad = (c: Ctx, t: Row) => P.mayLoad(c.access, t);
const needLogin = (c: Ctx, t: Row) => c.user ? html`<p class="hint">${tr("You can't download files here.")}</p>` : html`<p class="hint"><a href="/login?next=${encodeURIComponent(url("topic", t.id, t.title))}">Log in</a> to download.</p>`;
/** What can be downloaded with one version. */
function loads(postId: number, v: X.Version | Row, list: Row[], big = false): Raw {
  return html`<ul class="loads">${list.map((f) => html`<li><a class="btn${big ? "" : " quiet small"}" href="${files.href(f)}" download>${icon("load")}${big && list.length === 1 ? tr("Download") : f.name}</a> <span class="hint">${big && list.length === 1 && `${f.name}, `}${files.size(f.size)}</span></li>`)}${
    v.link && html`<li><a class="btn${big && !list.length ? "" : " quiet small"}" href="/download/${postId}" rel="nofollow ugc noopener">${icon("out")}${tr`Get it from ${new URL(v.link).host.replace(/^www\./, "")}`}</a></li>`}</ul>`;
}

/** Below the text of a post: whatever hangs on it. In a download, the first version is in the box above. */
export function attachedView(c: Ctx, p: Row, t: Row, kind: string): Raw {
  const all = X.itemsOf(p.id), v = X.versionOf(p.id), first = p.id === t.first_post_id;
  if (!all.length && !v) return html``;
  if (v) return kind === "downloads" && first ? html`` : mayLoad(c, t) ? loads(p.id, v, all) : needLogin(c, t);
  const pictures = all.filter(files.isImage), rest = all.filter((f) => !files.isImage(f));
  return html`${pictures.length > 0 && grid(p.id, pictures)}${rest.length > 0 && loads(p.id, { name: "", link: "" }, rest)}`;
}
/** Outside of its topic, for moderators who have to decide about a post. */
export function attachedTo(c: Ctx, postId: number): Raw {
  const p = { id: postId } as Row, t = db.get("SELECT t.* FROM topics t JOIN posts p ON p.topic_id = t.id WHERE p.id = ?", postId)!;
  return html`${X.versionOf(postId) || X.starsOf(postId) ? html`<p>${attachedTags(p)}</p>` : ""}${attachedView(c, p, t, "")}`;
}
/** Signs next to the date of a post: its version or its stars. */
export function attachedTags(p: Row): Raw {
  const v = X.versionOf(p.id), n = X.starsOf(p.id);
  return html`${v && html`<span class="tag good">${tr`Version ${v.name}`}</span>`}${n && stars(n)}`;
}

/** Above the text of a download: the current version, its rating and all earlier ones. */
export function downloadBox(c: Ctx, t: Row): Raw {
  const list = X.versionsOf(t.id), r = X.ratingOf(t.id), now = list[0], may = mayLoad(c, t), total = list.reduce((n, v) => n + v.downloads, 0);
  const help = t.support_topic_id && db.get("SELECT * FROM topics WHERE id = ? AND deleted_at IS NULL", t.support_topic_id), seen = help && !help.merged_into && c.access.sees(help);
  return html`<section class="panel release" aria-label="${tr("Download")}"><div class="now">
      ${now ? html`<h2>${tr`Version ${now.name}`}</h2><p class="hint">${when(now.created_at)}${now.post_id !== t.first_post_id && html` · <a href="/post/${now.post_id}">What's new</a>`}</p>${may ? loads(now.post_id, now, X.itemsOf(now.post_id), true) : needLogin(c, t)}` : html`<p>${tr("No version is available at the moment.")}</p>`}
      ${P.mayRelease(c.access, t) && html`<p><a class="btn quiet" href="/topic/${t.id}/version">${icon("plus")}New version</a></p>`}</div>
    <dl class="known"><div><dt>Downloads</dt><dd>${fmt(total)}</dd></div><div><dt>Rating</dt><dd>${r.count ? html`${stars(r.average, r.count)} <span class="hint">${tr`${r.average.toFixed(1)} from ${plural(r.count, "rating", "ratings")}`}</span>` : tr("Not rated yet")}</dd></div>
      <div><dt>First published</dt><dd>${when(t.created_at)}</dd></div>${seen && html`<div><dt>Support</dt><dd><a href="${url("topic", help.id, help.title)}">Questions and answers</a> <span class="hint">${plural(help.reply_count, "reply", "replies")}</span></dd></div>`}</dl>
    ${r.count > 1 && html`<details><summary>How it was rated</summary><ul class="spread">${[5, 4, 3, 2, 1].map((n) => html`<li>${stars(n)}<progress max="${r.count}" value="${r.spread[n - 1]}" aria-label="${plural(n, "star", "stars")}"></progress><span>${fmt(r.spread[n - 1])}</span></li>`)}</ul></details>`}
    ${list.length > 1 && html`<details><summary>${tr`All versions (${list.length})`}</summary><div class="scroll"><table><thead><tr><th>Version</th><th>Published</th><th class="right">Downloads</th><th>Files</th></tr></thead><tbody>${list.map((v) => html`<tr><td><a href="/post/${v.post_id}"><b>${v.name}</b></a></td><td>${when(v.created_at)}</td><td class="right">${fmt(v.downloads)}</td><td>${may ? loads(v.post_id, v, X.itemsOf(v.post_id)) : "–"}</td></tr>`)}</tbody></table></div></details>`}</section>`;
}

/** Albums as tiles with their first picture. */
export function albums(list: Row[], area?: Row): Raw {
  return html`<ul class="wall">${list.map((t) => {
    const cover = X.coverOf(t.first_post_id), n = X.picturesIn(t.first_post_id), src = cover ? X.smallHref(cover) : pictureOf(db.value("SELECT html FROM posts WHERE id = ?", t.first_post_id) ?? "");
    return html`<li${(t.new_count > 0 || t.deleted_at) && html` class="${t.new_count > 0 ? "fresh" : ""}${t.deleted_at ? " gone" : ""}"`}><div class="pic">${src ? html`<img src="${src}" alt="" loading="lazy">` : html`<span class="none c${t.id % 5}" aria-hidden="true">${symbol(area?.icon || "camera")}</span>`}${n > 0 && html`<span class="many">${plural(n, "picture", "pictures")}</span>`}</div>
      <div class="text"><h3><a href="${link(t)}">${t.title}</a>${tally(t.new_count)}</h3>${tags(t).s ? html`<p class="tags">${tags(t)}</p>` : ""}<p class="hint">${userLink(t.user_id, t.username)}, ${when(t.created_at)}${t.reply_count > 0 && html` · ${plural(t.reply_count, "comment", "comments")}`}</p></div></li>`; })}</ul>`;
}
/** Downloads as rows with version, stars and numbers. */
export function downloads(list: Row[], area?: Row): Raw {
  return html`<ul class="offers panel">${list.map((t) => {
    const markup: string = db.value("SELECT html FROM posts WHERE id = ?", t.first_post_id) ?? "", src = pictureOf(markup), all = X.versionsOf(t.id), now = all[0];
    return html`<li${(t.new_count > 0 || t.deleted_at) && html` class="${t.new_count > 0 ? "fresh" : ""}${t.deleted_at ? " gone" : ""}"`}>${src ? html`<img class="face" src="${src}" alt="" loading="lazy">` : html`<span class="face none c${t.id % 5}" aria-hidden="true">${symbol(area?.icon || "download")}</span>`}
      <div class="what"><h3><a href="${link(t)}">${t.title}</a>${now && html` <span class="ver">${now.name}</span>`}${tally(t.new_count)}</h3>${tags(t).s ? html`<p class="tags">${tags(t)}</p>` : ""}<p>${t.summary || shorten(plain(markup).replace(/ (?=[.,;:!?)])/g, ""), 160)}</p><p class="hint">${userLink(t.user_id, t.username)}${now && html`, updated ${when(now.created_at)}`}</p></div>
      <p class="num">${rated(t)}<span><b>${fmt(all.reduce((n, v) => n + v.downloads, 0))}</b> downloads</span></p></li>`; })}</ul>`;
}
export function sortTabs(kind: string, sort: string, href: (sort: string) => string): Raw {
  const all = X.sortsOf(kind), now = all.some(([k]) => k === sort) ? sort : "";
  return all.length ? html`<nav class="tabs" aria-label="${tr("Order")}">${all.map(([k, l]) => html`<a href="${href(k)}"${k === now && raw(' aria-current="page"')}>${l}</a>`)}</nav>` : html``;
}
/** Above everything by one member. */
export function onlyBy(n: Row, by: number): Raw {
  const u = by && db.get("SELECT id, username, avatar_at FROM users WHERE id = ? AND deleted_at IS NULL", by);
  if (!u) return html``;
  return html`<section class="panel blog">${avatar(u as any, "l")}<div><h2>${tr`${n.title} by ${u.username}`}</h2><p class="row"><a href="${url("member", u.id, u.username)}">Profile</a><a href="${url("forum", n.id, n.title)}">Show all</a></p></div></section>`;
}

/* ---------- Forms ---------- */

/**
 * A list of pictures or files. With JavaScript they are chosen, dragged and sorted right here.
 * Without it, the latest files that aren't used anywhere can be ticked.
 */
export function itemsField(c: Ctx, kind: string, items: X.Item[] = []): Raw {
  const album = kind === "gallery", max = album ? X.MAX_PICTURES : X.MAX_FILES, all = items.map((i) => ({ i, f: files.byKey(i.key) })).filter((x) => x.f);
  const free = c.user ? db.all(`SELECT * FROM files f WHERE user_id = ? AND big_id IS NULL ${album ? "AND mime LIKE 'image/%' " : ""}AND NOT EXISTS (SELECT 1 FROM file_uses u WHERE u.file_id = f.id) ORDER BY id DESC LIMIT 40`, c.user.id).filter((f) => !items.some((i) => i.key === f.key)) : [];
  const small = (f: Row) => X.smallHref({ ...f, small: db.value("SELECT key || '.' || ext FROM files WHERE big_id = ?", f.id) });
  const caption = (key: string, name: string, note = "") => album && html`<input name="note-${key}" value="${note}" maxlength="${X.MAX_NOTE}" placeholder="${tr("Caption (optional)")}" aria-label="${tr`Caption of ${name}`}">`;
  const row = (key: string, name: string, src: string, note: string, place: number) => html`<li>${src ? html`<img src="${src}" alt="">` : html`<span class="kind">${/[^.]*$/.exec(name)![0].slice(0, 5)}</span>`}<div><b>${name}</b><input type="hidden" name="item" value="${key}">
    ${caption(key, name, note)}<label class="check"><input type="checkbox" name="drop" value="${key}"> Take out</label><noscript><label>${tr("Position")} <input type="number" name="at-${key}" value="${place}" min="1" max="${max}"></label></noscript></div></li>`;
  return html`<fieldset class="attach" data-attach="${album ? "pictures" : "files"}" data-max="${max}"><legend>${album ? tr("Pictures") : tr("Files")}</legend>
    <ul>${all.map(({ i, f }, n) => row(f!.key, f!.name, files.isImage(f!) ? small(f!) : "", i.note, n + 1))}</ul>
    ${c.noFiles || !c.access.fileMb ? html`<p class="hint">${tr("You can't attach files here.")}</p>` : html`<div class="drop" hidden><button type="button" class="btn quiet" data-add>${icon("plus")}${album ? tr("Add pictures") : tr("Add files")}</button><span>or drag them here</span></div><p class="hint" role="status" data-status></p>
    <noscript>${free.length > 0 && html`<p>Your latest files that aren't used anywhere:</p>${free.map((f) => html`<label class="check"><input type="checkbox" name="item" value="${f.key}"> ${f.name} <span class="hint">${files.size(f.size)}</span></label>${caption(f.key, f.name)}`)}`}<p><a href="/files">Upload files</a> first, then choose them here.</p></noscript>
    <small>${tr`Up to ${c.access.fileMb} MB each.`} ${album ? tr("The first picture stands for the album. Place, time and camera are removed from photos.") : files.fileTypes().length ? tr`Allowed are images, ${files.fileTypes().join(", ")}.` : tr("Allowed are images.")}</small>`}</fieldset>`;
}
/** What albums and downloads ask for besides title and text. */
export function attachedFields(c: Ctx, kind: string, x: X.Attached = {}): Raw {
  if (kind !== "downloads") return html`${itemsField(c, kind, x.items)}<input type="hidden" name="attached" value="1">`;
  return html`${field({ label: tr("Version"), name: "version", value: x.version?.name ?? "1.0", attrs: `required maxlength="${X.MAX_NAME}" autocomplete="off"` })}${itemsField(c, kind, x.items)}
    ${field({ label: tr("Link, if the files lie elsewhere (optional)"), name: "link", type: "url", value: x.version?.link, attrs: 'maxlength="500" placeholder="https://"' })}<input type="hidden" name="attached" value="1">`;
}
export function readAttached(kind: string, f: Form): X.Attached | undefined {
  if (!needsFiles(kind)) return undefined;
  const out = new Set(f.all("drop")), keys = [...new Set(f.all("item"))].filter((k) => /^[\w-]{22}$/.test(k));
  // Without JavaScript the order comes as numbers. What was moved goes in front of what stood there, or behind it on the way down
  const place = (key: string, i: number) => { const at = f.int(`at-${key}`); return at > 0 ? at + Math.sign(at - i - 1) / 2 : i + 1; };
  const items = keys.map((key, i) => ({ key, note: f.str(`note-${key}`, 400), at: place(key, i) })).filter((x) => !out.has(x.key)).sort((a, b) => a.at - b.at).map(({ key, note }) => ({ key, note }));
  return kind === "downloads" ? { items, version: { name: f.str("version", 100), link: f.str("link", 600) } } : { items };
}

/** Stars to choose in the form for comments. `now` is what was given before. */
export const starsField = (now = 0): Raw => html`<fieldset class="rate"><legend>${tr("Your rating")}</legend><label class="none"><input type="radio" name="stars" value="0"${!now && raw(" checked")}> ${tr("No rating")}</label>${[1, 2, 3, 4, 5].map((n) => html`<label title="${plural(n, "star", "stars")}"><input type="radio" name="stars" value="${n}"${n === now && raw(" checked")}><span class="sr">${plural(n, "star", "stars")}</span><i aria-hidden="true">★</i></label>`)}</fieldset>`;
export const readStars = (f: Form): number | undefined => { const n = f.int("stars"); return f.has("stars") && n >= 0 && n <= 5 ? n : undefined; };
/** Above the text box for comments on a download. */
export function rateField(c: Ctx, t: Row, now = 0): Raw {
  if (P.mayRate(c.access, t)) return starsField(now);
  const mine = c.user && X.reviewBy(t.id, c.user.id);
  return mine ? html`<p class="hint">${tr`You gave it ${plural(mine.stars, "star", "stars")}.`} <a href="/post/${mine.id}/edit">Change your rating</a></p>` : html``;
}

/* ---------- One picture ---------- */

get("/picture/:id/:key", (c) => {
  const { p, t } = postOr404(c), list = X.versionOf(p.id) ? [] : X.itemsOf(p.id).filter(files.isImage), i = list.findIndex((f) => f.key === c.params.key), f = list[i];
  if (!f) throw notFound("This picture doesn't exist any more.");
  const at = (n: number) => `/picture/${p.id}/${list[n].key}`, back = p.id === t.first_post_id ? url("topic", t.id, t.title) : `/post/${p.id}`, title = f.note || t.title;
  return c.html(layout(c, { title, crumbs: [...crumbs(c, c.access.nodes.get(t.forum_id)), [back, t.title]], meta: { hide: true }, body: html`<div class="head"><div><h1>${title}</h1><p>${tr`Picture ${i + 1} of ${list.length}`} · ${userLink(p.user_id, db.value("SELECT username FROM users WHERE id = ?", p.user_id))}, ${when(p.created_at)}</p></div>
      <div class="row"><a class="btn quiet" href="${back}">${icon("left")}${p.id === t.first_post_id ? tr("Whole album") : tr("Back to the post")}</a><a class="btn quiet" href="${files.href(f)}">Full size</a></div></div>
    <figure class="viewer" data-viewer><img src="${files.href(f)}" alt="${f.note || tr`Picture ${i + 1} of ${list.length}`}" width="${f.width}" height="${f.height}">
      ${i > 0 && html`<a class="prev" rel="prev" href="${at(i - 1)}" aria-label="Previous picture">${icon("left")}</a>`}${i < list.length - 1 && html`<a class="next" rel="next" href="${at(i + 1)}" aria-label="Next picture">${icon("right")}</a>`}</figure>
    ${list.length > 1 && html`<nav class="film" aria-label="${tr("Pictures")}">${list.map((x, n) => html`<a href="${at(n)}"${n === i && raw(' aria-current="page"')}><img src="${X.smallHref(x)}" alt="${x.note || tr`Picture ${n + 1} of ${list.length}`}" loading="lazy"></a>`)}</nav>`}` }));
});

/* ---------- Versions ---------- */

/** Files that lie elsewhere. Only the stored address is used, and the visit is counted. */
get("/download/:id", (c) => {
  const { p, t } = postOr404(c), v = X.versionOf(p.id);
  if (!v?.link) throw notFound("This download doesn't exist any more.");
  refuseLoad(c, t);
  if (c.user?.id !== p.user_id) X.countLink(p.id, String(c.user?.id ?? c.ip));
  return { status: 302, headers: { Location: new URL(v.link).href, "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" }, body: "" };
});
/** Says why, and leads guests to the login. */
export function refuseLoad(c: Ctx, t: Row) {
  if (mayLoad(c, t)) return;
  if (!c.user) throw new Redirect(`/login?next=${encodeURIComponent(url("topic", t.id, t.title))}`);
  throw forbidden("You can't download files here.");
}

function versionPage(c: Ctx, t: Row, v: { body: string; attached: X.Attached }, error = ""): Raw {
  c.noFiles = !c.access.fine("attach", t.forum_id);
  const last = X.versionsOf(t.id)[0]?.name;
  return layout(c, { title: tr("New version"), crumbs: [...crumbs(c, c.access.nodes.get(t.forum_id)), [url("topic", t.id, t.title), t.title]], body: html`<h1>${tr`New version of ${t.title}`}</h1>${last && html`<p>${tr`The current one is ${last}.`} Everyone who follows this download will hear about the new one.</p>`}${problem(error)}
    <form method="post" class="panel form">${attachedFields(c, "downloads", v.attached)}${editor(v.body, "", tr("What's new"))}<button class="btn">Publish version</button></form>` });
}
const releaseOr404 = (c: Ctx): Row => { c.need(); const t = topicOr404(c, c.id); if (!P.mayRelease(c.access, t)) throw forbidden(); return t; };
get("/topic/:id/version", (c) => c.html(versionPage(c, releaseOr404(c), { body: "", attached: { version: { name: "", link: "" } } })));
post("/topic/:id/version", async (c) => {
  const t = releaseOr404(c), f = await c.form(), attached = readAttached("downloads", f)!, body = f.text("body"), error = P.versionProblem(c.access, t, body, attached);
  if (error) return c.html(versionPage(c, t, { body, attached }, error), 422);
  throttle(c);
  const pending = F.needsApproval(c.access, t.forum_id, `${body} ${X.attachedText(attached)}`), id = F.createReply(t, c.user!.id, body, pending, attached);
  return pending ? c.redirect(url("topic", t.id, t.title), WAITING) : c.redirect(postUrl(c, { id }, t), "The new version is published.");
});
