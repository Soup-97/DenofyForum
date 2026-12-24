/** Questions for new topics: how members see them, and the page where administrators write them. */
import { tr, trPairs } from "../i18n.ts";
import { get, post, notFound, type Ctx } from "../http.ts";
import { html, raw, type Raw } from "../html.ts";
import { db, type Row } from "../db.ts";
import { logAction } from "../forum.ts";
import * as Q from "../questions.ts";
import { url } from "../util.ts";
import { field, problem } from "../views/layout.ts";
import { adminPage } from "./admin.ts";

export function questionFields(questions: Q.Question[], answers: string[] = []): Raw {
  return html`${questions.map((q, i) => {
    const id = `f-a${i}`, name = `a${i}`, value = answers[i] ?? "", chosen = value.split("\n"), optional = !q.must && html` <small class="opt">(optional)</small>`;
    if (q.type === "check") return html`<label class="check"><input type="checkbox" name="${name}" value="1"${Q.ticked(value) && raw(" checked")}${q.must && raw(" required")}> <span>${q.text}${optional}</span></label>`;
    if (q.type === "several" || (q.type === "choice" && q.options.length < 7)) return html`<fieldset class="ask"><legend>${q.text}${optional}</legend>${q.options.map((o) =>
      html`<label class="check"><input type="${q.type === "choice" ? "radio" : "checkbox"}" name="${name}" value="${o}"${chosen.includes(o) && raw(" checked")}${q.must && q.type === "choice" && raw(" required")}> ${o}</label>`)}</fieldset>`;
    const label = html`<label for="${id}">${q.text}${optional}</label>`, must = q.must && raw(" required");
    if (q.type === "choice") return html`<div class="field">${label}<select id="${id}" name="${name}"${must}><option value="">${tr("Please choose")}</option>${q.options.map((o) => html`<option${o === value && raw(" selected")}>${o}</option>`)}</select></div>`;
    if (q.type === "number") return html`<div class="field">${label}<input id="${id}" name="${name}" type="number" step="any" value="${value}"${q.min !== null && html` min="${q.min}"`}${q.max !== null && html` max="${q.max}"`}${must}></div>`;
    return html`<div class="field">${label}<textarea id="${id}" name="${name}" rows="${q.type === "long" ? 6 : 2}" maxlength="${Q.MAX_ANSWER(q)}"${must}>${"\n"}${value}</textarea></div>`;
  })}`;
}

const forumOr404 = (c: Ctx): Row => { c.needAdmin(); const n = c.access.nodes.get(c.id); if (!n || n.type !== "forum" || n.kind) throw notFound(); return n; };
interface Input { nr: number; text: string; type: string; options: string; min: string; max: string; must: boolean; position: number }
const inputOf = (q: Q.Question, nr: number): Input => ({ nr, text: q.text, type: q.type, options: q.options.join("\n"), min: String(q.min ?? ""), max: String(q.max ?? ""), must: q.must, position: nr });
function page(c: Ctx, n: Row, error = "", v?: Input): Raw {
  const list = Q.questionsOf(n), here = `/admin/forums/${n.id}/questions`;
  const form = (x: Partial<Input>) => { const nr = x.nr ?? 0, at = (k: string) => `${k}-${nr}`; return html`<form method="post" action="${here}" class="panel form"><input type="hidden" name="nr" value="${nr}">${nr > 0 && html`<input type="hidden" name="was" value="${list[nr - 1]?.text}">`}
    <h2>${nr ? list[nr - 1]?.text : tr("New question")}</h2>${field({ label: tr("Question"), name: "text", id: at("t"), value: x.text, attrs: 'required maxlength="150"' })}
    <div class="field"><label for="${at("k")}">How it is answered</label><select id="${at("k")}" name="type">${trPairs(Q.TYPES).map(([k, l]) => html`<option value="${k}"${k === x.type && raw(" selected")}>${l}</option>`)}</select></div>
    <div class="field"><label for="${at("o")}">Answers to choose from, one per line</label><textarea id="${at("o")}" name="options" rows="3" maxlength="3000" aria-describedby="${at("ho")}">${"\n"}${x.options ?? ""}</textarea><small id="${at("ho")}">Only for “One of several answers” and “Several answers”.</small></div>
    <div class="inline two">${field({ label: tr("Smallest number"), name: "min", id: at("a"), value: x.min, attrs: 'inputmode="decimal" maxlength="16"' })}${field({ label: tr("Largest number"), name: "max", id: at("b"), value: x.max, attrs: 'inputmode="decimal" maxlength="16"' })}</div>
    <label class="check"><input type="checkbox" name="must"${x.must && raw(" checked")}> Must be answered</label>
    ${field({ label: tr("Order"), name: "position", id: at("p"), type: "number", value: x.position ?? list.length + 1, attrs: 'min="1"' })}
    <div class="row"><button class="btn">Save question</button>${nr > 0 && html`<button class="btn danger" formaction="${here}/${nr}/delete" formnovalidate data-confirm="Delete “${list[nr - 1]?.text}”?">Delete</button>`}</div></form>`; };
  return adminPage(c, n.title, html`<h2>${tr`Questions in ${n.title}`}</h2><p><a href="/admin/forums/${n.id}">Settings of this forum</a> · <a href="/new-topic?forum=${n.id}">Look at the form</a> · <a href="${url("forum", n.id, n.title)}">Open the forum</a></p>${problem(error)}
    <p>Whoever starts a topic here answers these questions first. The answers are shown at the beginning of the topic.</p>
    ${list.map((q, i) => html`<details class="panel fold"${v?.nr === i + 1 && raw(" open")}><summary><b>${q.text}</b> <span class="hint">${tr(Q.TYPES.find(([k]) => k === q.type)![1])}${q.must && `, ${tr("required")}`}</span></summary>${form(v?.nr === i + 1 ? v : inputOf(q, i + 1))}</details>`)}
    ${list.length < Q.MAX_QUESTIONS && form(v && !v.nr ? v : {})}`);
}
const save = (c: Ctx, n: Row, list: Q.Question[], what: string) => {
  db.run("UPDATE nodes SET questions = ? WHERE id = ?", Q.storeQuestions(list), n.id);
  logAction(c.user!.id, "Forum changed", `${n.title}: ${what}`, `/admin/forums/${n.id}/questions`);
};
get("/admin/forums/:id/questions", (c) => c.html(page(c, forumOr404(c))));
post("/admin/forums/:id/questions", async (c) => {
  const n = forumOr404(c), f = await c.form(), list = Q.questionsOf(n), nr = f.int("nr"), old = nr ? list[nr - 1] : undefined;
  const v: Input = { nr, text: f.str("text", 150), type: f.str("type"), options: [...new Set(f.text("options").split("\n").map((o) => o.trim().slice(0, 100)).filter(Boolean))].slice(0, 50).join("\n"), min: f.str("min", 16), max: f.str("max", 16), must: f.has("must"), position: f.int("position") };
  const type = Q.TYPES.find(([k]) => k === v.type)?.[0], number = (s: string) => s && type === "number" ? Number(s.replace(",", ".")) : null, min = number(v.min), max = number(v.max), choose = type === "choice" || type === "several";
  const error = nr && (!old || old.text !== f.str("was", 150)) ? "Somebody else changed the questions in the meantime. Look at them again." : !v.text ? "Enter a question." : !type ? "Choose a kind." : choose && !v.options.includes("\n") ? "Enter at least two answers to choose from."
    : Number.isNaN(min) || Number.isNaN(max) || (min !== null && max !== null && min > max) ? "Check the smallest and the largest number." : !nr && list.length >= Q.MAX_QUESTIONS ? "There are enough questions." : list.some((q) => q !== old && q.text === v.text) ? "This question already exists." : "";
  if (error) return c.html(page(c, n, error, v), 422);
  const rest = list.filter((q) => q !== old);
  rest.splice(Math.max(0, (v.position || rest.length + 1) - 1), 0, { text: v.text, must: v.must, type: type!, options: choose ? v.options.split("\n") : [], min, max });
  save(c, n, rest, v.text);
  return c.redirect(`/admin/forums/${n.id}/questions`, tr`“${v.text}” saved.`);
});
post("/admin/forums/:id/questions/:nr/delete", async (c) => {
  const n = forumOr404(c), list = Q.questionsOf(n), q = list[Number(c.params.nr) - 1];
  if (!q || q.text !== (await c.form()).str("was", 150)) throw notFound();
  save(c, n, list.filter((x) => x !== q), q.text);
  return c.redirect(`/admin/forums/${n.id}/questions`, tr`“${q.text}” deleted.`);
});
