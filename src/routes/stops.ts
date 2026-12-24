/** Stopping a member from replying in one topic. */
import { tr } from "../i18n.ts";
import { Access } from "../access.ts";
import { get, post, forbidden, notFound, type Ctx } from "../http.ts";
import { html, type Raw } from "../html.ts";
import { db, type Row } from "../db.ts";
import * as M from "../moderation.ts";
import { stopsIn } from "../stops.ts";
import { nameKey } from "../auth.ts";
import { fullDate, plural, url } from "../util.ts";
import { field, icon, layout, problem, select, userLink, when } from "../views/layout.ts";
import { crumbs, topicOr404 } from "./forums.ts";

const topicOf = (c: Ctx): Row => { c.need(); const t = topicOr404(c, c.id); if (!c.access.can("moderate", t.forum_id)) throw forbidden(); return t; };
const DAYS = [0, 1, 3, 7, 14, 30, 90];
interface Input { name?: string; days?: number; reason?: string }
const page = (c: Ctx, t: Row, v: Input = {}, error = ""): Raw => {
  const list = stopsIn(t.id), here = url("topic", t.id, t.title);
  return layout(c, { title: tr("Replies stopped"), narrow: true, crumbs: [...crumbs(c, c.access.nodes.get(t.forum_id)), [here, t.title]], body: html`<h1>Stop a member from replying here</h1>${problem(error)}
    <p>For a member who can't leave a topic alone. They can still read it and take part everywhere else. They learn why, and can object.</p>
    ${list.map((s) => html`<section class="panel form stop"><p><b>${userLink(s.user_id, s.username)}</b> ${s.ends_at ? tr`can't reply until ${fullDate(s.ends_at)}` : tr("can't reply any more")}</p><p class="pre">${s.reason}</p>
      <p class="hint">${s.by_name}, ${when(s.created_at)}</p><form method="post" action="/topic/${t.id}/stops/${s.user_id}/lift"><button class="btn quiet small">Allow replies again</button></form></section>`)}
    <form method="post" action="/topic/${t.id}/stops" class="panel form">${field({ label: tr("Name of the member"), name: "name", value: v.name, attrs: 'required maxlength="60" autocomplete="off"' })}
      ${select(tr("For how long"), "days", DAYS.map((d): [number, string] => [d, d ? plural(d, "day", "days") : tr("For good")]), v.days ?? 7)}
      <div class="field"><label for="f-reason">Reason</label><textarea id="f-reason" name="reason" rows="4" maxlength="1000" required aria-describedby="h-reason">${"\n"}${v.reason ?? ""}</textarea><small id="h-reason">The member will read this. Say what went wrong and what you expect.</small></div>
      <div class="row"><button class="btn">Stop replies</button><a class="btn quiet" href="${here}">Cancel</a></div></form>` });
};
get("/topic/:id/stops", (c) => { const t = topicOf(c); return c.html(page(c, t, { name: db.value("SELECT username FROM users WHERE id = ? AND deleted_at IS NULL", Number(c.q("member")) || 0) })); });
post("/topic/:id/stops", async (c) => {
  const t = topicOf(c), f = await c.form(), v = { name: f.str("name", 60), days: f.int("days"), reason: f.text("reason").slice(0, 1000) };
  const u = db.get("SELECT * FROM users WHERE username_key = ? AND deleted_at IS NULL", nameKey(v.name));
  const error = !u ? "There is no member with this name." : u.id === c.user!.id || new Access(u).can("moderate", t.forum_id) ? "Moderators of this forum can't be stopped." : !new Access(u).sees(t) ? "This member can't see the topic anyway." : !DAYS.includes(v.days) ? "Choose for how long." : !v.reason ? "Give a reason. The member will read it." : "";
  if (error) return c.html(page(c, t, v, error), 422);
  M.stopReplies(u!, t, c.user!.id, v.days, v.reason);
  return c.redirect(url("topic", t.id, t.title), tr`${u!.username} can't reply in this topic any more.`);
});
post("/topic/:id/stops/:user/lift", (c) => {
  const t = topicOf(c), s = stopsIn(t.id).find((x) => String(x.user_id) === c.params.user);
  if (!s) throw notFound("This was already lifted.");
  M.allowReplies(s, c.user!.id);
  return c.redirect(url("topic", t.id, t.title), tr`${s.username} can reply in this topic again.`);
});
/** For the team, above the posts. */
export const stopNote = (t: Row): Raw | false => {
  const list = stopsIn(t.id);
  return list.length > 0 && html`<p class="note">${icon("lock")} ${list.length === 1 ? tr`${list[0].username} can't reply in this topic.` : tr`${plural(list.length, "member", "members")} can't reply in this topic: ${list.map((s) => s.username).join(", ")}.`} <a href="/topic/${t.id}/stops">Reasons and lifting</a></p>`;
};
