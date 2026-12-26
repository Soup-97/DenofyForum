/** Admin, Themes: choosing, trying out, sharing. */
import { logAction } from "../forum.ts";
import { html, raw, type Raw } from "../html.ts";
import { get, notFound, post, type Ctx } from "../http.ts";
import { tr } from "../i18n.ts";
import { ACCENTS, saveSettings, settings } from "../settings.ts";
import { dressed, lookAsTheme, weakSpots } from "../style.ts";
import { DEFAULT_THEME, hasTheme, reloadThemes, removeTheme, storeTheme, theme, themeErrors, themeFile, themes, type Theme } from "../themes.ts";
import { adminPage } from "./admin.ts";

/** A small picture of a page. All colours were checked when the theme was read. */
function sketch(t: Theme): Raw {
  const base = theme(DEFAULT_THEME), column = t.posts === "column";
  const half = (scheme: "light" | "dark", x: number) => {
    const c = { ...base[scheme], ...t[scheme] } as Record<string, string>, r = Math.min(6, t.corners / 3), side = t.layout === "side", left = side ? 34 : 10, wide = side ? 58 : 82;
    const row = (y: number) => `<path d="M${left} ${y}h${wide}" stroke="${c.line}"/><circle cx="${left + 9}" cy="${y + 7.5}" r="${column ? 4 : 3.5}" fill="${c.accent}"/><path d="M${left + 17} ${y + 5.5}h${wide - 44}" stroke="${c.ink}" stroke-width="2.5"/><path d="M${left + 17} ${y + 10.5}h${wide - 50}M${left + wide - 18} ${y + 7.5}h12" stroke="${c.soft}" stroke-width="1.5"/>`;
    const block = (y: number, rows: number) => `<rect x="${left}" y="${y}" width="${wide}" height="${8 + rows * 15}" rx="${r}" fill="${c.panel}" stroke="${c.line}"/><path d="M${left + 5} ${y + 4}h18" stroke="${c.accent}" stroke-width="2"/>${Array.from({ length: rows }, (_, i) => row(y + 8 + i * 15)).join("")}`;
    return `<g transform="translate(${x})"><rect width="100" height="100" fill="${c.bg}"/><rect width="100" height="14" fill="${t.header === "color" ? c.bar : c.panel}"/><path d="M8 7h18" stroke="${t.header === "color" ? "#ffffff" : c.ink}" stroke-width="3"/>${side ? [24, 34, 44, 54].map((y, i) => `<path d="M8 ${y}h${i ? 16 : 20}" stroke="${i ? c.soft : c.accent}" stroke-width="2.5"/>`).join("") : ""}<path d="M${left} 24h30" stroke="${c.ink}" stroke-width="3.5"/><rect x="${left + wide - 20}" y="20" width="20" height="8" rx="${r / 2}" fill="${c.btn}"/>${block(33, 2)}${block(75, 1)}</g>`;
  };
  const both = t.scheme === "both";
  return raw(`<svg class="sketch" viewBox="0 0 ${both ? 200 : 100} ${both ? 100 : 50}" aria-hidden="true">${both ? half("light", 0) + half("dark", 100) : half(t.scheme as "light" | "dark", 0)}</svg>`);
}

function page(c: Ctx): Raw {
  const s = settings(), inUse = hasTheme(s.theme) ? s.theme : DEFAULT_THEME;
  return adminPage(c, "Themes", html`<p>A theme sets the look of the whole forum. Under <a href="/admin/style">Style</a> you adjust its colours, fonts and logo.</p>
    ${[...themeErrors].map(([id, e]) => html`<p class="note bad"><b>${id}</b>: ${tr(e)}</p>`)}
    <h2 class="sr">Installed</h2><ul class="shelf">${themes().flatMap((x) => ["", ...Object.keys(x.theme.variants)].map((variant) => ({ ...x, variant }))).map(({ id, theme: t, source, variant }) => { const weak = source === "folder" || variant ? [] : weakSpots(t), now = id === inUse && variant === (Object.hasOwn(t.variants, s.accent) ? s.accent : ""), name = variant ? `${tr(t.name)}: ${tr(ACCENTS[variant])}` : tr(t.name); return html`<li class="panel">${sketch(dressed(t, variant))}<h3>${name}${now && html` <span class="tag good">In use</span>`}</h3><p>${tr(t.description)}</p>
      <p class="hint">${t.version && tr`Version ${t.version}`}${t.author && tr` by ${t.author}`}${t.scheme !== "both" && ` · ${t.scheme === "dark" ? tr("Always dark") : tr("Always light")}`}</p>
      ${weak.length > 0 && html`<details><summary>Hard to read in ${weak.length} places</summary><p class="hint">${weak.join(", ")}</p></details>`}
      <form method="post" action="/admin/themes/${id}" class="row">${variant && html`<input type="hidden" name="variant" value="${variant}">`}${!now && html`<button class="btn small" name="do" value="use">Use<span class="sr">: ${name}</span></button>`}${!now && !variant && id !== inUse && html`<button class="btn quiet small" name="do" value="try">Try out<span class="sr">: ${name}</span></button>`}${!variant && html`<a class="btn quiet small" href="/admin/themes/${id}/file" download>Download<span class="sr">: ${name}</span></a>`}${source === "upload" && id !== inUse && !variant && html`<button class="btn quiet small" name="do" value="delete" data-confirm="Delete the theme “${t.name}”?">Delete<span class="sr">: ${tr(t.name)}</span></button>`}</form></li>`; })}</ul>
    <form method="post" action="/admin/themes" class="panel form"><h2>Choice for members</h2><label class="check"><input type="checkbox" name="choice"${s.themeChoice === "1" && raw(" checked")}> Members can choose one of these themes in their settings</label><button class="btn">Save</button></form>
    <section class="panel form"><h2>Add a theme</h2><p>Themes are single files and contain no programs. One with the same name is replaced.</p><div data-asset="theme" data-to="/admin/themes/upload"><label class="btn quiet" for="a-theme">Choose file</label> <input class="sr" id="a-theme" type="file" accept=".json,application/json"><p class="hint" role="status">A theme file up to 200 kB</p></div></section>
    <section class="panel form"><h2>Share your style</h2><p>Your colours, fonts, corners and own CSS together with the theme in use, as one file for other forums. Logo and uploaded font are not included.</p><a class="btn quiet" href="/admin/style/file" download>Download my style as a theme</a></section>`);
}
get("/admin/themes", (c) => { c.needAdmin(); reloadThemes(); return c.html(page(c)); });
post("/admin/themes", async (c) => {
  c.needAdmin();
  saveSettings({ themeChoice: (await c.form()).has("choice") ? "1" : "0" });
  return c.redirect("/admin/themes", "Settings saved.");
});
post("/admin/themes/upload", async (c) => {
  const me = c.needAdmin(), text = (await c.raw(200_000)).toString("utf8");
  let id: string;
  try { id = storeTheme(JSON.parse(text)); } catch (e) { return c.json({ error: tr(e instanceof SyntaxError ? "This is not a theme." : (e as Error).message) }, 422); }
  logAction(me.id, "Theme added", theme(id).name, "/admin/themes");
  return c.json({ ok: true, id });
});
post("/admin/themes/:name", async (c) => {
  const me = c.needAdmin(), id = c.params.name, f = await c.form(), what = f.str("do"), variant = f.str("variant");
  if (what === "stop") { c.setCookie("try", "", 0); return c.redirect("/admin/themes"); }
  if (!hasTheme(id)) throw notFound();
  if (what === "try") { c.setCookie("try", id, 3600); return c.redirect("/"); }
  if (what === "delete") {
    if (id === settings().theme || !removeTheme(id)) throw notFound();
    logAction(me.id, "Theme deleted", id, "/admin/themes");
    return c.redirect("/admin/themes", "Theme deleted.");
  }
  if (what !== "use") throw notFound();
  const { variants } = theme(id), { accent } = settings();
  if (variant && !Object.hasOwn(variants, variant)) throw notFound();
  // Colours chosen under Style stay, except when they are one of the theme's variants and the theme itself was chosen
  saveSettings({ theme: id, accent: variant || (Object.hasOwn(variants, accent) ? "" : accent) }); c.setCookie("try", "", 0);
  logAction(me.id, "Theme changed", variant ? `${theme(id).name} (${variant})` : theme(id).name, "/admin/themes");
  return c.redirect("/admin/themes", "The forum has a new look.");
});
const file = (name: string, body: string) => ({ status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Content-Disposition": `attachment; filename="${name}.theme.json"` }, body });
get("/admin/themes/:name/file", (c) => { c.needAdmin(); if (!hasTheme(c.params.name)) throw notFound(); return file(c.params.name, themeFile(theme(c.params.name))); });
get("/admin/style/file", (c) => { c.needAdmin(); return file("my-style", themeFile(lookAsTheme())); });
