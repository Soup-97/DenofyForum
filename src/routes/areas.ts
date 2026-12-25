/** Lists and forms of articles, blogs and databases. A single article is shown by the topic page, see forums.ts. */
import { tr, trPairs } from "../i18n.ts";
import { get, notFound, post, type Ctx, type Form } from "../http.ts";
import { html, raw, type Raw } from "../html.ts";
import { db, type Row } from "../db.ts";
import * as A from "../areas.ts";
import { logAction, render } from "../forum.ts";
import { symbol } from "../icons.ts";
import { plain, shorten } from "../seo.ts";
import { fmt, plural, shortDate, url } from "../util.ts";
import { avatar, field, goneTag, icon, labelTags, problem, select, tally, userLink, when } from "../views/layout.ts";
import { seesProfile } from "../who.ts";
import { adminPage, forumOf } from "./admin.ts";
import { albums, downloads, pictureFor } from "./attached.ts";

/** At 220 words a minute. */
export const readingTime = (markup: string) => { const n = Math.max(1, Math.round(plain(markup).split(" ").length / 220)); return tr`${plural(n, "minute", "minutes")} to read`; };
export const comments = (t: Row) => plural(t.reply_count, "comment", "comments");

/** One value for people to read. */
export function showValue(f: A.DataField, value = ""): Raw | string {
  if (f.type === "check") return value ? tr("Yes") : tr("No");
  if (!value) return "–";
  if (f.type === "number") return fmt(Number(value));
  if (f.type === "date") return shortDate(Date.parse(`${value}T12:00:00`));
  if (f.type === "link") return html`<a href="${value}" rel="nofollow ugc noopener">${new URL(value).host.replace(/^www\./, "")}</a>`;
  return f.type === "long" ? html`<span class="pre">${value}</span>` : value;
}
/** The fields of one entry above its text. */
export function facts(t: Row): Raw {
  const fields = A.fieldsOf(t.forum_id), v = A.valuesOf([t.id]).get(t.id) ?? {}, shown = fields.filter((f) => v[f.id] || f.type === "check");
  return shown.length ? html`<dl class="facts panel">${shown.map((f) => html`<div><dt>${f.title}</dt><dd>${showValue(f, v[f.id])}</dd></div>`)}</dl>` : html``;
}

const link = (t: Row) => url("topic", t.id, t.title) + (t.new_count > 0 && t.reply_count > 0 ? "?new=1" : "");
const byline = (t: Row, more?: unknown) => html`<p class="by">${avatar({ id: t.user_id, username: t.username, avatar_at: t.avatar_at }, "s")}<span>${userLink(t.user_id, t.username)}<br>${when(t.created_at)}${more}</span></p>`;
const tags = (t: Row) => html`${t.pinned ? html`<span class="tag">${icon("pin")}Pinned</span>` : ""}${goneTag(t)}${labelTags(t)}`;

/** Articles, blog entries, or entries of a database with their picture. */
export function cards(list: Row[], area?: Row, first = false): Raw {
  const fields = area?.kind === "data" ? A.fieldsOf(area.id).filter((f) => f.listed) : [], values = fields.length ? A.valuesOf(list.map((t) => t.id)) : new Map<number, A.Values>();
  const shown = list.map((t) => { const markup: string = db.value("SELECT html FROM posts WHERE id = ?", t.first_post_id) ?? ""; return { t, markup, picture: pictureFor(t.first_post_id, markup) }; }), some = shown.some((x) => x.picture);
  return html`<ul class="cards${first ? " lead" : ""}">${shown.map(({ t, markup, picture }) => {
    const v = values.get(t.id) ?? {};
    return html`<li class="panel${t.new_count > 0 ? " fresh" : ""}${t.deleted_at ? " gone" : ""}">${picture && html`<div class="pic"><img src="${picture}" alt="" loading="lazy"></div>`}${!picture && some && html`<div class="pic none c${t.id % 5}" aria-hidden="true">${symbol(area?.icon || "book")}</div>`}
      <div class="text">${tags(t).s ? html`<p class="tags">${tags(t)}</p>` : ""}<h3><a href="${link(t)}">${t.title}</a>${t.new_count > 0 && html`<span class="new">new</span>`}</h3>
        ${fields.length ? html`<dl class="short">${fields.filter((f) => v[f.id]).map((f) => html`<div><dt>${f.title}</dt><dd>${showValue(f, v[f.id])}</dd></div>`)}</dl>` : html`<p class="start">${t.summary || shorten(plain(markup).replace(/ (?=[.,;:!?)])/g, ""), 180)}</p>`}
        ${byline(t, html` ${fields.length || area?.kind === "data" ? "" : html`<span>· ${readingTime(markup)}</span> `}${t.reply_count > 0 && html`<span>· ${comments(t)}</span>`}`)}</div></li>`; })}</ul>`;
}

function table(list: Row[], fields: A.DataField[], voting: boolean): Raw {
  const shown = fields.filter((f) => f.listed), values = A.valuesOf(list.map((t) => t.id));
  return html`<div class="panel scroll"><table class="entries"><thead><tr><th>Name</th>${shown.map((f) => html`<th${f.type === "number" && raw(' class="right"')}>${f.title}</th>`)}<th>By</th>${voting && html`<th class="right">Votes</th>`}<th class="right">Comments</th></tr></thead><tbody>${list.map((t) => html`<tr${t.deleted_at && raw(' class="gone"')}>
    <td><a href="${link(t)}"><b>${t.title}</b></a>${tally(t.new_count)} ${tags(t)}</td>${shown.map((f) => html`<td${f.type === "number" && raw(' class="right"')}>${showValue(f, values.get(t.id)?.[f.id])}</td>`)}
    <td>${userLink(t.user_id, t.username)}</td>${voting && html`<td class="right">${fmt(t.vote_count)}</td>`}<td class="right">${fmt(t.reply_count)}</td></tr>`)}</tbody></table></div>`;
}
/** The list of an area, without anything around it. */
export const areaList = (n: Row, list: Row[], fields: A.DataField[], first: boolean): Raw => n.kind === "gallery" ? albums(list, n) : n.kind === "downloads" ? downloads(list, n) : n.kind === "data" && n.display !== "cards" ? table(list, fields, !!n.voting) : cards(list, n, first && n.kind !== "data");

export const filterOf = (c: Ctx, fields: A.DataField[]): A.Filter => ({ q: c.q("f").trim().slice(0, 100), by: Number(c.q("by")) || 0, sort: c.q("sort").slice(0, 12), is: Object.fromEntries(fields.map((f) => [f.id, c.q(`d${f.id}`)]).filter(([, v]) => v)) });
/** Search, choices and order of a database. */
export function filterForm(c: Ctx, n: Row, fields: A.DataField[], f: A.Filter): Raw {
  const label = c.q("label"), sorts: [string, string][] = [["", tr("Newest first")], ["title", tr("By name")], ...(n.voting ? [["votes", tr("Most votes")] as [string, string]] : []),
    ...fields.filter((x) => ["number", "date"].includes(x.type)).flatMap((x): [string, string][] => [[String(x.id), tr`${x.title}, smallest first`], [`-${x.id}`, tr`${x.title}, largest first`]]), ...fields.filter((x) => ["text", "choice"].includes(x.type)).map((x): [string, string] => [String(x.id), tr`By “${x.title}”`])];
  return html`<form class="panel form filter" action="${url("forum", n.id, n.title)}">${label && html`<input type="hidden" name="label" value="${label}">`}
    ${field({ label: tr("Find an entry"), name: "f", type: "search", value: f.q })}
    ${fields.filter((x) => x.type === "choice").map((x) => select(x.title, `d${x.id}`, [["", tr("Any")], ...A.optionsOf(x).map((o): [string, string] => [o, o])], f.is[x.id] ?? ""))}
    ${fields.filter((x) => x.type === "check").map((x) => select(x.title, `d${x.id}`, [["", tr("Any")], ["1", tr("Yes")]], f.is[x.id] ?? ""))}
    ${select(tr("Order"), "sort", sorts, f.sort)}<button class="btn quiet">Show</button></form>`;
}

/** Above the entries of a blog area: who writes here, or whose blog this is. */
export function blogHead(c: Ctx, n: Row, by: number): Raw {
  if (by) {
    const u = db.get("SELECT id, username, avatar_at, bio, see_profile FROM users WHERE id = ? AND deleted_at IS NULL", by);
    if (!u) throw notFound("This member doesn't exist.");
    return html`<section class="panel blog">${avatar(u as any, "l")}<div><h2>${tr`Blog of ${u.username}`}</h2>${u.bio && seesProfile(c.access, u) && html`<p>${shorten(plain(render(u.bio).html), 200)}</p>`}<p class="row"><a href="${url("member", u.id, u.username)}">Profile</a><a href="${url("forum", n.id, n.title)}">All blogs</a></p></div></section>`;
  }
  const list = c.access.ownOnly(n.id) ? [] : A.writers(n.id); // private: nobody learns who else writes
  return list.length ? html`<nav class="writers" aria-label="${tr("Blogs")}">${list.map((u) => html`<a href="?by=${u.id}">${avatar(u as any, "s")}<span>${u.username}<small>${plural(u.n, "entry", "entries")}</small></span></a>`)}</nav>` : html``;
}

/** What comes before and after an article: from the same area, in blogs from the same member. */
export function around(c: Ctx, t: Row, kind: string): Raw {
  const same = `t.forum_id = ${Number(t.forum_id)} AND t.deleted_at IS NULL AND ${c.access.topics}${kind === "blogs" ? ` AND t.user_id = ${Number(t.user_id)}` : ""}`;
  const older = db.get(`SELECT id, title FROM topics t WHERE ${same} AND id < ? ORDER BY id DESC LIMIT 1`, t.id), newer = db.get(`SELECT id, title FROM topics t WHERE ${same} AND id > ? ORDER BY id LIMIT 1`, t.id);
  return older || newer ? html`<nav class="around" aria-label="${tr("More to read")}">${older ? html`<a href="${url("topic", older.id, older.title)}" rel="prev"><small>Before this</small>${older.title}</a>` : html`<span></span>`}${newer && html`<a href="${url("topic", newer.id, newer.title)}" rel="next"><small>After this</small>${newer.title}</a>`}</nav>` : html``;
}

/* ---------- Writing ---------- */

export interface Extras { summary?: string; values?: A.Values }
/** What an area asks for besides title and text. */
export function extraFields(n: Row, x: Extras): Raw {
  if (n.kind === "gallery") return html``;
  if (n.kind !== "data") return n.kind ? html`<div class="field"><label for="f-summary">Summary <small class="opt">(optional)</small></label><textarea id="f-summary" name="summary" rows="2" maxlength="${A.MAX_SUMMARY}" aria-describedby="h-summary">${"\n"}${x.summary ?? ""}</textarea><small id="h-summary">Shown in lists and above the text. Without it, lists show how the text begins. The first picture in the text becomes the picture of the article.</small></div>` : html``;
  return html`<input type="hidden" name="extras" value="1">${A.fieldsOf(n.id).map((f) => {
    const name = `d${f.id}`, v = x.values?.[f.id] ?? "", must = f.must ? raw(" required") : "", label = html`${f.title}${!f.must && html` <small class="opt">(optional)</small>`}`;
    if (f.type === "check") return html`<label class="check"><input type="checkbox" name="${name}" value="1"${v && raw(" checked")}${must}> ${f.title}</label>`;
    if (f.type === "choice") return html`<div class="field"><label for="f-${name}">${label}</label><select id="f-${name}" name="${name}"${must}><option value="">${tr("Choose")}</option>${A.optionsOf(f).map((o) => html`<option${o === v && raw(" selected")}>${o}</option>`)}</select></div>`;
    if (f.type === "long") return html`<div class="field"><label for="f-${name}">${label}</label><textarea id="f-${name}" name="${name}" rows="3" maxlength="3000"${must}>${"\n"}${v}</textarea></div>`;
    return html`<div class="field"><label for="f-${name}">${label}</label><input id="f-${name}" name="${name}" value="${v}" type="${f.type === "date" ? "date" : f.type === "link" ? "url" : "text"}"${f.type === "number" && raw(' inputmode="decimal"')}${f.type === "text" && raw(' maxlength="200"')}${f.type === "link" && raw(' placeholder="https://"')}${must}></div>`;
  })}`;
}
export function readExtras(n: Row | undefined, f: Form): Extras & { error: string } {
  if (!n?.kind) return { error: "" };
  if (n.kind === "gallery") return { error: "" };
  if (n.kind !== "data") return { summary: f.text("summary"), error: "" };
  return A.readValues(A.fieldsOf(n.id), (x) => f.text(`d${x.id}`));
}

/* ---------- Admin: fields of a database ---------- */

const areaOr404 = (c: Ctx): Row => { c.needAdmin(); const n = forumOf(c, c.id); if (n?.kind !== "data") throw notFound(); return n; };
function fieldsPage(c: Ctx, n: Row, error = "", v: Record<string, unknown> = {}): Raw {
  const list = A.fieldsOf(n.id);
  const form = (f: Partial<A.DataField>) => { const id = f.id ?? 0, at = (k: string) => `${k}-${id}`; return html`<form method="post" action="/admin/forums/${n.id}/fields" class="panel form">${id > 0 && html`<input type="hidden" name="id" value="${id}">`}
    <h3>${id ? f.title : tr("New field")}</h3><div class="inline two">${field({ label: tr("Name"), name: "title", id: at("t"), value: f.title, attrs: 'required maxlength="60"' })}
    <div class="field"><label for="${at("k")}">Kind</label><select id="${at("k")}" name="type">${trPairs(A.TYPES).map(([k, l]) => html`<option value="${k}"${k === f.type && raw(" selected")}>${l}</option>`)}</select></div></div>
    <div class="field"><label for="${at("o")}">Answers to choose from, one per line</label><textarea id="${at("o")}" name="options" rows="3" maxlength="3000">${"\n"}${f.options ?? ""}</textarea></div>
    <label class="check"><input type="checkbox" name="must"${f.must && raw(" checked")}> Must be filled in</label><label class="check"><input type="checkbox" name="listed"${(f.listed ?? 1) && raw(" checked")}> Show in the list, too</label>
    ${field({ label: tr("Order"), name: "position", id: at("p"), type: "number", value: f.position ?? list.length + 1 })}
    <div class="row"><button class="btn">Save field</button>${id > 0 && html`<button class="btn danger" formaction="/admin/forums/${n.id}/fields/${id}/delete" formnovalidate data-confirm="Delete “${f.title}”? What entries say in it is deleted, too.">Delete</button>`}</div></form>`; };
  return adminPage(c, n.title, html`<h2>${tr`Fields of ${n.title}`}</h2><p><a href="/admin/forums/${n.id}">Settings of this area</a> · <a href="${url("forum", n.id, n.title)}">Open it</a></p>${problem(error)}
    <p>Every entry has a name and a text. These fields come on top, for example a price, a year or a place. Lists can be sorted and narrowed down by them.</p>
    ${list.map((f) => html`<details class="panel fold"${v.id === f.id && raw(" open")}><summary><b>${f.title}</b> <span class="hint">${tr(A.TYPES.find(([k]) => k === f.type)![1])}${!!f.must && `, ${tr("required")}`}</span></summary>${form(v.id === f.id ? v : f)}</details>`)}
    ${list.length < A.MAX_FIELDS && form(v.id ? {} : v)}`);
}
get("/admin/forums/:id/fields", (c) => { const n = areaOr404(c); return c.html(fieldsPage(c, n)); });
post("/admin/forums/:id/fields", async (c) => {
  const n = areaOr404(c), f = await c.form(), id = f.int("id"), list = A.fieldsOf(n.id), old = list.find((x) => x.id === id);
  if (id && !old) throw notFound();
  const v = { id: old?.id, title: f.str("title", 60), type: f.str("type") as A.FieldType, options: [...new Set(f.text("options").split("\n").map((o) => o.trim().slice(0, 100)).filter(Boolean))].slice(0, 50).join("\n"), must: f.has("must") ? 1 : 0, listed: f.has("listed") ? 1 : 0, position: f.int("position") };
  const used = !!old && old.type !== v.type && !!db.get("SELECT 1 FROM data_values WHERE field_id = ? LIMIT 1", old.id);
  const error = !v.title ? "Enter a name." : !A.TYPES.some(([k]) => k === v.type) ? "Choose a kind." : v.type === "choice" && !v.options ? "Enter the answers to choose from."
    : used ? "Entries already use this field, so its kind can't change any more. Make a new field instead." : !old && list.length >= A.MAX_FIELDS ? "There are enough fields." : list.some((x) => x.id !== id && x.title === v.title) ? "There already is a field with this name." : "";
  if (error) return c.html(fieldsPage(c, n, error, v), 422);
  if (old) db.run("UPDATE data_fields SET title = ?, type = ?, options = ?, must = ?, listed = ?, position = ? WHERE id = ?", v.title, v.type, v.options, v.must, v.listed, v.position, old.id);
  else db.run("INSERT INTO data_fields (node_id, title, type, options, must, listed, position) VALUES (?, ?, ?, ?, ?, ?, ?)", n.id, v.title, v.type, v.options, v.must, v.listed, v.position);
  logAction(c.user!.id, "Forum changed", `${n.title}: ${v.title}`, `/admin/forums/${n.id}/fields`);
  return c.redirect(`/admin/forums/${n.id}/fields`, tr`“${v.title}” saved.`);
});
post("/admin/forums/:id/fields/:field/delete", (c) => {
  const n = areaOr404(c), f = A.fieldsOf(n.id).find((x) => String(x.id) === c.params.field);
  if (!f) throw notFound();
  db.run("DELETE FROM data_fields WHERE id = ?", f.id);
  logAction(c.user!.id, "Forum changed", `${n.title}: ${f.title}`, `/admin/forums/${n.id}/fields`);
  return c.redirect(`/admin/forums/${n.id}/fields`, tr`“${f.title}” deleted.`);
});
