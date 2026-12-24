/** Pages for connecting other software: personal keys, webhooks. */
import { tr, trPairs } from "../i18n.ts";
import { get, HttpError, notFound, post, type Ctx } from "../http.ts";
import { html, raw } from "../html.ts";
import { db, type Row } from "../db.ts";
import { logAction } from "../forum.ts";
import { createKey, keysOf, MAX_KEYS, SCOPES } from "../keys.ts";
import { sendNewKey } from "../mails.ts";
import { newToken, plural } from "../util.ts";
import { field, layout, problem, select, when } from "../views/layout.ts";
import { EVENTS, FORMATS, test } from "../webhooks.ts";
import { adminPage } from "./admin.ts";
import { reauth, reauthFields } from "./reauth.ts";

export const ticks = (legend: string, name: string, options: Record<string, string>, chosen: string[]) => html`<fieldset class="list"><legend>${legend}</legend>${Object.entries(options).map(([k, l]) =>
  html`<label class="check"><input type="checkbox" name="${name}" value="${k}"${chosen.includes(k) && raw(" checked")}> <span>${tr(l)}</span></label>`)}</fieldset>`;

/* ---------- Personal keys ---------- */

const keysPage = (c: Ctx, error = "", fresh = "") => {
  const u = c.need(), list = keysOf(u.id);
  return layout(c, { title: tr("API keys"), narrow: true, body: html`<p><a href="/account">All settings</a></p><h1>API keys</h1>
    <p>With a key, a program can use this forum in your name. <a href="/developers">What programs can do</a></p>${problem(error)}
    ${fresh && html`<section class="note ok" role="status"><p>Your new key. <b>It is only shown now.</b> Treat it like a password.</p><pre class="key">${fresh}</pre></section>`}
    ${list.map((k) => html`<article class="panel form"><h2>${k.name}</h2><p>${k.scopes.split(" ").map((s: string) => tr(SCOPES[s])).join(". ")}.</p>
      <p class="hint">Made ${when(k.created_at)}, ${k.used_at ? html`last used ${when(k.used_at)}` : tr("never used")}${k.expires_at && (k.expires_at < Date.now() ? ", expired" : html`, valid until ${new Date(k.expires_at).toLocaleDateString("en-GB")}`)}</p>
      <form method="post" action="/account/keys/${k.id}/delete" data-confirm="Delete “${k.name}”? Programs that use it stop working."><button class="btn danger">Delete<span class="sr"> ${k.name}</span></button></form></article>`)}
    <form method="post" action="/account/keys" class="panel form"><h2>New key</h2>${field({ label: tr("What is it for?"), name: "name", attrs: 'required maxlength="60"' })}
      ${ticks(tr("It may"), "scope", Object.fromEntries(Object.entries(SCOPES).filter(([k]) => k !== "moderate" || c.access.moderatesAny)), ["read"])}
      ${select(tr("Valid for"), "days", [[30, plural(30, "day", "days")], [90, plural(90, "day", "days")], [365, tr("A year")], [0, tr("No end date")]], 90)}
      ${reauthFields(u, "key")}<button class="btn">Create key</button></form>
    <p class="hint">All keys are deleted when you change your password.</p>` });
};
get("/account/keys", (c) => c.html(keysPage(c)));
post("/account/keys", async (c) => {
  const u = c.needConfirmed(), f = await c.form(), name = f.str("name", 60);
  const error = !name ? "Say what the key is for." : keysOf(u.id).length >= MAX_KEYS ? "You have a lot of keys. Delete one first." : await reauth(u, f);
  if (error) return c.html(keysPage(c, error), 422);
  const token = createKey(u.id, name, f.all("scope"), Math.min(Math.max(0, f.int("days")), 3650));
  sendNewKey(u, name);
  return c.html(keysPage(c, "", token));
});
post("/account/keys/:id/delete", (c) => {
  if (!db.run("DELETE FROM api_keys WHERE id = ? AND user_id = ?", c.id, c.need().id).changes) throw notFound();
  return c.redirect("/account/keys", "Key deleted.");
});

/* ---------- Webhooks ---------- */

const hookForm = (w: Partial<Row>) => html`<form method="post" action="/admin/webhooks${w.id ? `/${w.id}` : ""}" class="panel form"><h2>${w.id ? tr("Change") : tr("New webhook")}</h2>
  ${field({ label: tr("Name"), name: "name", value: w.name, attrs: 'required maxlength="60"' })}${field({ label: tr("Address"), name: "url", type: "url", value: w.url, attrs: 'required maxlength="1000" placeholder="https://"' })}
  ${select(tr("Format"), "format", trPairs(Object.entries(FORMATS)), w.format ?? "json")}
  ${ticks(tr("Send when"), "event", EVENTS, String(w.events ?? "topic.created post.created").split(" "))}
  ${select(tr("From"), "reach", [["public", tr("Forums that guests can read")], ["all", tr("All forums, also those that aren't public")]], w.reach ?? "public")}
  ${w.id && html`<label class="check"><input type="checkbox" name="active"${!!w.active && raw(" checked")}> <span>Active</span></label>`}<button class="btn">Save</button></form>`;
const hooksPage = (c: Ctx, error = "", v: Partial<Row> = {}) => adminPage(c, tr("Webhooks"), html`<p>A webhook tells another server what happens here, for example a chat or a program of your own.</p>${problem(error)}
  ${db.all("SELECT w.*, (SELECT error FROM deliveries d WHERE d.webhook_id = w.id AND d.tries > 0 ORDER BY id DESC LIMIT 1) last FROM webhooks w ORDER BY name").map((w) => html`<article class="panel form"><h2><a href="/admin/webhooks/${w.id}">${w.name}</a> ${w.active ? w.last && html`<span class="tag bad">Failing</span>` : html`<span class="tag">Off</span>`}</h2>
    <p>${tr(FORMATS[w.format])}. ${w.events.split(" ").map((e: string) => tr(EVENTS[e])).join(", ")}.</p></article>`)}${hookForm(v)}`);
get("/admin/webhooks", (c) => { c.needAdmin(); return c.html(hooksPage(c)); });
const hook = (c: Ctx) => { c.needAdmin(); const w = db.get("SELECT * FROM webhooks WHERE id = ?", c.id); if (!w) throw notFound(); return w; };
get("/admin/webhooks/:id", (c) => {
  const w = hook(c), list = db.all("SELECT * FROM deliveries WHERE webhook_id = ? ORDER BY id DESC LIMIT 30", w.id);
  return c.html(adminPage(c, w.name, html`<p><a href="/admin/webhooks">All webhooks</a></p><h2>${w.name}</h2>
    ${w.format === "json" && html`<section class="panel form"><h3>Check the sender</h3><p>Every message has a header <code>Denofy-Signature: t=time,v1=signature</code>. The signature is the HMAC-SHA256 of time, a dot and the body, made with this secret:</p><pre>${w.secret}</pre></section>`}
    <section class="panel form"><h3>Latest messages</h3>${list.length ? html`<ul class="log">${list.map((d) => html`<li><b>${d.event}</b> ${when(d.created_at)}: ${!d.tries ? "waiting" : !d.error ? "arrived" : html`${d.error}${d.next_at ? html`, next try at ${new Date(d.next_at).toISOString().slice(11, 16)} UTC` : tr(", given up")}`}</li>`)}</ul>` : html`<p>None yet.</p>`}
      <div class="row"><form method="post" action="/admin/webhooks/${w.id}/test"><button class="btn quiet">Send a test</button></form><form method="post" action="/admin/webhooks/${w.id}/delete" data-confirm="Delete “${w.name}”?"><button class="btn danger">Delete</button></form></div></section>
    ${hookForm(w)}`));
});
async function saveHook(c: Ctx, w?: Row) {
  const u = c.needAdmin(), f = await c.form(), events = f.all("event").filter((e) => Object.hasOwn(EVENTS, e));
  const v = { name: f.str("name", 60), url: f.str("url", 1000), format: Object.hasOwn(FORMATS, f.str("format")) ? f.str("format") : "json", events: events.join(" "), reach: f.str("reach") === "all" ? "all" : "public" };
  const error = !v.name ? "Give it a name." : !URL.canParse(v.url) || !/^https?:$/.test(new URL(v.url).protocol) ? "Enter an address that starts with https:// or http://." : !events.length ? "Choose when to send something." : "";
  if (error) { if (w) throw new HttpError(422, error); return c.html(hooksPage(c, error, v), 422); }
  if (w) db.run("UPDATE webhooks SET name = ?, url = ?, format = ?, events = ?, reach = ?, active = ? WHERE id = ?", v.name, v.url, v.format, v.events, v.reach, f.has("active") ? 1 : 0, w.id);
  else w = { id: db.run("INSERT INTO webhooks (name, url, format, events, reach, secret, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", v.name, v.url, v.format, v.events, v.reach, newToken(), Date.now()).id };
  logAction(u.id, "Webhook saved", v.name, "/admin/webhooks");
  return c.redirect(`/admin/webhooks/${w!.id}`, "Saved.");
}
post("/admin/webhooks", (c) => saveHook(c));
post("/admin/webhooks/:id", (c) => saveHook(c, hook(c)));
post("/admin/webhooks/:id/test", (c) => { test(hook(c)); return c.redirect(`/admin/webhooks/${c.id}`, "The test is on its way. Reload this page in a few seconds."); });
post("/admin/webhooks/:id/delete", (c) => {
  const w = hook(c);
  db.run("DELETE FROM webhooks WHERE id = ?", w.id);
  logAction(c.user!.id, "Webhook deleted", w.name, "/admin/webhooks");
  return c.redirect("/admin/webhooks", "Webhook deleted.");
});
