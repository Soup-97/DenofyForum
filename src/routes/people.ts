import { byMember } from "../areas.ts";
import { lineOf } from "../mails.ts";
import { tr } from "../i18n.ts";
import { get, post, forbidden, notFound, HttpError, type Ctx } from "../http.ts";
import { block } from "../hooks.ts";
import { html, raw, type Raw } from "../html.ts";
import { db, type Row } from "../db.ts";
import { type Access, idList } from "../access.ts";
import { symbol } from "../icons.ts";
import { isBanned } from "../auth.ts";
import { Limiter, HOUR, fmt, plural, shortDate, url } from "../util.ts";
import { avatar, editor, field, layout, pager, problem, tally, topicRows, userLink, when } from "../views/layout.ts";
import * as F from "../forum.ts";
import * as M from "../moderation.ts";
import { dropDraft } from "../drafts.ts";
import { attachedTo } from "./attached.ts";
import { caseList } from "./public.ts";
import { badgeView, fieldValue, peopleTabs, watchMenu } from "./community.ts";
import * as C from "../community.ts";
import { memberTools, teamBox, workloadView } from "./tools.ts";
import { filesRefused } from "../posting.ts";
import { checkText, REFUSED } from "../rules.ts";
import * as W from "../who.ts";
import { formerly, reactionsOf, solutionsOf } from "./members.ts";
import { LEVELS, NEW, nextLevel, trustOf } from "../trust.ts";

get("/members", (c) => {
  const q = c.q("name").slice(0, 40);
  const like = `%${q.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;
  const total: number = db.value("SELECT COUNT(*) FROM users WHERE deleted_at IS NULL AND username_key LIKE ? ESCAPE '\\'", like);
  const list = db.all(
    `SELECT u.*, g.name group_name, g.is_staff FROM users u JOIN groups g ON g.id = u.group_id
     WHERE u.deleted_at IS NULL AND username_key LIKE ? ESCAPE '\\' ORDER BY post_count DESC, u.id LIMIT 30 OFFSET ?`, like, (c.page - 1) * 30);
  return c.html(layout(c, { title: tr("Members"), body: html`<h1>Members</h1>${peopleTabs(c)}
    <form class="panel form inline">${field({ label: tr("Name"), name: "name", type: "search", value: q })}<button class="btn">Search</button></form>
    ${list.length ? html`<ul class="people panel">${list.map((u) => html`<li>${avatar(u as any)}<p>${userLink(u.id, u.username)}${u.is_staff ? html` <span class="tag team">${tr(u.group_name)}</span>` : ""}
      <span>${plural(u.post_count, "post", "posts")}, joined ${shortDate(u.created_at)}</span></p></li>`)}</ul>` : html`<p class="empty panel">Nobody found.</p>`}
    ${pager(c, c.page, Math.ceil(total / 30))}` }));
});

get("/member/:id", (c) => {
  const u = db.get("SELECT u.*, g.name group_name, (g.is_staff OR g.areas <> '') is_staff FROM users u JOIN groups g ON g.id = u.group_id WHERE u.id = ?", c.id);
  if (!u) throw notFound("This member doesn't exist.");
  if (u.deleted_at) throw notFound("This account was deleted.");
  const recent = !W.seesProfile(c.access, u) ? [] : db.all(
    `SELECT p.id, p.body, p.created_at, t.title FROM posts p JOIN topics t ON t.id = p.topic_id
     WHERE p.user_id = ? AND p.deleted_at IS NULL AND ${F.visibleTopics(c.access)} ORDER BY p.id DESC LIMIT 10`, u.id);
  const all = W.seesProfile(c.access, u), online = W.seesOnline(c.access, u);
  const banned = isBanned(u);
  const blocked = c.user ? !!db.get("SELECT 1 FROM blocks WHERE user_id = ? AND blocked_id = ?", c.user.id, u.id) : false;
  const history = c.access.isStaff ? db.all("SELECT * FROM decisions WHERE user_id = ? ORDER BY id DESC LIMIT 20", u.id) : [];
  const mayBan = c.access.isStaff && c.user!.id !== u.id && (!u.is_staff || c.access.isAdmin);
  const title = u.title || C.rankFor(C.ranks(), u.post_count), values = C.valuesFor(c.access, u.id), groups = all ? C.groupsOf(u.id) : [];
  const blogs = [...c.access.nodes.values()].filter((n) => byMember(n.kind) && c.access.can("view", n.id) && db.get(`SELECT 1 FROM topics t WHERE t.forum_id = ? AND t.user_id = ? AND ${F.visibleTopics(c.access)} LIMIT 1`, n.id, u.id));
  const by = c.access.isStaff && u.invited_by && db.get("SELECT id, username FROM users WHERE id = ?", u.invited_by);
  return c.html(layout(c, { title: u.username, body: html`
    ${u.cover_at && all && html`<img class="cover" src="/cover/${u.id}?v=${u.cover_at}" alt="" width="1200" height="300">`}<div class="profile panel">${avatar(u as any, "xl")}<div><h1>${u.username}</h1>
      <p>${title}${u.is_staff ? html` <span class="tag team">${tr(u.group_name)}</span>` : ""}${groups.map((g) => html` <span class="tag">${g.name}</span>`)}${banned && html` <span class="tag bad">Banned</span>`}</p>
      ${formerly(c, u)}<p class="hint">${all && u.location && `${u.location}. `}Joined ${shortDate(u.created_at)}${online && html`, last seen: ${when(u.last_seen_at)}`}${by && html`. Invited by ${userLink(by.id, by.username)}`}</p></div>
      ${c.user && c.user.id !== u.id ? html`${c.access.fine("message") && W.mayWrite(c.access, u) && html`<a class="btn" href="/messages/new?to=${encodeURIComponent(u.username)}">Send message</a>`}
        ${(blocked || !u.is_staff) && html`<form method="post" action="/member/${u.id}/block"><button class="btn quiet" name="on" value="${blocked ? 0 : 1}">${blocked ? tr("Unblock") : tr("Block")}</button></form>`}${watchMenu(c, "member", u.id, u.username)}` : ""}
      ${blogs.map((n) => html`<a class="btn quiet" href="${url("forum", n.id, n.title)}?by=${u.id}">${symbol(n.icon || "book")}${n.title}</a>`)}
      ${c.user?.id === u.id ? html`<a class="btn quiet" href="/account">Edit profile</a>` : ""}</div>
    ${c.access.isStaff && c.user!.id !== u.id && (u.see_profile !== "all" || u.see_online !== "all") && html`<p class="note">You see more here than others because you're in the team. This member shows ${u.see_profile === "all" ? tr("the last visit") : u.see_online === "all" ? tr("the details") : tr("the details and the last visit")} only to some people.</p>`}
    <dl class="stats"><div><dt>Posts</dt><dd>${fmt(u.post_count)}</dd></div>${all && html`<div><dt>Reactions received</dt><dd>${fmt(reactionsOf(u.id))}</dd></div><div><dt>Solutions</dt><dd>${fmt(solutionsOf(u.id))}</dd></div>`}</dl>
    ${!all && html`<p class="empty panel">${tr`${u.username} shows more only to some people.`}</p>`}${u.bio && all && html`<section><h2>About me</h2><div class="panel form prose">${raw(F.render(u.bio).html)}</div></section>`}
    ${values.length > 0 && html`<section><h2>Profile</h2><dl class="panel facts">${values.map((f) => html`<div><dt>${f.title}</dt><dd>${fieldValue(f)}</dd></div>`)}</dl></section>`}${all && badgeView(c, u)}
    ${all && html`<section><h2>Recent posts</h2>${recent.length ? html`<ul class="hits panel">${recent.map((p) => html`<li><h3><a href="/post/${p.id}">${p.title}</a></h3>
      <p>${p.body.slice(0, 200)}${p.body.length > 200 ? "…" : ""}</p><p class="hint">${when(p.created_at)}</p></li>`)}</ul>` : html`<p class="empty panel">No posts yet.</p>`}</section>`}
    ${mayBan && html`<section><h2>Moderation</h2>
      <p>${plural(M.activePoints(u.id), "warning point", "warning points")}. <a href="/member/${u.id}/warn">Warn ${u.username}</a></p>
      ${history.length > 0 && html`<div class="panel scroll"><table><tbody>${history.map((d) => html`<tr><td>${when(d.created_at)}</td><td>${({ warning: tr`Warning, ${plural(d.points, "point", "points")}`, ban: tr("Ban"), post: tr("Post removed"), topic: tr("Topic removed"), reply: tr("Replies stopped in a topic") } as Record<string, string>)[d.kind]}${d.withdrawn_at && html` <span class="tag">Withdrawn</span>`}</td><td>${d.reason}</td></tr>`)}</tbody></table></div>`}
      ${banned ? html`<form method="post" action="/member/${u.id}/unban" class="panel form">
        <p>Banned ${u.banned_until ? tr`until ${shortDate(u.banned_until)}` : tr("permanently")}.${u.ban_reason && tr` Reason: ${u.ban_reason}`}</p><button class="btn">Lift ban</button></form>`
      : html`<form method="post" action="/member/${u.id}/ban" class="panel form inline" data-confirm="Ban ${u.username}?">
        <div class="field"><label for="f-days">Duration</label><select id="f-days" name="days"><option value="1">1 day</option><option value="7">1 week</option><option value="30">30 days</option><option value="0">Permanent</option></select></div>
        ${field({ label: tr("Reason"), name: "reason", hint: tr("Shown when they try to log in."), attrs: 'required maxlength="200"' })}<button class="btn danger">Ban</button></form>`}
      ${!banned && !u.is_staff && (M.looksNew(u) || c.access.isAdmin) && html`<form method="post" action="/member/${u.id}/spam" class="panel form" data-confirm="Remove all posts by ${u.username} and ban the account?"><p>A spammer? This removes all their posts, topics and unanswered messages and bans the account.</p><button class="btn danger">Remove as spam</button></form>`}${memberTools(c, u)}</section>`}
    ${c.user?.id === u.id && !u.is_staff && html`<section><h2>Your level: ${tr(LEVELS[trustOf(u)])}</h2><p>${nextLevel(u) || tr("You can improve wiki posts, and your reports count when posts are hidden automatically.")}</p></section>`}${block("member.bottom", c, { member: u })}` }));
});

/* ---------- Notifications ---------- */

const NOTICE: Record<string, (who: string, title: string) => Raw> = {
  topic: (who, title) => html`${who} started <b>${title}</b>`, mention: (who, title) => html`${who} mentioned you in <b>${title}</b>`, reply: (who, title) => html`${who} replied in <b>${title}</b>`,
  reaction: (who, title) => html`${who} reacted to your post in <b>${title}</b>`, solution: (who, title) => html`${who} marked your reply as the solution in <b>${title}</b>`,
};
/** Actions are stored in English, some with a detail after a colon. */
export const logged = (action: string) => { const i = action.indexOf(": "); return i < 0 ? tr(action) : `${tr(action.slice(0, i))}: ${tr(action.slice(i + 2))}`; };
get("/notifications", (c) => {
  c.need();
  const list = F.notices(c.access);
  const alerts = db.all("SELECT * FROM alerts WHERE user_id = ? AND hidden = 0 ORDER BY id DESC LIMIT 30", c.user!.id);
  const activity = [...list.map((n) => ({ at: n.created_at as number, view: html`<li${!n.read_at && raw(' class="fresh"')}>${avatar({ id: n.actor_id, username: n.username, avatar_at: n.avatar_at })}
      <p><a href="/notification/${n.id}">${n.version ? html`${n.username} published version ${n.version} of <b>${n.title}</b>` : NOTICE[n.type](n.username, n.title)}</a><span>${when(n.created_at)}</span></p></li>` })),
    ...alerts.map((a) => ({ at: a.created_at as number, view: html`<li${!a.read_at && raw(' class="fresh"')}><p><a href="/alert/${a.id}"><b>${a.text}</b></a><span>${when(a.created_at)}</span></p></li>` }))].sort((a, b) => b.at - a.at);
  const decisions = db.all("SELECT * FROM decisions WHERE user_id = ? ORDER BY id DESC LIMIT 20", c.user!.id);
  const waiting = db.all(`SELECT p.id, p.pending, t.pending topic_pending, t.title FROM posts p JOIN topics t ON t.id = p.topic_id WHERE p.user_id = ? AND (p.pending > 0 OR (t.pending > 0 AND t.first_post_id = p.id)) AND ${c.access.topics} ORDER BY p.id DESC LIMIT 20`, c.user!.id);
  const reports = db.all(`SELECT r.*, CASE WHEN ${c.access.topics} THEN t.title END title FROM reports r JOIN posts p ON p.id = r.post_id JOIN topics t ON t.id = p.topic_id WHERE r.user_id = ? AND r.outcome <> '' ORDER BY r.handled_at DESC LIMIT 10`, c.user!.id);
  return c.html(layout(c, { title: tr("Notifications"), narrow: true, body: html`<div class="head"><h1>Notifications</h1><div class="row"><a class="btn quiet" href="/account/notifications">Settings</a>
    ${(list.some((n) => !n.read_at) || alerts.some((a) => !a.read_at) || decisions.some((d) => !d.read_at) || reports.some((r) => !r.seen_at)) && html`<form method="post" action="/notifications/read"><button class="btn quiet">Mark all as read</button></form>`}</div></div>
    ${waiting.length > 0 && html`<h2>Waiting for a moderator</h2><ul class="people one panel">${waiting.map((w) => html`<li><p><a href="/post/${w.id}"><b>${w.title}</b></a><span>${Math.max(w.pending, w.topic_pending) === 2 ? tr("Hidden after several reports until a moderator has decided") : tr("Will appear once a moderator has approved it")}</span></p></li>`)}</ul>`}
    ${decisions.length > 0 && html`<h2>From the moderators</h2><ul class="people one panel">${decisions.map((d) => html`<li${!d.read_at && raw(' class="fresh"')}><p><a href="/decision/${d.id}"><b>${M.what(d)}</b></a>${d.withdrawn_at && html` <span class="tag good">Withdrawn</span>`}${d.answered_at && html` <span class="tag">Answered</span>`}<span>${when(d.created_at)}: ${d.reason.slice(0, 120)}</span></p></li>`)}</ul>`}
    ${reports.length > 0 && html`<h2>Your reports</h2><ul class="people one panel">${reports.map((r) => html`<li${!r.seen_at && raw(' class="fresh"')}><p><b>${r.outcome === "removed" ? tr("The post you reported was removed") : tr("We looked at your report and left the post online")}</b><span>${r.title && `${r.title}, `}${when(r.handled_at)}${r.note && html`: ${r.note}`}</span></p></li>`)}</ul>`}
    ${decisions.length + reports.length > 0 && html`<h2>Activity</h2>`}
    ${activity.length ? html`<ul class="people one panel">${activity.map((a) => a.view)}</ul>`
    : html`<p class="empty panel">Nothing yet. Replies, mentions and reactions will show up here.</p>`}` }));
});
get("/notification/:id", (c) => {
  const u = c.need();
  const n = db.get("SELECT * FROM notifications WHERE id = ? AND user_id = ?", c.id, u.id);
  if (!n) throw notFound();
  db.run("UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ?", Date.now(), n.id);
  return c.redirect(`/post/${n.post_id}`);
});
get("/alert/:id", (c) => {
  const u = c.need(), a = db.get("SELECT * FROM alerts WHERE id = ? AND user_id = ?", c.id, u.id);
  if (!a) throw notFound();
  db.run("UPDATE alerts SET read_at = COALESCE(read_at, ?) WHERE id = ?", Date.now(), a.id);
  return c.redirect(a.link);
});
/** The newest thing nobody has looked at, for a message from the browser. */
get("/api/news", (c) => {
  c.need();
  const [x, ...more] = F.newsToPush(c.access);
  const title = !x ? tr("Something new on the forum") : x.source === "notice" ? lineOf(x) : x.source === "decision" ? M.what(x) : x.source === "message" ? tr`${x.username} sent you a message: ${x.title}` : x.title;
  return c.json({ title, url: x ? `/${x.source === "message" ? "messages" : x.source === "notice" ? "notification" : x.source}/${x.id}` : "/notifications", body: more.length ? tr`and ${more.length} more` : "" });
});
post("/notifications/read", (c) => {
  const u = c.need();
  for (const table of ["notifications", "decisions", "alerts"]) db.run(`UPDATE ${table} SET read_at = ? WHERE user_id = ? AND read_at IS NULL${table === "decisions" ? "" : " AND hidden = 0"}`, Date.now(), u.id);
  db.run("UPDATE reports SET seen_at = ? WHERE user_id = ? AND outcome <> '' AND seen_at IS NULL", Date.now(), u.id);
  return c.redirect("/notifications");
});

/* ---------- Private messages ---------- */

const pmLimit = new Limiter(30, HOUR), pmLimitNew = new Limiter(10, HOUR);
const refused = (c: Ctx, text: string) => !c.access.isStaff && checkText(text) === "refuse" ? REFUSED : "";
/** The name of a recipient who has blocked the sender or only takes messages from others, if any. */
const refusing = (a: Access, to: number[]) => to.map((id) => db.get("SELECT id, username, may_write FROM users WHERE id = ?", id)!).find((u) => F.blockedBy(u.id).has(a.user!.id) || !W.mayWrite(a, u))?.username as string | undefined;
function pmThrottle(c: Ctx) {
  c.needConfirmed();
  if (c.access.isStaff) return;
  const key = String(c.user!.id);
  const limit = trustOf(c.user!) === NEW ? pmLimitNew : pmLimit;
  if (limit.blocked(key)) throw new HttpError(429, "You've sent a lot of messages in the last hour. Try again later.");
  limit.hit(key);
}
const members = (id: number) => db.all("SELECT u.id, u.username, u.avatar_at FROM conversation_members m JOIN users u ON u.id = m.user_id WHERE m.conversation_id = ? ORDER BY u.username_key", id);

get("/messages", (c) => {
  const u = c.need();
  const list = db.all(
    `SELECT c.*, m.last_read_id, x.user_id, x.created_at, a.username, a.avatar_at,
       (SELECT COUNT(*) FROM messages y WHERE y.conversation_id = c.id AND y.id > m.last_read_id) new_count
     FROM conversation_members m JOIN conversations c ON c.id = m.conversation_id JOIN messages x ON x.id = c.last_message_id JOIN users a ON a.id = x.user_id
     WHERE m.user_id = ? AND ${F.LISTED} ORDER BY c.last_message_id DESC LIMIT 100`, u.id);
  return c.html(layout(c, { title: tr("Messages"), narrow: true, body: html`<div class="head"><h1>Messages</h1>${c.access.fine("message") && html`<a class="btn" href="/messages/new">New message</a>`}</div>
    ${list.length ? html`<ul class="people one panel">${list.map((m) => html`<li${m.new_count > 0 && raw(' class="fresh"')}>${avatar({ id: m.user_id, username: m.username, avatar_at: m.avatar_at })}
      <p><a href="/messages/${m.id}"><b>${m.title}</b></a>${tally(m.new_count)}<span>${members(m.id).filter((x) => x.id !== u.id).map((x) => x.username).join(", ")}, ${when(m.created_at)}</span></p></li>`)}</ul>`
    : html`<p class="empty panel">No messages yet.</p>`}` }));
});

const newPage = (c: Ctx, v: { to?: string; title?: string; body?: string }, error = ""): Raw => (c.noFiles = !c.access.fine("attach"), layout(c, { title: tr("New message"), narrow: true, body: html`<h1>New message</h1>${problem(error)}
  <form method="post" action="/messages/new" class="panel form">${field({ label: tr("To"), name: "to", value: v.to, hint: tr("Separate several names with commas, ten at most."), attrs: "required" })}
    ${field({ label: tr("Subject"), name: "title", value: v.title, attrs: 'required minlength="3" maxlength="120"' })}${editor(v.body, "new-message")}<button class="btn">Send message</button></form>` }));
const needMessages = (c: Ctx) => { const u = c.need(); if (!c.access.fine("message")) throw forbidden("You can answer messages, but not start new conversations."); return u; };
get("/messages/new", (c) => { needMessages(c); return c.html(newPage(c, { to: c.q("to").slice(0, 60) })); });
post("/messages/new", async (c) => {
  const u = needMessages(c);
  const f = await c.form();
  const v = { to: f.str("to", 400), title: f.str("title", 400), body: f.text("body") };
  const names = [...new Set(v.to.split(",").map((s) => s.trim().replace(/^@/, "")).filter(Boolean))];
  const found = names.map((n) => [n, F.lookupUser(n)] as const);
  const missing = found.filter(([, x]) => !x).map(([n]) => n);
  const ids = found.flatMap(([, x]) => (x && x.id !== u.id ? [x.id] : []));
  const error = missing.length ? tr`No member named ${missing.join(", ")}.` : !ids.length ? "Enter at least one other member."
    : refusing(c.access, ids) ? tr`${refusing(c.access, ids)} doesn't accept messages from you.`
    : ids.length > 10 ? "Ten recipients at most." : F.checkTitle(v.title) || F.checkBody(v.body) || refused(c, `${v.title} ${v.body}`) || filesRefused(c.access, v.body);
  if (error) return c.html(newPage(c, v, error), 422);
  pmThrottle(c);
  dropDraft(u.id, "new-message");
  return c.redirect(`/messages/${F.startConversation(u.id, ids, v.title, v.body)}`);
});

function conversation(c: Ctx): Row {
  const u = c.need();
  const x = db.get("SELECT c.* FROM conversations c JOIN conversation_members m ON m.conversation_id = c.id AND m.user_id = ? WHERE c.id = ?", u.id, c.id);
  if (!x) throw notFound("This conversation doesn't exist.");
  return x;
}
const conversationPage = (c: Ctx, x: Row, draft = "", error = "") => {
  const total: number = db.value("SELECT COUNT(*) FROM messages WHERE conversation_id = ?", x.id);
  const pages = Math.max(1, Math.ceil(total / 30));
  const page = Math.min(c.q("page") ? c.page : pages, pages);
  const list = db.all("SELECT m.*, u.username, u.avatar_at FROM messages m JOIN users u ON u.id = m.user_id WHERE conversation_id = ? ORDER BY m.id LIMIT 30 OFFSET ?", x.id, (page - 1) * 30);
  db.run("UPDATE conversation_members SET last_read_id = MAX(last_read_id, ?) WHERE conversation_id = ? AND user_id = ?", list.at(-1)?.id ?? 0, x.id, c.user!.id);
  const pageLink = (n: number, l: string) => html`<a href="?page=${n}">${l}</a>`;
  c.noFiles = !c.access.fine("attach");
  return layout(c, { title: x.title, narrow: true, body: html`<p><a href="/messages">All messages</a></p><h1>${x.title}</h1>
    <p class="hint">Participants: ${members(x.id).map((m, i) => html`${i > 0 && ", "}${userLink(m.id, m.username)}`)}</p>
    ${pages > 1 && html`<nav class="pager" aria-label="Pages">${page > 1 && pageLink(page - 1, tr("Older"))}${page < pages && pageLink(page + 1, tr("Newer"))}</nav>`}
    ${list.map((m) => html`<article class="msg${m.user_id === c.user!.id ? " own" : ""}" id="m${m.id}">${avatar({ id: m.user_id, username: m.username, avatar_at: m.avatar_at })}
      <div class="panel"><p class="hint">${userLink(m.user_id, m.username)}, ${when(m.created_at)}</p><div class="prose">${raw(m.html)}</div></div></article>`)}
    ${problem(error)}<form method="post" action="/messages/${x.id}" class="panel form">${editor(draft, `message-${x.id}`, tr("Your message"))}<button class="btn">Send message</button></form>` });
};
get("/messages/:id", (c) => c.html(conversationPage(c, conversation(c))));
post("/messages/:id", async (c) => {
  const x = conversation(c);
  const body = (await c.form()).text("body");
  const error = messageProblem(c, x, body);
  if (error) return c.html(conversationPage(c, x, body, error), 422);
  pmThrottle(c);
  dropDraft(c.user!.id, `message-${x.id}`);
  return c.redirect(`/messages/${x.id}#m${F.addMessage(x.id, c.user!.id, body)}`);
});
function messageProblem(c: Ctx, x: Row, body: string): string {
  const others = members(x.id).filter((m) => m.id !== c.user!.id);
  // Whoever wrote here before wants an answer, whatever their settings say. A block still counts.
  const [other] = others, talks = () => !!db.get("SELECT 1 FROM messages WHERE conversation_id = ? AND user_id = ? LIMIT 1", x.id, other.id);
  const blocker = others.length === 1 && (F.blockedBy(other.id).has(c.user!.id) ? other.username : !talks() && refusing(c.access, [other.id]));
  return blocker ? tr`${blocker} doesn't accept messages from you.` : F.checkBody(body) || refused(c, body) || filesRefused(c.access, body);
}
/** The same for the API. Returns the number of the new message. */
export function sendTo(c: Ctx, x: Row, body: string): number {
  c.needConfirmed();
  const error = messageProblem(c, x, body);
  if (error) throw new HttpError(422, error);
  pmThrottle(c);
  return F.addMessage(x.id, c.user!.id, body);
}

/* ---------- Moderation ---------- */

get("/mod", (c) => {
  c.need();
  if (!c.access.moderatesAny) throw forbidden();
  const mine = idList(c.access.forums("moderate"));
  const cases = [...Map.groupBy(M.openReports(c.access), (r) => r.post_id).values()], waiting = M.waitingPosts(c.access), lonely = F.lonely(c.access), objections = M.objections(c.access);
  const log = db.all(`SELECT l.*, u.username FROM mod_log l JOIN users u ON u.id = l.user_id WHERE l.forum_id IN ${mine} ${c.access.isStaff ? "OR l.forum_id IS NULL" : ""} ORDER BY l.id DESC LIMIT 50`);
  return c.html(layout(c, { title: tr("Moderation"), body: html`<h1>Moderation</h1>
    ${caseList(c)}
    ${objections.length > 0 && html`<h2>Objections</h2>${objections.map((d) => html`<article class="panel form report"><h3>${userLink(d.user_id, d.username)}: ${({ warning: tr("Warning"), ban: tr("Ban"), post: tr("Post removed"), topic: tr("Topic removed"), reply: tr("Replies stopped in a topic") } as Record<string, string>)[d.kind]}</h3>
      <p class="hint">Decided by ${d.by_name}, ${when(d.created_at)}. Reason: ${d.reason}</p>${d.body && html`<blockquote>${d.body.slice(0, 400)}</blockquote>`}<p class="pre">${d.objection}</p>${teamBox(c, `objection:${d.id}`)}
      <form method="post" action="/mod/objection/${d.id}"><div class="field"><label for="a-${d.id}">Answer to the member</label><textarea id="a-${d.id}" name="answer" rows="3" maxlength="3000" required></textarea></div>
        <div class="row"><button class="btn" name="action" value="withdraw">Withdraw the decision</button><button class="btn quiet" name="action" value="keep">Keep the decision</button></div></form></article>`)}`}
    ${waiting.length > 0 && html`<h2>Awaiting approval</h2>${waiting.map((w) => html`<article class="panel form report"><h3><a href="/post/${w.id}">${w.title}</a></h3>
      <p class="hint">${userLink(w.user_id, w.username)}, ${when(w.created_at)}</p><div class="prose">${raw(w.html)}</div>${attachedTo(c, w.id)}${teamBox(c, `post:${w.id}`)}
      <div class="row">${w.topic_pending ? html`<form method="post" action="/topic/${w.topic_id}/moderate"><button class="btn" name="action" value="restore">Approve</button></form><a class="btn quiet" href="/topic/${w.topic_id}/remove">Reject</a>`
        : html`<form method="post" action="/post/${w.id}/restore"><button class="btn">Approve</button></form><a class="btn quiet" href="/post/${w.id}/remove">Reject</a>`}</div></article>`)}`}
    ${lonely.length > 0 && html`<h2>First topics without a reply</h2><p>These people are new here, and nobody has answered them for 12 hours.</p>${topicRows(lonely, "", true)}`}
    <h2>Open reports</h2>
    ${cases.length ? cases.map((all) => { const r = all[0]; return html`<article class="panel form report"><h3><a href="/post/${r.post_id}">${r.title}</a></h3>
      ${all.map((x) => html`<p><b>${x.reporter}</b> reports: ${x.reason}</p>`)}${r.body && html`<blockquote>${r.body.slice(0, 400)}</blockquote>`}${attachedTo(c, r.post_id)}
      <p class="hint">Written by ${userLink(r.author_id, r.author)}, reported ${when(r.created_at)}.${!!r.hidden && tr(" Hidden until you decide, because several regular members reported it.")}</p>${teamBox(c, `report:${r.id}`)}
      <form method="post" action="/mod/report/${r.id}"><div class="field"><label for="n-${r.id}">Note to ${all.length > 1 ? tr("everyone who reported it") : r.reporter} (optional)</label><input id="n-${r.id}" name="note" maxlength="300"></div><button class="btn">Leave the post online</button></form>
      <div class="row"><a class="btn quiet" href="/post/${r.post_id}/remove">Remove post</a>${c.access.isStaff && html`<a class="btn quiet" href="/member/${r.author_id}/warn?post=${r.post_id}">Warn ${r.author}</a>`}</div></article>`; }) : html`<p class="empty panel">All done.</p>`}
    ${workloadView(c)}<h2>Log</h2>${log.length ? html`<div class="panel scroll"><table><thead><tr><th>When</th><th>Who</th><th>What</th><th>Target</th></tr></thead><tbody>${log.map((l) => html`<tr>
      <td>${when(l.created_at)}</td><td>${l.username}</td><td>${logged(l.action)}</td><td>${l.link ? html`<a href="${l.link}">${tr(l.target)}</a>` : l.target}</td></tr>`)}</tbody></table></div>` : html`<p class="empty panel">No entries yet.</p>`}` }));
});
post("/mod/report/:id", async (c) => {
  const u = c.need();
  const r = db.get("SELECT r.*, t.title, t.forum_id, p.topic_id FROM reports r JOIN posts p ON p.id = r.post_id JOIN topics t ON t.id = p.topic_id WHERE r.id = ?", c.id);
  if (!r || !c.access.can("moderate", r.forum_id)) throw notFound("This report doesn't exist.");
  if (r.handled_at) return c.redirect("/mod", "Someone else was faster. This report is already closed.");
  M.keepPost(db.get("SELECT * FROM posts WHERE id = ?", r.post_id)!, db.get("SELECT * FROM topics WHERE id = ?", r.topic_id)!, u.id, (await c.form()).str("note", 300));
  return c.redirect("/mod", tr`Report closed. ${db.value("SELECT username FROM users WHERE id = ?", r.user_id)} will be told.`);
});
