/** Narrowing down the topics of a forum: when somebody last wrote, who started them, what is still open, and the order. All of it is in the address. */
import { tr } from "../i18n.ts";
import type { Ctx } from "../http.ts";
import { html, type Raw } from "../html.ts";
import { idList } from "../access.ts";
import { config } from "../config.ts";
import { db, type Row } from "../db.ts";
import { lookupUser, topicList } from "../forum.ts";
import { DAY } from "../util.ts";
import { field, select } from "../views/layout.ts";

const SINCE: [string, string][] = [["1", "In the last 24 hours"], ["7", "In the last week"], ["30", "In the last month"], ["90", "In the last 3 months"], ["365", "In the last year"]];
const STATE: [string, string, string][] = [["unanswered", "Without a reply", "t.reply_count = 0"], ["solved", "Solved", "t.solution_id IS NOT NULL"], ["unsolved", "Without a solution", "t.solution_id IS NULL"]];
const ORDER: [string, string, string][] = [["new", "Newest topic first", "t.id DESC"], ["replies", "Most replies first", "t.reply_count DESC, t.last_post_id DESC"], ["old", "Quiet for longest first", "t.last_post_id"]];
const KEYS = ["since", "author", "state", "order"] as const;

export interface TopicFilter { on: boolean; where: string; values: (string | number)[]; order: string; chosen: Partial<Record<(typeof KEYS)[number], string>>; problem: string }
export function topicFilter(c: Ctx): TopicFilter {
  const pick = <T extends readonly string[]>(list: T[], k: string) => list.find(([v]) => v === c.q(k));
  const since = pick(SINCE, "since"), state = pick(STATE, "state"), order = pick(ORDER, "order"), author = c.q("author").trim().replace(/^@/, "").slice(0, 40), by = author ? lookupUser(author) : undefined;
  return {
    where: `${since ? " AND t.last_post_at > ?" : ""}${author ? " AND t.user_id = ?" : ""}${state ? ` AND ${state[2]}` : ""}`,
    values: [...(since ? [Date.now() - Number(since[0]) * DAY] : []), ...(author ? [by?.id ?? 0] : [])],
    order: order?.[2] ?? "", on: !!(since || author || state || order), problem: author && !by ? tr`There is no member “${author}”.` : "",
    chosen: { ...(since && { since: since[0] }), ...(author && { author: by?.username ?? author }), ...(state && { state: state[0] }), ...(order && { order: order[0] }) },
  };
}
/**
 * One page of the list. Looks for the numbers first, with an index that has all it needs: that way even an order nobody
 * prepared for only takes a moment with hundreds of thousands of topics.
 */
export function filteredTopics(c: Ctx, where: string, values: (string | number)[], order: string): Row[] {
  const ids = db.all(`SELECT t.id FROM topics t INDEXED BY topics_facts WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`, ...values, config.topicsPerPage, (c.page - 1) * config.topicsPerPage).map((t) => t.id as number);
  const rows = new Map(ids.length ? topicList(c.access, `t.id IN ${idList(ids)}`, "t.id", ids.length).map((t) => [t.id, t]) : []);
  return ids.map((id) => rows.get(id)!);
}
/** The address of the same list with something added, changed or, with an empty text, taken away. Always starts on the first page. */
export function sameList(c: Ctx, f: TopicFilter, change: Record<string, string>): string {
  const all: Record<string, string> = { label: c.q("label"), sort: c.q("sort") === "votes" ? "votes" : "", ...f.chosen, ...change };
  const q = new URLSearchParams(Object.entries(all).filter(([, v]) => v));
  return `${c.path}${q.size ? `?${q}` : ""}`;
}
export function topicFilterForm(c: Ctx, n: Row, f: TopicFilter, label: number, votes: boolean): Raw {
  const v = f.chosen, any: [string, string] = ["", tr("Any")], text = (list: (readonly string[])[], k?: string) => tr(list.find(([x]) => x === k)?.[1] ?? "");
  const chips: [string, string][] = [...(v.since ? [["since", tr`Last post: ${text(SINCE, v.since)}`]] : []), ...(v.author ? [["author", tr`Started by: ${v.author}`]] : []), ...(v.state ? [["state", text(STATE, v.state)]] : []), ...(v.order ? [["order", text(ORDER, v.order)]] : [])] as [string, string][];
  return html`<details class="filters"><summary>Filter and order</summary><form class="panel form" action="${c.path}">${label > 0 && html`<input type="hidden" name="label" value="${label}">`}${votes && html`<input type="hidden" name="sort" value="votes">`}
      <div class="grid">${select(tr("Last post"), "since", [any, ...SINCE.map(([k, l]): [string, string] => [k, tr(l)])], v.since ?? "")}${field({ label: tr("Started by"), name: "author", value: v.author, attrs: 'maxlength="40" autocomplete="off" placeholder="@"' })}
      ${select(tr("State"), "state", [any, ...STATE.map(([k, l]): [string, string] => [k, tr(l)])], v.state ?? "")}${select(tr("Order"), "order", [["", votes ? tr("Most votes") : tr("Latest activity")], ...ORDER.map(([k, l]): [string, string] => [k, tr(l)])], v.order ?? "")}</div>
      <button class="btn">Show</button></form></details>
    ${f.on && html`<div class="chips" role="group" aria-label="${tr("Filters that are on")}">${chips.map(([k, l]) => html`<a href="${sameList(c, f, { [k]: "" })}"><span class="sr">${tr("Remove filter")}: </span>${l}<span aria-hidden="true">×</span></a>`)}${chips.length > 1 && html`<a class="all" href="${sameList(c, f, { since: "", author: "", state: "", order: "" })}">Remove all</a>`}</div>`}`;
}
