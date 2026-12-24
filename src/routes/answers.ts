/** Questions and answers: members vote for good answers, the best ones come first. */
import { counted, tr } from "../i18n.ts";
import { post, forbidden, type Ctx } from "../http.ts";
import { html, raw, type Raw } from "../html.ts";
import type { Row } from "../db.ts";
import * as F from "../forum.ts";
import * as P from "../posting.ts";
import { fmt } from "../util.ts";
import { icon } from "../views/layout.ts";
import { postOr404, postUrl } from "./forums.ts";

/** Whoever chose the order by date keeps it: in the address, and after sending a form on such a page. */
export const byDate = (c: Ctx): boolean => c.req.method === "GET" ? c.q("order") === "date" : /[?&]order=date\b/.test(c.req.headers.referer ?? "");
/** Whether the best answers come first on this page. */
export const bestFirst = (c: Ctx, t: Row): boolean => P.hasAnswers(c.access, t) && !byDate(c);

export function voteButton(c: Ctx, p: Row, t: Row, mine: boolean): Raw | false {
  if (!P.hasAnswers(c.access, t) || p.id === t.first_post_id || p.deleted_at) return false;
  const label = html`${icon("votes")}<b>${fmt(p.vote_count)}</b> ${counted(p.vote_count, "vote", "votes")}`;
  if (!P.mayVoteFor(c.access, p, t)) return html`<span class="pill up">${label}</span>`;
  return html`<form method="post" action="/post/${p.id}/vote"><button class="pill up${mine ? " mine" : ""}" name="on" value="${mine ? 0 : 1}" aria-pressed="${String(mine)}" title="${mine ? tr("Take back your vote") : tr("Vote for this answer")}">${label}</button></form>`;
}
export const orderTabs = (t: Row, here: string, best: boolean): Raw => html`<div class="answers"><h2>${fmt(t.reply_count)} ${counted(t.reply_count, "answer", "answers")}</h2>${t.reply_count > 1 && html`<nav class="tabs" aria-label="Order of the answers"><a href="${here}"${best && raw(' aria-current="page"')}>Best first</a><a href="${here}?order=date"${!best && raw(' aria-current="page"')}>By date</a></nav>`}</div>`;

post("/post/:id/vote", async (c) => {
  const u = c.needConfirmed(), { p, t } = postOr404(c);
  if (!P.mayVoteFor(c.access, p, t)) throw forbidden("You can't vote for this post.");
  const on = (await c.form()).str("on") === "1";
  F.votePost(u.id, p.id, on);
  return c.redirect(postUrl(c, p, t), on ? "Your vote counts." : "Your vote was taken back.");
});
