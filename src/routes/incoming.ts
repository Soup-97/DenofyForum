/** Administration of feeds whose entries become topics. */
import { tr } from "../i18n.ts";
import { get, post, notFound, type Ctx, type Form } from "../http.ts";
import { needsFiles } from "../areas.ts";
import { nameKey } from "../auth.ts";
import { html, raw, type Raw } from "../html.ts";
import { db, type Row } from "../db.ts";
import type { Feed } from "../feed-reader.ts";
import { logAction } from "../forum.ts";
import * as I from "../incoming.ts";
import { DAY, fullDate, plural, url } from "../util.ts";
import { field, problem, select, userLink, when } from "../views/layout.ts";
import { adminPage } from "./admin.ts";

const feedOr404 = (c: Ctx): Row => { c.needAdmin(); const f = db.get("SELECT f.*, u.username, n.title forum FROM feeds f JOIN users u ON u.id = f.user_id JOIN nodes n ON n.id = f.forum_id WHERE f.id = ?", c.id); if (!f) throw notFound("This feed doesn't exist any more."); return f; };
const every = (m: number) => m < 60 ? tr`every ${plural(m, "minute", "minutes")}` : m === 60 ? tr("every hour") : m < 1440 ? tr`every ${plural(Math.round(m / 60), "hour", "hours")}` : tr("once a day");
const state = (f: Row) => !f.active ? html`<span class="tag">Off</span>` : f.error ? html`<span class="tag bad">Failing</span>` : f.read_at ? html`<span class="tag good">Works</span>` : html`<span class="tag">Not read yet</span>`;

get("/admin/feeds", (c) => {
  c.needAdmin();
  const list = db.all("SELECT f.*, u.username, n.title forum, (SELECT COUNT(DISTINCT topic_id) FROM feed_entries e WHERE e.feed_id = f.id) topics FROM feeds f JOIN users u ON u.id = f.user_id JOIN nodes n ON n.id = f.forum_id ORDER BY f.id");
  return c.html(adminPage(c, tr("Feeds"), html`<h2>Topics from feeds</h2><p>News, blogs and podcasts offer their entries as RSS or Atom. Every new entry becomes a topic in the forum you choose.</p><div class="row start"><a class="btn" href="/admin/feeds/new">Add a feed</a></div>
    ${list.length ? list.map((f) => html`<article class="panel form"><h2 class="long"><a href="/admin/feeds/${f.id}">${f.url.replace(/^https?:\/\/(www\.)?/, "")}</a> ${state(f)}</h2>
      <p>${tr`Into ${f.forum}, written by ${f.username}, ${every(f.minutes)}.`} ${f.topics > 0 && tr`${plural(f.topics, "topic", "topics")} so far.`}</p>
      ${f.error && problem(I.inWords(f.error))}<p class="hint">${f.read_at && html`Last read: ${when(f.read_at)}`} ${!!f.active && f.next_at > Date.now() && html`<br>${html`Next time: ${fullDate(f.next_at)}`}`}</p></article>`) : html`<p class="empty panel">No feeds yet.</p>`}`));
});

type Draft = { id?: number; url: string; forum_id: number; name: string; prefix: string; minutes: number; active: boolean; whole: boolean; first: number };
function formPage(c: Ctx, v: Draft, error = "", seen?: Feed): Raw {
  const forums = [...c.access.nodes.values()].filter((n) => n.type === "forum" && n.kind !== "data" && !needsFiles(n.kind)).map((n): [string, string] => [String(n.id), n.title]), check = (name: string, on: boolean, label: string) => html`<label class="check"><input type="checkbox" name="${name}"${on && raw(" checked")}> ${label}</label>`;
  return adminPage(c, tr("Feeds"), html`<p><a href="/admin/feeds">All feeds</a></p><h2>${v.id ? tr("Change feed") : tr("Add a feed")}</h2>${problem(error)}
    ${seen && html`<section class="note points"><p><b>${seen.title || tr("Feed without a name")}</b> ${tr`has ${plural(seen.entries.length, "entry", "entries")}. The newest:`}</p><ul>${seen.entries.slice(0, 5).map((e) => html`<li>${e.link ? html`<a href="${e.link}" target="_blank" rel="noopener noreferrer">${e.title}</a>` : e.title}</li>`)}</ul></section>`}
    <form method="post" action="${v.id ? `/admin/feeds/${v.id}` : "/admin/feeds/new"}" class="panel form">
    ${field({ label: tr("Address"), name: "url", type: "url", value: v.url, hint: tr("Of the feed, or of a page that offers one."), attrs: 'required maxlength="1000" placeholder="https://…" autocapitalize="off" spellcheck="false"' })}
    ${select(tr("Forum"), "forum", forums, v.forum_id)}${field({ label: tr("Topics are written by"), name: "name", value: v.name, hint: tr("Name of a member who may start topics there. An account just for this makes clear where the topics come from."), attrs: 'required maxlength="24" autocapitalize="off" spellcheck="false"' })}
    ${field({ label: tr("Before every title"), name: "prefix", value: v.prefix, hint: tr("For example “News:”. Leave empty for nothing."), attrs: 'maxlength="30"' })}
    ${select(tr("Look for new entries"), "minutes", [15, 30, 60, 180, 360, 720, 1440].map((m) => [m, every(m)]), v.minutes)}
    ${!v.id && select(tr("Of the entries that are already there, take over"), "first", [[0, tr("none")], [1, tr("the newest")], ...[3, 5, 10].map((n): [number, string] => [n, tr`the newest ${n}`])], v.first)}
    ${check("whole", v.whole, tr("Take over the whole text"))}<small class="under">Otherwise only the beginning and a link to the source. Only take over whole texts if you may publish them.</small>
    ${!!v.id && check("active", v.active, tr("Read this feed"))}
    <div class="row"><button class="btn">${v.id ? tr("Save") : tr("Add")}</button><button class="btn quiet" name="try" value="1">Only check the address</button></div></form>`);
}
function read(c: Ctx, f: Form, id?: number): Draft {
  const minutes = f.int("minutes");
  return { id, url: f.str("url", 1000), forum_id: f.int("forum"), name: f.str("name", 60), prefix: f.str("prefix", 30), minutes: Math.min(Math.max(I.MIN_MINUTES, minutes || 60), 1440), active: id ? f.has("active") : true, whole: f.has("whole"), first: Math.min(Math.max(0, f.int("first")), 10) };
}
/** Checks everything, also whether the address really leads to a feed. */
async function examine(v: Draft): Promise<{ error: string; user: number; feed?: Feed }> {
  const u = db.get("SELECT id FROM users WHERE username_key = ? AND deleted_at IS NULL", nameKey(v.name));
  if (!/^https?:\/\//i.test(v.url) || !URL.canParse(v.url)) return { error: "Enter an address that starts with https://", user: 0 };
  try {
    const { feed } = await I.load(v.url);
    return { error: !u ? "There is no member with this name." : I.whyNot({ forum_id: v.forum_id, user_id: u.id }), user: u?.id ?? 0, feed };
  } catch (e) {
    if (e instanceof I.PageInstead && e.feed) { v.url = e.feed; return { error: "This is a web page. The address of its feed is filled in now. Have a look and send it again.", user: 0 }; }
    return { error: I.inWords(I.explain(e)), user: 0 };
  }
}
get("/admin/feeds/new", (c) => { const u = c.needAdmin(); return c.html(formPage(c, { url: "", forum_id: 0, name: u.username, prefix: "", minutes: 60, active: true, whole: false, first: 3 })); });
post("/admin/feeds/new", async (c) => {
  const u = c.needAdmin(), f = await c.form(), v = read(c, f), x = await examine(v);
  if (x.error || f.has("try")) return c.html(formPage(c, v, x.error, x.feed), x.error ? 422 : 200);
  if (db.get("SELECT 1 FROM feeds WHERE url = ? AND forum_id = ?", v.url, v.forum_id)) return c.html(formPage(c, v, "This feed already leads into this forum."), 422);
  const { id } = db.run("INSERT INTO feeds (url, forum_id, user_id, prefix, whole, first, minutes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", v.url, v.forum_id, x.user, v.prefix, v.whole ? 1 : 0, v.first, v.minutes, Date.now());
  logAction(u.id, "Feed added", v.url.slice(0, 200), `/admin/feeds/${id}`);
  const n = await I.readNow(Number(id)).catch(() => 0);
  return c.redirect("/admin/feeds", tr`The feed was added. ${plural(n, "new topic", "new topics")}.`);
});
get("/admin/feeds/:id", (c) => {
  const f = feedOr404(c), topics = db.all("SELECT DISTINCT t.id, t.title, t.created_at, t.deleted_at FROM feed_entries e JOIN topics t ON t.id = e.topic_id WHERE e.feed_id = ? ORDER BY t.id DESC LIMIT 10", f.id);
  return c.html(adminPage(c, tr("Feeds"), html`<p><a href="/admin/feeds">All feeds</a></p><h2 class="long">${f.url} ${state(f)}</h2>
    <section class="panel form"><p>${tr`Into ${f.forum}, written by ${f.username}, ${every(f.minutes)}.`}</p>${f.error && problem(I.inWords(f.error))}
      ${f.fails > 1 && html`<p class="hint">${tr`It failed ${plural(f.fails, "time", "times")} in a row. The forum keeps trying, but less often.`}</p>`}
      <p class="hint">${f.read_at && html`Last read: ${when(f.read_at)}`} ${!!f.active && f.next_at > Date.now() && html`<br>${html`Next time: ${fullDate(f.next_at)}`}`}</p>
      <div class="row"><form method="post" action="/admin/feeds/${f.id}/read"><button class="btn">Read it now</button></form><a class="btn quiet" href="/admin/feeds/${f.id}/edit">Change</a>
      <form method="post" action="/admin/feeds/${f.id}/delete" data-confirm="${tr("Remove this feed? Its topics stay.")}"><button class="btn quiet">Remove</button></form></div></section>
    <h2>Latest topics from it</h2>${topics.length ? html`<ul class="panel form points">${topics.map((t) => html`<li>${t.deleted_at ? html`<s>${t.title}</s>` : html`<a href="${url("topic", t.id, t.title)}">${t.title}</a>`} <span class="hint">${when(t.created_at)}</span></li>`)}</ul>` : html`<p class="empty panel">None yet.</p>`}`));
});
get("/admin/feeds/:id/edit", (c) => { const f = feedOr404(c); return c.html(formPage(c, { id: f.id, url: f.url, forum_id: f.forum_id, name: f.username, prefix: f.prefix, minutes: f.minutes, active: !!f.active, whole: !!f.whole, first: f.first })); });
post("/admin/feeds/:id", async (c) => {
  const old = feedOr404(c), f = await c.form(), v = read(c, f, old.id), x = await examine(v);
  // A feed that is out of order can still be switched off
  const error = !v.active && v.url === old.url && !f.has("try") && x.error && !x.user ? "" : x.error;
  if (error || f.has("try")) return c.html(formPage(c, v, error, x.feed), error ? 422 : 200);
  db.run("UPDATE feeds SET url = ?, forum_id = ?, user_id = ?, prefix = ?, whole = ?, minutes = ?, active = ?, etag = '', modified = '', error = '', fails = 0, next_at = ? WHERE id = ?", v.url, x.user ? v.forum_id : old.forum_id, x.user || old.user_id, v.prefix, v.whole ? 1 : 0, v.minutes, v.active ? 1 : 0, Math.min(old.next_at, Date.now() + DAY), old.id);
  logAction(c.user!.id, "Feed changed", v.url.slice(0, 200), `/admin/feeds/${old.id}`);
  return c.redirect(`/admin/feeds/${old.id}`, "Saved.");
});
post("/admin/feeds/:id/read", async (c) => {
  const f = feedOr404(c);
  try { return c.redirect(`/admin/feeds/${f.id}`, tr`${plural(await I.readNow(f.id), "new topic", "new topics")}.`); }
  catch { return c.redirect(`/admin/feeds/${f.id}`, "That didn't work. The reason is on this page."); }
});
post("/admin/feeds/:id/delete", (c) => {
  const f = feedOr404(c);
  db.run("DELETE FROM feeds WHERE id = ?", f.id);
  logAction(c.user!.id, "Feed removed", f.url.slice(0, 200), "/admin/feeds");
  return c.redirect("/admin/feeds", "The feed was removed. Its topics stay.");
});
