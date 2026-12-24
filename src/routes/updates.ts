/** The part “Updates” of the System page. */
import { tr } from "../i18n.ts";
import { get, HttpError, post, type Ctx } from "../http.ts";
import { html, raw, type Raw } from "../html.ts";
import { config, VERSION } from "../config.ts";
import { logAction } from "../forum.ts";
import { saveSettings, settings } from "../settings.ts";
import { REASONS, STEPS } from "../update-texts.ts";
import { commands, way } from "../update-ways.ts";
import { askForUpdate, available, busy, look, progress, requestedAt, signed, updateLog } from "../updates.ts";
import { Limiter, MIN } from "../util.ts";
import { when } from "../views/layout.ts";
import { reauth, reauthFields } from "./reauth.ts";

const PLACE = "/admin/system#update";
/** The headings of CHANGELOG.md. What is below them stays English. */
const TITLES = ["New", "Please check", "Security", "Promises"];
const release = (v: string) => `${config.releasesUrl}/tag/v${v}`;

/** Where the updater is. public/app.js renews this part again and again, without JavaScript the page reloads. */
function now(): Raw {
  const p = progress(), waiting = requestedAt();
  const steps = Object.entries(STEPS).filter(([k]) => k !== "undoing" || p?.step === k), at = steps.findIndex(([k]) => k === p?.step);
  return html`<div class="note" role="status" data-updating><p><b>${p?.state === "running" && !waiting ? html`An update is running` : html`The update starts in a moment`}</b></p>
    ${p?.state === "running" && !waiting && html`<ol class="stages">${steps.map(([k, t], i) => html`<li${k === p.step ? raw(' aria-current="step"') : i < at && raw(' class="done"')}>${tr(t)}</li>`)}</ol>`}
    <p>The forum will be gone for about a minute. This page loads again by itself. If it doesn't, open it again.</p><noscript><meta http-equiv="refresh" content="5"></noscript></div>`;
}
function result(): Raw | undefined {
  const p = progress(), waiting = requestedAt(), log = updateLog();
  const text = waiting ? html`<p class="note bad">An update was asked for ${when(waiting)}, but the updater hasn't started. On the server, look at <code>systemctl status denofy-update.path</code>.</p>`
    : p?.state === "running" ? html`<p class="note bad">The update from ${when(p.at)} never finished. On the server, <code>sudo denofy update</code> cleans up.</p>`
    : p?.state === "failed" ? html`<p class="note bad"><b>${p.to ? tr`The update to ${p.to} didn't work.` : tr("The update didn't work.")}</b> ${tr(REASONS[p.reason ?? "other"])} <span class="hint">${when(p.ended ?? p.at)}</span></p>`
    : p?.state === "done" && p.to === VERSION ? html`<p class="note">Updated from ${p.from} to ${p.to}, ${when(p.ended ?? p.at)}.${p.backup && html` The database from before is in <code>${p.backup}</code>.`}</p>` : undefined;
  return text && html`${text}${!!log && html`<details><summary>Log of the update</summary><pre>${log}</pre></details>`}`;
}
const typed = (list: string[]) => html`<pre>${list.join("\n")}</pre>`;

export function updatePanel(c: Ctx): Raw {
  const s = settings(), m = available(), w = way(), at = Number(s.updateAt);
  const head = (body: Raw) => html`<section class="panel form" id="update"><h2>Updates</h2>${body}</section>`;
  if (w === "button" && busy()) return head(now());
  const byHand = w !== "button" && html`<p>${w === "docker" ? html`This forum runs in a container and can't replace itself. On the server, in the folder with <code>compose.yaml</code>:` : html`This forum can't replace itself, because it wasn't set up with <code>install.sh</code>. On the server, in the folder of the forum:`}</p>${typed(commands[w])}`;
  if (!signed()) return head(html`${result()}<p class="note">${tr(REASONS.unsigned)}</p>${byHand || html`<p>Until then, get the new source code on the server and run its installer. It makes a backup first and keeps your settings and data:</p>${typed(["git clone https://github.com/Soup-97/DenofyForum", "sudo sh DenofyForum/install.sh"])}`}<p class="hint">What has changed is in CHANGELOG.md, and everything about updates in docs/BACKUPS.md.</p>`);
  return head(html`${result()}
    ${m ? html`<p class="note${m.security ? " bad" : ""}"><b>Denofy ${m.version} is available.</b> ${m.security ? tr("It closes security holes, so install it soon.") : ""}</p>
        <details${m.security && raw(" open")}><summary>What is new</summary>${m.notes.map((n) => html`${n.title && html`<h3>${TITLES.includes(n.title) ? tr(n.title) : n.title}</h3>`}<ul class="checks" lang="en">${n.items.map((x) => html`<li>${x}</li>`)}</ul>`)}<p><a href="${release(m.version)}" rel="noreferrer">All about this version</a></p></details>
        ${byHand || html`<form method="post" action="/admin/system/update"><p>The forum makes a backup and is gone for about a minute. If the new version doesn't start, the old one comes back by itself.</p>${reauthFields(c.user!, "update")}<button class="btn">Install version ${m.version}</button></form>`}`
      : s.updateError ? "" : at ? html`<p>Version ${VERSION} is the newest.</p>` : html`<p>You have version ${VERSION}. Nobody has looked for a newer one yet.</p>`}
    ${s.updateError in REASONS && html`<p class="note bad">Looking for a new version didn't work: ${tr(REASONS[s.updateError as keyof typeof REASONS])}</p>`}
    <form method="post" action="/admin/system/update/look" class="row gap"><button class="btn quiet">Look for a new version now</button>${!!at && html`<span class="hint">Last looked ${when(at)}</span>`}</form>
    <form method="post" action="/admin/system/update/daily" class="gap">${s.updateCheck ? html`<div class="row"><span>${s.updateCheck === "1" ? html`The forum looks once a day and tells the administrators about new versions.` : html`The forum doesn't look by itself.`}</span> <button class="btn quiet" name="daily" value="${s.updateCheck === "1" ? 0 : 1}">${s.updateCheck === "1" ? tr("Stop that") : tr("Look once a day")}</button></div>`
      : html`<p><b>Should the forum look for new versions once a day?</b> It then asks ${new URL(config.releasesUrl).hostname}, which sees the address of this server and that it runs Denofy, but nothing about the forum or its members. Until you decide, nothing is asked.</p><div class="row"><button class="btn quiet" name="daily" value="1">Yes, once a day</button> <button class="btn quiet" name="daily" value="0">No</button></div>`}</form>`);
}

const often = new Limiter(10, 10 * MIN);
post("/admin/system/update/look", async (c) => {
  const me = c.needAdmin();
  if (!signed()) throw new HttpError(422, REASONS.unsigned);
  if (often.blocked(String(me.id))) throw new HttpError(429, "Too many attempts. Wait a few minutes.");
  often.hit(String(me.id));
  await look();
  return c.redirect(PLACE);
});
post("/admin/system/update/daily", async (c) => {
  const me = c.needAdmin(), on = (await c.form()).str("daily") === "1";
  saveSettings({ updateCheck: on ? "1" : "0" });
  logAction(me.id, on ? "Daily look for new versions turned on" : "Daily look for new versions turned off", "System", "/admin/system");
  return c.redirect(PLACE, "Saved.");
});
post("/admin/system/update", async (c) => {
  const me = c.needAdmin(), f = await c.form(), m = available();
  if (way() !== "button") throw new HttpError(422, "This forum can't update itself. The page System says what to do on the server.");
  if (!signed()) throw new HttpError(422, REASONS.unsigned);
  if (!m) throw new HttpError(422, "There is no newer version.");
  const wrong = await reauth(me, f);
  if (wrong) throw new HttpError(403, wrong);
  if (busy()) throw new HttpError(409, "An update is running already.");
  askForUpdate();
  logAction(me.id, "Update started", `${VERSION} → ${m.version}`, "/admin/system");
  return c.redirect(PLACE);
});
