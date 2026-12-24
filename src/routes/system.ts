/** Health check for monitoring, and the "System" page for administrators. */
import { tr } from "../i18n.ts";
import { get, HttpError, post, type Ctx } from "../http.ts";
import { html } from "../html.ts";
import { config, mailEnabled, VERSION } from "../config.ts";
import { db } from "../db.ts";
import { backup } from "../backup.ts";
import { list } from "../backup-files.ts";
import { clearErrors, errors, logError } from "../errors.ts";
import { logAction } from "../forum.ts";
import { state } from "../guard.ts";
import { saveSettings, settings } from "../settings.ts";
import { DAY, plural } from "../util.ts";
import { when } from "../views/layout.ts";
import { adminPage } from "./admin.ts";
import { updatePanel } from "./updates.ts";

get("/health", (c) => {
  try { db.value("SELECT COUNT(*) FROM settings"); return c.json({ ok: true }); } catch { return c.json({ ok: false }, 503); }
});

const NOTE: Record<string, string> = { manual: "Made by hand", "before-restore": "Before restoring", "before-import": "Before an import" };
const size = (n: number) => n < 1e6 ? `${Math.ceil(n / 1e3)} kB` : `${(n / 1e6).toFixed(1)} MB`;

function problems(): string[] {
  const newest = list()[0]?.at ?? 0;
  return [
    !config.baseUrl && "BASE_URL is not set. Links in emails, feeds and for search engines point to localhost.",
    config.baseUrl && !config.baseUrl.startsWith("https:") && "BASE_URL doesn't start with https://. Passwords and cookies can be read on the way.",
    state.unknownProxy && "Requests come through a proxy, but TRUST_PROXY=1 is not set. All visitors look like the same one, so limits for guests are off and login limits hit everybody.",
    !mailEnabled && "Email is not set up. Members can't reset their password themselves.",
    !config.backupDir && "Automatic backups are turned off (BACKUP_DIR=off).",
    config.backupDir && Date.now() - newest > 2 * DAY && "There is no backup from the last two days.",
    !config.production && "NODE_ENV is not set to production.",
  ].filter((p) => typeof p === "string" && !!p) as string[];
}

const deno = (globalThis as { Deno?: { version: { deno: string } } }).Deno, runtime = deno ? `Deno ${deno.version.deno}` : `Node.js ${process.versions.node}`;
const page = (c: Ctx) => {
  const s = settings(), files = list(), log = errors(), open = problems();
  return adminPage(c, tr("System"), html`
    <section class="panel form"><h2>Checks</h2><p>Version ${VERSION} <code>${runtime}</code></p>${open.length ? html`<ul class="checks">${open.map((p) => html`<li>${tr(p)}</li>`)}</ul><p class="hint">All settings are explained in the README and in docs/INSTALL.md.</p>` : html`<p>Everything looks good.</p>`}</section>
    ${updatePanel(c)}
    <form method="post" action="/admin/system/maintenance" class="panel form"><h2>Maintenance mode</h2>
      <p>${s.maintenance === "1" ? html`<span class="tag bad">On</span> Only administrators can use the forum.` : tr("While it is on, only administrators can use the forum. Everyone else sees your message.")}</p>
      <div class="field"><label for="f-text">Message</label><textarea id="f-text" name="text" rows="2" maxlength="500" placeholder="We'll be back soon.">${"\n"}${s.maintenanceText}</textarea></div>
      <button class="btn${s.maintenance === "1" ? "" : " quiet"}" name="on" value="${s.maintenance === "1" ? 0 : 1}">${s.maintenance === "1" ? tr("Turn off") : tr("Turn on")}</button></form>
    <section class="panel form"><h2>Backups</h2>${config.backupDir ? html`<p>Made and checked once a day in <code>${config.backupDir}</code>. Copy them to another machine regularly: if the disk breaks, these are gone, too. How to restore one is in docs/BACKUPS.md.</p>
      ${files.length ? html`<div class="scroll"><table><thead><tr><th>Made</th><th>File</th><th>Size</th><th>Why</th></tr></thead><tbody>${files.slice(0, 20).map((f) => html`<tr><td>${when(f.at)}</td><td><code>${f.name}</code></td><td>${size(f.size)}</td><td>${f.note ? (NOTE[f.note] && tr(NOTE[f.note])) ?? tr("Before an update") : tr("Daily")}</td></tr>`)}</tbody></table></div>` : html`<p>None yet.</p>`}
      <form method="post" action="/admin/system/backup"><button class="btn quiet">Back up now</button></form>` : html`<p>Turned off by the server settings.</p>`}</section>
    <section class="panel form"><h2>Errors</h2>${log.length ? html`<p>Kept for 30 days. Equal errors are counted together.</p>${log.map((e) => html`<details><summary><b>${e.place}</b>: ${e.message} <span class="hint">${plural(e.count, "time", "times")}, last ${when(e.last_at)}</span></summary><pre>${e.stack || tr("No details")}</pre></details>`)}
      <form method="post" action="/admin/system/errors"><button class="btn quiet">Clear the list</button></form>` : html`<p>None. That's how it should be.</p>`}</section>`);
};
get("/admin/system", (c) => { c.needAdmin(); return c.html(page(c)); });
post("/admin/system/maintenance", async (c) => {
  const me = c.needAdmin();
  const f = await c.form();
  const on = f.str("on") === "1";
  saveSettings({ maintenance: on ? "1" : "0", maintenanceText: f.text("text").slice(0, 500) });
  logAction(me.id, `Maintenance mode turned ${on ? "on" : "off"}`, "System", "/admin/system");
  return c.redirect("/admin/system", on ? "Maintenance mode is on." : "Maintenance mode is off.");
});
post("/admin/system/backup", async (c) => {
  c.needAdmin();
  try { await backup("manual"); } catch (e) { logError("Backup", e); throw new HttpError(500, "The backup failed. The reason is in the error list."); }
  return c.redirect("/admin/system", "Backup made and checked.");
});
post("/admin/system/errors", (c) => { c.needAdmin(); clearErrors(); return c.redirect("/admin/system", "List cleared."); });
