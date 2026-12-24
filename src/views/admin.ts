/** The frame of the administration: the menu at the side, folded on small screens, and the search for settings. */
import { areasFor, menu, pageAt } from "../admin-menu.ts";
import { esc, html, raw, Raw } from "../html.ts";
import type { Ctx } from "../http.ts";
import { tr } from "../i18n.ts";
import { layoutOf } from "../style.ts";
import { theme } from "../themes.ts";
import { icon, layout, themeOf } from "./layout.ts";
import { isSymbol, symbol } from "../icons.ts";

const find = (c: Ctx, id: string) => html`<form action="/admin/search" role="search" class="find-in"><label class="sr" for="${id}">Find a setting</label>${icon("search")}<input id="${id}" name="q" type="search" placeholder="Find a setting" maxlength="80" value="${c.path === "/admin/search" ? c.q("q") : ""}"></form>`;
const sections = (c: Ctx) => {
  const now = pageAt(c.path)?.page;
  return html`${menu().map((g) => { const pages = g.pages.filter((p) => c.access.mayAdmin(areasFor(g, p))); return pages.length > 0 && html`<section><h2>${(isSymbol(g.icon) ? symbol(g.icon) : icon(g.icon))}${tr(g.label)}</h2><ul>${pages.map((p) =>
    html`<li><a href="${p.href}"${p === now && raw(' aria-current="page"')}>${tr(p.label)}</a></li>`)}</ul></section>`; })}`;
};

/** Things the search can lead to need an address of their own. */
function anchored(body: Raw): Raw {
  let n = 0;
  return raw(body.s.replace(/(<label class="check">\s*<input type="checkbox")((?![^>]*\sid=)[^>]*\sname="([\w-]+)")|<(h[23])>|(<label>[^<]+<(?:select|input))(?![^>]*\sid=)/g, (_, box, rest, name, h, inner) => box ? `${box} id="c${++n}-${name}"${rest}` : inner ? `${inner} id="in${++n}"` : `<${h} id="part${++n}">`));
}

/** `heading` is off for pages of extensions, which bring their own. */
export function adminPage(c: Ctx, title: string, body: Raw, heading = true): Raw {
  // Some pages repeat their title, which now stands above everything.
  const twice = `<h2>${esc(tr(title))}</h2>`, content = anchored(body.s.startsWith(twice) ? raw(body.s.slice(twice.length)) : body);
  if (c.bare) return html`<h1>${tr(title)}</h1>${content}`;
  const side = layoutOf(theme(themeOf(c))) === "side", now = pageAt(c.path)?.page;
  const back = html`<a class="back" href="/">Back to the forum</a>`, nav = (cls: string, id: string) => html`<nav class="${cls}" aria-label="Administration">${back}${find(c, id)}${sections(c)}</nav>`;
  return layout(c, { title: tr`Admin: ${tr(title)}`, side: side ? nav("side admin-nav", "find-side") : undefined, body: html`<div class="admin${side ? " beside" : ""}">
    <details class="admin-menu"><summary>${icon("menu")}<span>Administration${now && html`<b>${tr(now.label)}</b>`}</span></summary>${nav("admin-nav panel", "find-top")}</details>
    ${!side && nav("admin-nav column", "find-side")}
    <div class="admin-body">${heading && html`<h1>${tr(title)}</h1>`}${content}</div></div>` });
}
