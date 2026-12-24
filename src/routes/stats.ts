import { get, type Ctx } from "../http.ts";
import { html, raw, type Raw } from "../html.ts";
import { tr } from "../i18n.ts";
import { DAY, HOUR, MIN, fmt, plural, shortDate, url } from "../util.ts";
import { adminPage } from "./admin.ts";
import * as S from "../stats.ts";
import { db } from "../db.ts";
import { VERSION, mailEnabled } from "../config.ts";
import { settings } from "../settings.ts";
import { AREAS, areasFor, isArea, menu } from "../admin-menu.ts";
import { openCases } from "../moderation.ts";
import { logged } from "./people.ts";
import { avatar, field, icon, pager, userLink, when } from "../views/layout.ts";
import { isSymbol, symbol } from "../icons.ts";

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

/** The first page of the administration: how the forum is doing, what waits, and where everything is. */
get("/admin", (c: Ctx) => {
  // Limited administrators start with the first page they may open.
  if (c.user && !c.access.paused && c.access.areas.size && !c.access.areas.has("general")) return c.redirect(menu().flatMap((g) => g.pages.filter((p) => c.access.mayAdmin(areasFor(g, p))))[0].href);
  c.needAdmin();
  const s = settings(), st = stats("30"), week = Date.now() - 7 * DAY, one = (sql: string, ...args: (string | number)[]): number => db.value(sql, ...args);
  const cards: [string, number, string, string][] = [
    [tr("Members"), one("SELECT COUNT(*) FROM users WHERE deleted_at IS NULL"), tr`${fmt(one("SELECT COUNT(*) FROM users WHERE deleted_at IS NULL AND created_at > ?", week))} new in 7 days`, "people"],
    [tr("Topics"), one("SELECT COUNT(*) FROM topics WHERE deleted_at IS NULL"), tr`${fmt(one("SELECT COUNT(*) FROM topics WHERE deleted_at IS NULL AND created_at > ?", week))} new in 7 days`, "forums"],
    [tr("Posts"), one("SELECT COUNT(*) FROM posts INDEXED BY posts_light WHERE deleted_at IS NULL"), tr`${fmt(one("SELECT COUNT(*) FROM posts INDEXED BY posts_light WHERE deleted_at IS NULL AND created_at > ?", week))} new in 7 days`, "replies"],
    [tr("Online now"), one("SELECT COUNT(*) FROM users WHERE last_seen_at > ?", Date.now() - 10 * MIN), tr`${fmt(one("SELECT COUNT(*) FROM users WHERE last_seen_at > ?", Date.now() - DAY))} members in 24 hours`, "news"]];
  const cases = openCases(c.access), queue = mailEnabled ? one("SELECT COUNT(*) FROM mail_queue") : 0;
  const todo: [string, string, boolean][] = ([
    [s.guide === "open", "/admin/start", tr("Continue with the first steps"), false],
    [s.maintenance === "1", "/admin/system", tr("Maintenance mode is on. Only administrators see the forum."), true],
    [cases > 0, "/mod", tr`${plural(cases, "case waits", "cases wait")} for the moderators`, false],
    [!mailEnabled, "/admin/settings#mail", tr("No mail server is set up, so nobody can reset a password by email."), true],
    [queue > 20, "/admin/settings#mail", tr`${plural(queue, "email", "emails")} waiting to be sent`, false],
  ] as [boolean, string, string, boolean][]).filter((x) => x[0]).map(([, href, text, bad]) => [href, text, bad]);
  const fresh = db.all("SELECT u.id, u.username, u.avatar_at, u.created_at, g.name group_name FROM users u JOIN groups g ON g.id = u.group_id WHERE u.deleted_at IS NULL ORDER BY u.id DESC LIMIT 5");
  const log = db.all("SELECT l.action, l.target, l.link, l.created_at, u.id user_id, u.username FROM mod_log l JOIN users u ON u.id = l.user_id ORDER BY l.id DESC LIMIT 6");
  return c.html(adminPage(c, "Overview", html`
    <ul class="kpis">${cards.map(([l, n, more, sign]) => html`<li class="panel"><span class="kpi-sign">${icon(sign)}</span><p><span>${l}</span><b>${fmt(n)}</b><small>${more}</small></p></li>`)}</ul>
    <section class="panel box todo"><h2>Waiting for you</h2>${todo.length ? html`<ul>${todo.map(([href, text, bad]) => html`<li${bad && raw(' class="bad"')}><a href="${href}">${text}</a></li>`)}</ul>` : html`<p class="hint">Nothing. Everything is taken care of.</p>`}</section>
    <div class="charts">${bars(tr("Posts"), st.edges, st.posts, fmt(sum(st.posts)), change(sum(st.posts), st.before.posts))}${bars(tr("New members"), st.edges, st.members, fmt(sum(st.members)), change(sum(st.members), st.before.members))}</div>
    <p class="more-link"><a href="/admin/stats">All statistics</a></p>
    <div class="duo"><section class="panel box"><h2>Newest members</h2><ul class="brief">${fresh.map((u) => html`<li>${avatar(u as any, "s")}<p>${userLink(u.id, u.username)}<span>${tr(u.group_name)}, ${when(u.created_at)}</span></p></li>`)}</ul></section>
      <section class="panel box"><h2>Latest actions of the team</h2>${log.length ? html`<ul class="brief plainlist">${log.map((l) => html`<li><p><b>${l.username}</b>: ${logged(l.action)} ${l.link ? html`<a href="${l.link}">${tr(l.target)}</a>` : l.target}<span>${when(l.created_at)}</span></p></li>`)}</ul>` : html`<p class="hint">Nothing yet.</p>`}</section></div>
    <h2>Everything in the administration</h2>
    <ul class="areas">${menu().map((g) => { const pages = g.pages.filter((p) => p.href !== "/admin" && c.access.mayAdmin(areasFor(g, p))); return pages.length > 0 && html`<li class="panel"><span class="kpi-sign">${(isSymbol(g.icon) ? symbol(g.icon) : icon(g.icon))}</span><div><h3>${tr(g.label)}</h3>
      ${isArea(g.area) && html`<p class="hint">${tr(AREAS[g.area][1])}</p>`}<p class="kids">${pages.map((p) => html`<a href="${p.href}">${tr(p.label)}</a>`)}</p></div></li>`; })}</ul>
    <p class="hint">Denofy ${VERSION}</p>`));
});

/** What the team did, which emails wait, and what went wrong. */
get("/admin/log", (c: Ctx) => {
  c.needAdmin();
  const part = ["mail", "errors"].includes(c.q("part")) ? c.q("part") : "", q = c.q("q").slice(0, 60), like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
  const tabs = html`<nav class="tabs" aria-label="Logs">${([["", tr("Actions of the team")], ["mail", tr("Emails that wait")], ["errors", tr("Errors")]] as [string, string][]).map(([k, l]) => html`<a href="/admin/log${k && `?part=${k}`}"${k === part && raw(' aria-current="page"')}>${l}</a>`)}</nav>`;
  if (part === "mail") {
    const list = db.all("SELECT recipient, attempts, next_at FROM mail_queue ORDER BY id LIMIT 200");
    return c.html(adminPage(c, "Logs", html`${tabs}${!mailEnabled && html`<p class="note">No mail server is set up, so nothing is sent.</p>`}${list.length ? html`<div class="panel scroll"><table class="rows"><thead><tr><th>To</th><th class="end">Tries</th><th>Next try</th></tr></thead><tbody>${list.map((m) =>
      html`<tr><td>${m.recipient}</td><td class="end">${fmt(m.attempts)}</td><td>${when(m.next_at)}</td></tr>`)}</tbody></table></div>` : html`<p class="empty panel">No email waits. Sent ones aren't kept, and subjects aren't shown, because they can name private things.</p>`}`));
  }
  if (part === "errors") {
    const list = db.all("SELECT * FROM errors ORDER BY last_at DESC LIMIT 50");
    return c.html(adminPage(c, "Logs", html`${tabs}${list.length ? html`<div class="panel scroll"><table class="rows"><thead><tr><th>Where</th><th>What</th><th class="end">How often</th><th>Last time</th></tr></thead><tbody>${list.map((e) =>
      html`<tr><td>${e.place}</td><td class="long">${String(e.message).slice(0, 300)}</td><td class="end">${fmt(e.count)}</td><td>${when(e.last_at)}</td></tr>`)}</tbody></table></div><p class="hint">The details are under <a href="/admin/system">System</a>.</p>` : html`<p class="empty panel">Nothing went wrong lately.</p>`}`));
  }
  const where = "(u.username LIKE ?1 ESCAPE '\\' OR l.action LIKE ?1 ESCAPE '\\' OR l.target LIKE ?1 ESCAPE '\\')", total: number = db.value(`SELECT COUNT(*) FROM mod_log l JOIN users u ON u.id = l.user_id WHERE ${where}`, like);
  const list = db.all(`SELECT l.*, u.username FROM mod_log l JOIN users u ON u.id = l.user_id WHERE ${where} ORDER BY l.id DESC LIMIT 50 OFFSET ?2`, like, (c.page - 1) * 50);
  return c.html(adminPage(c, "Logs", html`${tabs}<form class="panel form inline" action="/admin/log">${field({ label: tr("Who, what or whom"), name: "q", type: "search", value: q })}<button class="btn">Search</button></form>
    ${list.length ? html`<div class="panel scroll"><table class="rows"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Whom or what</th></tr></thead><tbody>${list.map((l) =>
      html`<tr><td>${when(l.created_at)}</td><td>${userLink(l.user_id, l.username)}</td><td>${logged(l.action)}</td><td>${l.link ? html`<a href="${l.link}">${tr(l.target)}</a>` : l.target}</td></tr>`)}</tbody></table></div>` : html`<p class="empty panel">No entries.</p>`}${pager(c, c.page, Math.ceil(total / 50))}`));
});
