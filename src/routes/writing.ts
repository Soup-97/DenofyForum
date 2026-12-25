/** Everything around the text box: files, drafts, scheduled topics, similar topics. */
import { tr } from "../i18n.ts";
import { forbidden, get, HttpError, notFound, post, Redirect, type Ctx } from "../http.ts";
import { html } from "../html.ts";
import { db, type Row } from "../db.ts";
import { countFile } from "../attached.ts";
import * as D from "../drafts.ts";
import * as files from "../files.ts";
import { logAction, similar } from "../forum.ts";
import { HOUR, Limiter, MIN, fmt, fullDate, plural, url } from "../util.ts";
import { layout, problem, when } from "../views/layout.ts";
import { topicForm } from "./forums.ts";

/* ---------- Files ---------- */

export const uploads = new Limiter(100, HOUR);

/** The one file of a form that was sent without JavaScript. */
export function fileOf(body: Buffer, type: string): { name: string; data: Buffer } | undefined {
  const b = /;\s*boundary=(?:"([^"]{1,200})"|([^\s;]{1,200}))/i.exec(type);
  if (!b) return undefined;
  const mark = Buffer.from(`--${b[1] ?? b[2]}`);
  for (let at = body.indexOf(mark); at >= 0;) {
    const start = at + mark.length + 2, next = body.indexOf(Buffer.concat([Buffer.from("\r\n"), mark]), start - 2);
    const gap = body.indexOf("\r\n\r\n", start);
    if (next < 0 || gap < 0) return undefined;
    const name = gap < next && /filename="((?:[^"\r\n]|\\")*)"/i.exec(body.toString("utf8", start, gap))?.[1];
    if (name) return { name: name.replaceAll("%22", '"'), data: body.subarray(gap + 4, next) };
    at = next + 2;
  }
}

function filesPage(c: Ctx, error = "", fresh?: Row) {
  const u = c.need();
  const file_mb = c.access.fileMb, quota_mb = c.access.quotaMb;
  const total: number = db.value("SELECT COUNT(*) FROM files WHERE user_id = ? AND big_id IS NULL", u.id);
  const list = db.all("SELECT f.*, (SELECT post_id FROM file_uses x WHERE x.file_id = f.id AND post_id IS NOT NULL LIMIT 1) post, EXISTS (SELECT 1 FROM file_uses x WHERE x.file_id = f.id) used FROM files f WHERE user_id = ? AND big_id IS NULL ORDER BY id DESC LIMIT 50 OFFSET ?", u.id, (c.page - 1) * 50);
  return layout(c, { title: tr("My files"), body: html`<h1>My files</h1>${problem(error)}
    ${fresh && html`<div class="note ok" role="status"><p>Uploaded. Copy this into your text:</p><pre>${files.markdown(fresh)}</pre></div>`}
    ${file_mb > 0 && html`<form method="post" action="/files" enctype="multipart/form-data" class="panel form"><div class="field"><label for="f-file">Upload a file</label><input id="f-file" name="file" type="file" required aria-describedby="h-file">
      <small id="h-file">Up to ${file_mb} MB. Images${files.fileTypes().map((t) => `, ${t}`).join("")}. Place, time and camera are removed from photos, but not from other files.</small></div><button class="btn">Upload</button></form>`}
    <p>${files.size(files.usedBy(u.id))} of ${fmt(quota_mb)} MB used.</p>
    ${list.length ? html`<h2>${plural(total, "file", "files")}</h2><ul class="files">${list.map((f) => html`<li class="panel">${files.isImage(f) ? html`<img src="${files.href(f)}" alt="" loading="lazy">` : html`<span class="kind">${f.ext}</span>`}
      <div><a href="${files.href(f)}">${f.name}</a><p class="hint">${files.size(f.size)}, ${when(f.created_at)}. ${f.post ? html`<a href="/post/${f.post}">Used in a post</a>` : f.used ? tr("Used in a message") : tr("Not used. Deleted after a week")}</p><code>${files.markdown(f)}</code></div>
      <form method="post" action="/file/${f.key}/delete" data-confirm="Delete “${f.name}”? It disappears from every text that shows it."><button class="btn quiet small">Delete<span class="sr"> ${f.name}</span></button></form></li>`)}</ul>
      ${total > c.page * 50 && html`<p><a href="?page=${c.page + 1}">Older files</a></p>`}` : html`<p class="empty panel">Nothing uploaded yet.</p>`}` });
}
get("/files", (c) => c.html(filesPage(c, "", c.q("new") ? db.get("SELECT * FROM files WHERE key = ? AND user_id = ?", c.q("new"), c.need().id) : undefined)));
post("/files", async (c) => {
  const u = c.needConfirmed();
  const script = !!c.req.headers.accept?.includes("application/json");
  const type = String(c.req.headers["content-type"] ?? "");
  const data = await c.raw(c.access.fileMb * files.MB + 20_000);
  if (uploads.blocked(String(u.id))) throw new HttpError(429, "You've uploaded a lot in the last hour. Try again later.");
  if (!c.q("small")) uploads.hit(String(u.id));
  // A small copy of a picture that was just uploaded, for lists. It belongs to the big one
  const big = script && c.q("small") ? files.byKey(c.q("small")) : undefined;
  if (script && c.q("small") && (!big || big.user_id !== u.id || big.big_id || !files.isImage(big) || db.get("SELECT 1 FROM files WHERE big_id = ?", big.id))) throw new HttpError(422, "There is no picture that needs this copy.");
  const file = script ? { name: c.q("name"), data } : fileOf(data, type);
  const r = file ? files.store(c.access, file.name, file.data, false, big) : "Choose a file.";
  if (typeof r === "string") { if (script) throw new HttpError(422, r); return c.html(filesPage(c, r), 422); }
  return script ? c.json({ markdown: files.markdown(r), key: r.key, name: r.name, href: files.href(r), image: files.isImage(r) }) : c.redirect(`/files?new=${r.key}`);
});

get("/file/:name", async (c) => {
  const [key, ext] = c.params.name.split(".");
  const f = files.byKey(key);
  if (f && f.ext === ext && !files.mayOpen(c.access, f) && files.mayOpen(c.access, f, false)) {
    if (!c.user) throw new Redirect(`/login?next=${encodeURIComponent(c.path)}`);
    throw forbidden("You can't download files here.");
  }
  if (!f || f.ext !== ext || !files.mayOpen(c.access, f)) throw notFound("This file doesn't exist, or you're not allowed to see it.");
  const etag = `"${f.key}"`;
  const headers = {
    "Content-Type": f.mime, "Cache-Control": "private, no-cache", ETag: etag, "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    "Content-Disposition": `${files.isImage(f) ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(f.name.toWellFormed()).replace(/['()*]/g, (x: string) => "%" + x.charCodeAt(0).toString(16))}`,
  };
  if (c.req.headers["if-none-match"] === etag) return { status: 304, headers, body: "" };
  const body = await files.read(f);
  if (!body) throw notFound("This file is missing on the server.");
  if (c.req.method === "GET" && c.user?.id !== f.user_id) countFile(f, String(c.user?.id ?? c.ip));
  return { status: 200, headers, body };
});
post("/file/:key/delete", (c) => {
  const u = c.need();
  const f = files.byKey(c.params.key);
  if (!f || f.user_id !== u.id) throw notFound();
  files.remove(f);
  return c.redirect("/files", "File deleted.");
});
/** For illegal content: gone at once, no trash. */
post("/post/:id/files/delete", (c) => {
  const u = c.need();
  const p = db.get("SELECT p.id, t.forum_id, t.title FROM posts p JOIN topics t ON t.id = p.topic_id WHERE p.id = ?", c.id);
  if (!p || !c.access.can("moderate", p.forum_id)) throw notFound();
  const list = files.ofPost(p.id);
  for (const f of list) files.remove(f, true);
  logAction(u.id, "Files deleted for good", `${p.title} (${list.length})`, `/post/${p.id}`, p.forum_id);
  return c.redirect(`/post/${p.id}`, "The files were deleted for good.");
});

/* ---------- Drafts ---------- */

const saves = new Limiter(60, MIN);
get("/api/draft", (c) => { const u = c.need(); return c.json(D.draft(u.id, c.q("key")) ?? {}); });
post("/api/draft", async (c) => {
  const u = c.need();
  if (saves.blocked(String(u.id))) throw new HttpError(429, "Slow down.");
  saves.hit(String(u.id));
  const f = await c.form();
  return c.json({ updated_at: D.saveDraft(u.id, f.str("key"), f.str("title", 120), f.text("body")) });
});

function origin(c: Ctx, key: string): [string, string] {
  const id = Number(/\d+$/.exec(key)?.[0]);
  if (key.startsWith("topic-")) {
    const t = db.get("SELECT id, title, forum_id, user_id FROM topics WHERE id = ? AND deleted_at IS NULL", id);
    return t && c.access.sees(t) ? [`Reply to ${t.title}`, `${url("topic", t.id, t.title)}#reply`] : ["Reply to a topic that is gone", ""];
  }
  if (key.startsWith("message-")) {
    const m = db.get("SELECT c.id, c.title FROM conversations c JOIN conversation_members m ON m.conversation_id = c.id WHERE c.id = ? AND m.user_id = ?", id, c.user!.id);
    return m ? [tr`Message in ${m.title}`, `/messages/${m.id}`] : ["Message", ""];
  }
  return key === "new-topic" ? ["New topic", "/new-topic"] : ["New message", "/messages/new"];
}
get("/drafts", (c) => {
  const u = c.need();
  const list = D.drafts(u.id), later = D.scheduled(u.id);
  return c.html(layout(c, { title: tr("Drafts"), narrow: true, body: html`<h1>Drafts</h1><p>Texts are saved while you type and are there on all your devices. After 90 days they are deleted.</p>
    ${later.length > 0 && html`<h2>Scheduled topics</h2>${later.map((s) => html`<article class="panel form"><h3>${s.title}</h3><p class="hint">In ${s.forum}, ${fullDate(s.publish_at)} (server time)</p>${problem(s.error)}
      <div class="row"><a class="btn quiet" href="/scheduled/${s.id}">Edit</a><form method="post" action="/scheduled/${s.id}/publish"><button class="btn quiet">Publish now</button></form>
      <form method="post" action="/scheduled/${s.id}/delete" data-confirm="Delete “${s.title}”?"><button class="btn danger">Delete</button></form></div></article>`)}<h2>Drafts</h2>`}
    ${list.length ? list.map((d) => { const [name, link] = origin(c, d.key); return html`<article class="panel form">${later.length ? html`<h3>${d.title || name}</h3>` : html`<h2>${d.title || name}</h2>`}<p class="hint">${d.title && `${name}, `}${when(d.updated_at)}</p><p class="pre">${d.body.slice(0, 300)}${d.body.length > 300 && "…"}</p>
      <div class="row">${link && html`<a class="btn quiet" href="${link}">Keep writing</a>`}<form method="post" action="/drafts/delete" data-confirm="Delete this draft?"><input type="hidden" name="key" value="${d.key}"><button class="btn danger">Delete</button></form></div></article>`; }) : html`<p class="empty panel">No drafts.</p>`}` }));
});
post("/drafts/delete", async (c) => {
  D.dropDraft(c.need().id, (await c.form()).str("key"));
  return c.redirect("/drafts", "Draft deleted.");
});

/* ---------- Scheduled topics ---------- */

const mine = (c: Ctx) => { const s = D.oneScheduled(c.need().id, c.id); if (!s) throw notFound(); return s; };
get("/scheduled/:id", (c) => {
  const s = mine(c), x = D.extrasOf(s);
  return c.html(topicForm(c, { forum: s.forum_id, title: s.title, body: s.body, labels: x.labelIds, question: x.poll?.question, options: x.poll?.options.join("\n"), multi: x.poll?.multi, days: x.poll?.days, at: s.publish_at, scheduled: s.id, summary: x.summary, values: x.values, attached: x.attached }));
});
post("/scheduled/:id/publish", (c) => {
  const id = D.publish(mine(c));
  return id ? c.redirect(`/topic/${id}`, "Published.") : c.redirect("/drafts");
});
post("/scheduled/:id/delete", (c) => { db.run("DELETE FROM scheduled WHERE id = ?", mine(c).id); return c.redirect("/drafts", "Scheduled topic deleted."); });

get("/api/similar", (c) => {
  c.need();
  return c.json(similar(c.access, c.q("q").slice(0, 150)).map((t) => ({ title: t.title, href: url("topic", t.id, t.title), solved: !!t.solution_id, replies: t.reply_count })));
});
