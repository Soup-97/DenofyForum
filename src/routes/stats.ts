import { get, type Ctx } from "../http.ts";
import { html, raw, type Raw } from "../html.ts";
import { tr } from "../i18n.ts";
import { DAY, HOUR, MIN, fmt, plural, shortDate, url } from "../util.ts";
import { adminPage } from "./admin.ts";
import * as S from "../stats.ts";

const cache = new Map<string, { at: number; stats: S.Stats }>();
const stats = (range: string): S.Stats => {
  let hit = cache.get(range);
  // Counting takes a moment in very large forums
  if (!hit || Date.now() - hit.at > (hit.stats.posts.reduce((a, b) => a + b, 0) > 20_000 ? 10 * MIN : 0)) cache.set(range, hit = { at: Date.now(), stats: S.read(range) });
  return hit.stats;
};
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
const percent = (part: number, all: number) => all ? `${Math.round(part / all * 100)} %` : "–";
const long = (ms: number | null) => ms === null ? "–" : ms < HOUR ? plural(Math.max(1, Math.round(ms / MIN)), "minute", "minutes") : ms < 2 * DAY ? plural(Math.round(ms / HOUR), "hour", "hours") : plural(Math.round(ms / DAY), "day", "days");

const span = (e: number[], i: number) => e[i + 1] - e[i] < 2 * DAY ? shortDate(e[i]) : `${shortDate(e[i])} – ${shortDate(new Date(e[i + 1]).setHours(-12))}`;
/** One row of bars. The numbers are in the table below, too. */
function bars(title: string, e: number[], list: number[], head: string, note = ""): Raw {
  const max = Math.max(1, ...list), n = list.length;
  return html`<figure class="panel chart" data-chart><figcaption><h3>${title}</h3><p><b>${head}</b> <span data-readout>${note}</span></p></figcaption>
    <svg viewBox="0 0 ${n * 10} 100" preserveAspectRatio="none" aria-hidden="true">${list.map((v, i) => { const h = v ? Math.max(2, v / max * 100) : 0; return html`<g data-tip="${span(e, i)}: ${fmt(v)}"><rect class="hit" x="${i * 10}" y="0" width="10" height="100"/><rect x="${i * 10 + 1}" y="${(100 - h).toFixed(1)}" width="8" height="${h.toFixed(1)}"/></g>`; })}</svg>
    <p class="axis" aria-hidden="true"><span>${shortDate(e[0])}</span><span>${tr`Highest: ${fmt(max)}`}</span><span>${tr("today")}</span></p></figure>`;
}
const change = (now: number, before: number): string => !before ? "" : now === before ? tr("as many as before") : now > before ? tr`${Math.round((now - before) / before * 100)} % more than before` : tr`${Math.round((before - now) / before * 100)} % fewer than before`;

get("/admin/stats", (c: Ctx) => {
  c.needAdmin();
  const ranges = [["30", tr("30 days")], ["90", tr("13 weeks")], ["365", tr("12 months")]];
  const range = ranges.some(([k]) => k === c.q("range")) ? c.q("range") : "30", s = stats(range), e = s.edges;
  const columns: [string, number[]][] = [[tr("Posts"), s.posts], [tr("Topics"), s.topics], [tr("Reactions"), s.reactions], [tr("New members"), s.members], [tr("Active members per day"), s.active], [tr("Pages for members"), s.views], [tr("Pages for guests"), s.guestViews]];
  const measured = s.since ? tr`counted since ${shortDate(new Date(`${s.since}T12:00`).getTime())}` : tr("counted from now on"), days = s.active.filter(Boolean);
  return c.html(adminPage(c, "Statistics", html`<nav class="tabs" aria-label="Period">${ranges.map(([k, l]) => html`<a href="?range=${k}"${k === range && raw(' aria-current="page"')}>${l}</a>`)}</nav>
    <h2>Does the community help each other?</h2>
    <dl class="figures">${([[tr("Topics with a reply within a day"), percent(s.answered, s.asked), tr`${fmt(s.answered)} of ${fmt(s.asked)}`], [tr("Usual wait for the first reply"), long(s.wait), tr("half of them are faster")],
      [tr("New members who wrote something"), percent(s.wrote, s.joined), tr`${fmt(s.wrote)} of ${fmt(s.joined)}`], [tr("New members who came back after a week"), percent(s.stayed, s.week), tr`${fmt(s.stayed)} of ${fmt(s.week)}`]] as [string, string, string][])
      .map(([l, v, more]) => html`<div class="panel"><dt>${l}</dt><dd>${v}</dd><dd class="hint">${more}</dd></div>`)}</dl>
    <h2>Activity</h2>
    <div class="charts">${bars(tr("Posts"), e, s.posts, fmt(sum(s.posts)), change(sum(s.posts), s.before.posts))}${bars(tr("Topics"), e, s.topics, fmt(sum(s.topics)), change(sum(s.topics), s.before.topics))}
      ${bars(tr("New members"), e, s.members, fmt(sum(s.members)), change(sum(s.members), s.before.members))}${bars(tr("Active members per day"), e, s.active, fmt(days.length ? Math.round(sum(days) / days.length) : 0), measured)}
      ${bars(tr("Pages for members"), e, s.views, fmt(sum(s.views)), measured)}${bars(tr("Pages for guests"), e, s.guestViews, fmt(sum(s.guestViews)), measured)}</div>
    <details class="numbers"><summary>All numbers as a table</summary><div class="panel scroll"><table><thead><tr><th>Period</th>${columns.map(([l]) => html`<th>${l}</th>`)}</tr></thead><tbody>${e.slice(1).map((_, i) => html`<tr><td>${span(e, i)}</td>${columns.map(([, v]) => html`<td>${fmt(v[i])}</td>`)}</tr>`)}</tbody></table></div></details>
    ${s.forums.length > 0 && html`<h2>Forums</h2><div class="panel scroll"><table><thead><tr><th>Forum</th><th>New topics</th><th>New posts</th></tr></thead><tbody>${s.forums.map((f) => html`<tr><td><a href="${url("forum", f.id, f.title)}">${f.title}</a></td><td>${fmt(f.topics)}</td><td>${fmt(f.posts)}</td></tr>`)}</tbody></table></div>`}
    <p class="hint">Nobody is tracked for this. Page views and active members are stored only as totals per day, without names, addresses, browsers or pages. Known programs aren't counted as guests, but some call themselves browsers.</p>`));
});
