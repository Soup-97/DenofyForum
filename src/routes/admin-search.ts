/** Finds settings and pages of the administration by asking the pages themselves, so nothing can be forgotten or out of date. */
import { areasFor, menu } from "../admin-menu.ts";
import { listExtensions } from "../extension.ts";
import { get, inside, type Ctx } from "../http.ts";
import { html } from "../html.ts";
import { tr } from "../i18n.ts";
import { plural } from "../util.ts";
import { adminPage } from "../views/admin.ts";

interface Hit { href: string; label: string; hint: string; where: string; score: number }
const plain = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const text = (s: string) => s.replace(/<(select|textarea|svg|button)\b[\s\S]*?<\/\1>/g, " ").replace(/<[^>]+>/g, " ").replace(/&(amp|lt|gt|quot|#39);/g, (_, e) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[e as string]!).replace(/\s+/g, " ").trim();

/** Fields and headings of one page, in the language of the visitor. */
function* parts(page: string): Generator<{ id: string; label: string; hint: string; more: string }> {
  const hints = new Map([...page.matchAll(/<small id="([^"]+)"[^>]*>([\s\S]*?)<\/small>/g)].map((m) => [m[1], text(m[2])]));
  for (const m of page.matchAll(/<h([23])\b[^>]*\sid="([^"]+)"[^>]*>([\s\S]*?)<\/h\1>|<label for="([^"]+)"[^>]*>([\s\S]*?)<\/label>|<label class="check">\s*<input\b[^>]*\sid="([^"]+)"[^>]*>([\s\S]*?)<\/label>|<label>([^<]+)<\w+ id="([^"]+)"/g)) {
    const id = m[2] ?? m[4] ?? m[6] ?? m[9], label = text(m[3] ?? m[5] ?? m[7] ?? m[8]);
    if (!label || !id) continue;
    const start = m[4] ? page.indexOf(` id="${id}"`, m.index) : -1, tag = start < 0 ? "" : page.slice(start, page.indexOf(">", start));
    const options = start > 0 && page.slice(0, start).endsWith("<select") ? page.slice(start, page.indexOf("</select>", start)).replace(/^[^>]*>/, "").replace(/<\/option>\s*(?=<option)/g, " · ") : "";
    yield { id, label, hint: hints.get(/aria-describedby="([^"]+)"/.exec(tag)?.[1] ?? "") ?? "", more: text(options) };
  }
}

async function search(c: Ctx, q: string): Promise<Hit[]> {
  const words = plain(q).split(/\s+/).filter(Boolean), hits: Hit[] = [], seen = new Set<string>();
  const add = (href: string, label: string, hint: string, where: string, more = "", bonus = 0) => {
    if (!label) return;
    const name = plain(label), all = `${name} ${plain(hint)} ${plain(more)} ${plain(where)}`;
    if (!words.every((w) => all.includes(w)) || seen.has(`${where}|${label}`)) return;
    // Found only in the name of the page: the page itself is enough.
    if (!bonus && !words.some((w) => `${name} ${plain(hint)} ${plain(more)}`.includes(w))) return;
    seen.add(`${where}|${label}`);
    const inHint = more && !words.every((w) => `${name} ${plain(hint)}`.includes(w)) ? more : hint;
    hits.push({ href, label, hint: inHint.length > 160 ? `${inHint.slice(0, 160)}…` : inHint, where, score: bonus + (words.every((w) => name.includes(w)) ? 4 : words.some((w) => name.includes(w)) ? 2 : 0) + (name.startsWith(words[0]) ? 1 : 0) });
  };
  for (const g of menu()) for (const p of g.pages) {
    if (!c.access.mayAdmin(areasFor(g, p))) continue;
    const where = `${tr(g.label)} › ${tr(p.label)}`;
    if (p.silent) { add(p.href, tr(p.label), "", tr(g.label), "", 3); continue; }
    for (const at of [p.href, ...p.find ?? [], ...(p.href === "/admin/extensions" ? listExtensions().filter((x) => x.settings).map((x) => `/admin/extensions/${x.id}`) : [])]) {
      // A page that can't be shown right now must not take the search down with it.
      const page = await inside(c, at).catch(() => "");
      // Pages without an entry of their own in the menu
      if (at === p.href) add(at, tr(p.label), "", tr(g.label), [...page.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)].map((m) => text(m[1])).filter(Boolean).join(" · "), 3);
      else add(at, text(/<h1>([\s\S]*?)<\/h1>/.exec(page)?.[1] ?? ""), "", where);
      for (const x of parts(page)) add(`${at}#${x.id}`, x.label, x.hint, where, x.more);
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, 60);
}

get("/admin/search", async (c) => {
  c.needAdmin();
  const q = c.q("q").slice(0, 80), hits = q.length > 1 ? await search(c, q) : [];
  return c.html(adminPage(c, tr("Find a setting"), q.length < 2 ? html`<p class="empty panel">Enter a word, for example “email” or “colour”.</p>` : hits.length ? html`<p class="hint">${plural(hits.length, "result", "results")} for “${q}”</p>
    <ul class="hits panel found">${hits.map((h) => html`<li><h2 class="h3"><a href="${h.href}">${h.label}</a></h2>${h.hint && html`<p>${h.hint}</p>`}<p class="hint">${h.where}</p></li>`)}</ul>`
    : html`<p class="empty panel">Nothing found for “${q}”. Try another word, or only part of it.</p>`));
});
