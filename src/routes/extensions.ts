/** Admin, Extensions: switching them on and off, their settings, and the files they bring for browsers. */
import { readFile } from "node:fs/promises";
import { cleanSetting, listExtensions, exists, manifest, publicFile, saveOptions, setEnabled, settingsOf, type Setting } from "../extension.ts";
import { logAction } from "../forum.ts";
import { html, raw, type Raw } from "../html.ts";
import { get, notFound, post, type Ctx } from "../http.ts";
import { tr, trPairs } from "../i18n.ts";
import { field, problem, select } from "../views/layout.ts";
import { adminPage } from "./admin.ts";

const list = (c: Ctx, error = "") => {
  const all = listExtensions();
  return adminPage(c, "Extensions", html`${problem(error)}<p>Extensions add functions. They live in the folder <code>extensions</code> and have full access to the server, so only enable code from a source you trust.</p>
    <h2 class="sr">Installed</h2>${all.length ? html`<ul class="shelf">${all.map((x) => html`<li class="panel"><h3>${tr(x.name)}${x.running && html` <span class="tag good">On</span>`}</h3><p>${tr(x.description)}</p>
      <p class="hint">${x.version && tr`Version ${x.version}`}${x.author && tr` by ${x.author}`}${x.homepage && html` · <a href="${x.homepage}" rel="noopener">Website</a>`}</p>${x.error && html`<p class="note bad">${tr(x.error)}</p>`}
      <form method="post" action="/admin/extensions/${x.id}" class="row"><button class="btn small${x.enabled ? " quiet" : ""}" name="on" value="${x.enabled ? 0 : 1}">${x.enabled ? tr("Switch off") : tr("Switch on")}<span class="sr">: ${tr(x.name)}</span></button>${x.enabled && !x.running && html`<button class="btn small" name="on" value="1">Try again</button>`}${x.settings && html`<a class="btn quiet small" href="/admin/extensions/${x.id}">Settings<span class="sr">: ${tr(x.name)}</span></a>`}</form></li>`)}</ul>`
    : html`<p class="empty panel">No extensions found.</p>`}
    <p class="hint">How to write your own is explained in docs/EXTENSIONS.md. If one breaks the forum, start the server with SAFE_MODE=1 and switch it off here.</p>`);
};
get("/admin/extensions", (c) => { c.needAdmin(); return c.html(list(c)); });
post("/admin/extensions/:name", async (c) => {
  const me = c.needAdmin(), id = c.params.name, on = (await c.form()).str("on") === "1";
  if (!exists(id)) throw notFound();
  const error = await setEnabled(id, on);
  if (error) return c.html(list(c, error), 422);
  logAction(me.id, on ? "Extension enabled" : "Extension disabled", id, "/admin/extensions");
  return c.redirect(on && settingsOf(id) ? `/admin/extensions/${id}` : "/admin/extensions", on ? "The extension is on." : "The extension is off.");
});

const input = (c: Ctx, s: Setting, value: string): Raw => {
  const hint = s.hint && tr(s.hint), label = tr(s.label), name = `s-${s.name}`;
  const under = hint && html`<small id="h-${name}">${hint}</small>`;
  if (s.type === "yesno") return html`<div class="field"><label><input type="checkbox" name="${name}" value="1"${value === "1" && raw(" checked")}> ${label}</label>${under}</div>`;
  if (s.type === "long") return html`<div class="field"><label for="f-${name}">${label}</label><textarea id="f-${name}" name="${name}" rows="8" maxlength="${s.max ?? 20_000}"${hint && html` aria-describedby="h-${name}"`}>${"\n"}${value}</textarea>${under}</div>`;
  if (s.type === "choice") return html`${select(label, name, trPairs(s.choices ?? []), value)}${hint && html`<p class="hint">${hint}</p>`}`;
  if (s.type === "forum") return html`${select(label, name, [["0", tr("None")], ...[...c.access.nodes.values()].filter((n) => n.type === "forum").map((n): [number, string] => [n.id, n.title])], value)}${hint && html`<p class="hint">${hint}</p>`}`;
  return field({ label, name, value, hint: hint || undefined, type: s.type === "number" ? "number" : "text", attrs: s.type === "number" ? `min="${Number(s.min ?? 0)}" max="${Number(s.max ?? 1_000_000)}" step="any"` : `maxlength="${Number(s.max ?? 300)}"` });
};
const known = (c: Ctx) => { const x = settingsOf(c.params.name); if (!x) throw notFound(); return x; };
get("/admin/extensions/:name", (c) => {
  c.needAdmin();
  const { list, value } = known(c), m = manifest(c.params.name);
  return c.html(adminPage(c, "Extensions", html`<h2>${tr(m.name)}</h2><p>${tr(m.description)}</p>
    <form method="post" action="/admin/extensions/${c.params.name}/settings" class="panel form">${list.map((s) => input(c, s, value(s.name)))}<button class="btn">Save settings</button></form><p><a href="/admin/extensions">All extensions</a></p>`));
});
post("/admin/extensions/:name/settings", async (c) => {
  const me = c.needAdmin(), { list } = known(c), f = await c.form();
  saveOptions(c.params.name, Object.fromEntries(list.map((s) => [s.name, cleanSetting(s, f.text(`s-${s.name}`))])));
  logAction(me.id, "Extension changed", c.params.name, `/admin/extensions/${c.params.name}`);
  return c.redirect(`/admin/extensions/${c.params.name}`, "Settings saved.");
});

get("/ext/:name/:file", async (c) => {
  const f = publicFile(c.params.name, c.params.file);
  if (!f) throw notFound();
  return { status: 200, headers: { "Content-Type": f.type, "Cache-Control": c.q("v") ? "public, max-age=31536000, immutable" : "no-cache" }, body: await readFile(f.path) };
});
