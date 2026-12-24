/** Lists worth a look, following and muting, bookmarks, groups, invitations, badges, profile fields, live updates. */
import { counted, tr, trPairs } from "../i18n.ts";
import { HttpError, forbidden, get, notFound, post, safePath, type Ctx } from "../http.ts";
import { html, raw, type Raw } from "../html.ts";
import { idList } from "../access.ts";
import * as C from "../community.ts";
import { config } from "../config.ts";
import { db, type Row } from "../db.ts";
import * as F from "../forum.ts";
import { FORUMS_ONLY } from "../areas.ts";
import { connect } from "../live.ts";
import * as P from "../push.ts";
import { deviceName } from "../auth.ts";
import { checkText, REFUSED } from "../rules.ts";
import { settings } from "../settings.ts";
import { DAY, HOUR, fmt, fullDate, plural, shortDate, url } from "../util.ts";
import { symbol } from "../icons.ts";
import { avatar, chosenSymbol, field, layout, pager, problem, select, symbolPicker, topicRows, userLink, when } from "../views/layout.ts";
import { adminPage } from "./admin.ts";
import { mustMayChange, mustMayGive } from "../admin-rights.ts";
import { crumbs, postOr404, topicOr404 } from "./forums.ts";

/* ---------- Lists ---------- */

const LISTS = [["/new", "New"], ["/unanswered", "Unanswered"], ["/highlights", "Highlights"]];
export const listTabs = (c: Ctx) => html`<nav class="tabs" aria-label="Lists of topics">${LISTS.map(([h, l]) => html`<a href="${h}"${c.path === h && raw(' aria-current="page"')}>${tr(l)}</a>`)}</nav>`;

get("/unanswered", (c) => {
  const where = `${F.wantedTopics(c.access)} AND ${FORUMS_ONLY} AND t.reply_count = 0 AND t.locked = 0 AND t.solution_id IS NULL`;
  const total: number = db.value(`SELECT COUNT(*) FROM topics t WHERE ${where}`);
  const list = F.topicList(c.access, where, "t.id DESC", config.topicsPerPage, (c.page - 1) * config.topicsPerPage);
  return c.html(layout(c, { title: tr("Unanswered topics"), body: html`<h1>Unanswered topics</h1>${listTabs(c)}<p>Nobody has replied here yet. Maybe you can help.</p>
    <h2 class="sr">Topics</h2>${topicRows(list, tr("Every topic has a reply."), true)}${pager(c, c.page, Math.ceil(total / config.topicsPerPage))}` }));
});
const SPANS: [number, string][] = [[7, "This week"], [30, "This month"], [365, "This year"]];
get("/highlights", (c) => {
  const days = SPANS.find(([d]) => String(d) === c.q("days"))?.[0] ?? 7;
  return c.html(layout(c, { title: tr("Highlights"), body: html`<h1>Highlights</h1>${listTabs(c)}
    <nav class="labels" aria-label="Period">${SPANS.map(([d, l]) => html`<a href="?days=${d}"${d === days && raw(' aria-current="true"')}><span class="tag">${tr(l)}</span></a>`)}</nav>
    <h2 class="sr">Topics</h2>${topicRows(F.highlights(c.access, days, 20), tr("It was quiet. Nothing stood out in this period."), true)}
    <p class="hint">Sorted by how many different people wrote or reacted. Views and the number of posts don't count.</p>` }));
});

/* ---------- Following and muting ---------- */

const WORDS: Record<C.Kind, [follow: string, mute: string]> = {
  forum: ["Hear about every new topic", "Leave it out of my lists"],
  label: ["Hear about new topics with this label", "Leave them out of my lists"],
  member: ["Hear about every new topic", "Leave out their topics and replies"],
};
/** A small menu to follow or mute something. */
export function watchMenu(c: Ctx, kind: C.Kind, ref: number, name: string): Raw {
  if (!c.user || (kind === "member" && ref === c.user.id)) return html``;
  const now = C.watching(c.user.id, kind, ref);
  const item = (level: number, label: string) => html`<button class="plain" name="level" value="${level}"${now === level && raw(' aria-current="true"')}>${tr(label)}</button>`;
  return html`<details class="menu"><summary class="btn quiet"><span class="sr">${name}: </span>${now > 0 ? tr("Following") : now < 0 ? tr("Muted") : tr("Follow")}</summary><div><form method="post" action="/watch">
    <input type="hidden" name="kind" value="${kind}"><input type="hidden" name="ref" value="${ref}"><input type="hidden" name="back" value="${c.path + c.url.search}">
    ${item(1, WORDS[kind][0])}${item(-1, WORDS[kind][1])}${now !== 0 && item(0, tr("Back to normal"))}</form></div></details>`;
}
function watchName(c: Ctx, kind: C.Kind, ref: number): { name: string; link: string } | undefined {
  if (kind === "forum") return c.access.can("view", ref) ? { name: c.access.nodes.get(ref)!.title, link: url("forum", ref, c.access.nodes.get(ref)!.title) } : undefined;
  const r = kind === "label" ? db.get("SELECT name FROM labels WHERE id = ?", ref) : db.get("SELECT username name FROM users WHERE id = ? AND deleted_at IS NULL", ref);
  return r && { name: r.name, link: kind === "member" ? url("member", ref, r.name) : "" };
}
post("/watch", async (c) => {
  const u = c.need(), f = await c.form();
  const kind = f.str("kind") as C.Kind, ref = f.int("ref"), level = Math.sign(f.int("level"));
  const what = C.KINDS.includes(kind) && !(kind === "member" && ref === u.id) ? watchName(c, kind, ref) : undefined;
  if (!what && level) throw notFound("There is nothing here to follow.");
  if (C.KINDS.includes(kind)) C.watch(u.id, kind, ref, level);
  return c.redirect(safePath(f.str("back", 1000)), level > 0 ? tr`You're following “${what!.name}” and will hear about new topics.` : level < 0 ? tr`“${what!.name}” is muted. Topics you follow still appear.` : "Back to normal.");
});
get("/following", (c) => {
  const u = c.need();
  const all = db.all("SELECT * FROM watches WHERE user_id = ? ORDER BY kind, ref", u.id).map((w): Row => ({ ...w, what: watchName(c, w.kind, w.ref) })).filter((w) => w.what);
  const topics = F.topicList(c.access, `${F.visibleTopics(c.access)} AND EXISTS (SELECT 1 FROM follows f WHERE f.topic_id = t.id AND f.user_id = ${Number(u.id)})`, "t.last_post_id DESC", config.topicsPerPage, (c.page - 1) * config.topicsPerPage);
  const total: number = db.value(`SELECT COUNT(*) FROM topics t JOIN follows f ON f.topic_id = t.id AND f.user_id = ? WHERE ${F.visibleTopics(c.access)}`, u.id);
  const NAME: Record<string, string> = { forum: "Forum", label: "Label", member: "Member" };
  return c.html(layout(c, { title: tr("Following"), body: html`<h1>Following</h1>
    ${([[1, tr("You hear about new topics")], [-1, tr("Muted")]] as const).map(([level, title]) => { const list = all.filter((w) => w.level === level); return list.length > 0 && html`<h2>${title}</h2><ul class="people one panel">${list.map((w) => html`<li><p>${w.what.link ? html`<a href="${w.what.link}"><b>${w.what.name}</b></a>` : html`<b>${w.what.name}</b>`}<span>${NAME[w.kind]}</span></p>
      <form method="post" action="/watch" class="push"><input type="hidden" name="kind" value="${w.kind}"><input type="hidden" name="ref" value="${w.ref}"><input type="hidden" name="back" value="/following"><button class="btn quiet small" name="level" value="0" aria-label="Stop for ${w.what.name}">Stop</button></form></li>`)}</ul>`; })}
    ${!all.length && html`<p>You can follow or mute forums, labels and members on their pages.</p>`}
    <h2>Topics you follow</h2>${topicRows(topics, tr("None yet. You follow a topic automatically when you write in it."), true)}${pager(c, c.page, Math.ceil(total / config.topicsPerPage))}` }));
});

/* ---------- Bookmarks ---------- */

const REMIND: [string, string, number][] = [["", "No reminder", 0], ["3h", "In 3 hours", 3 * HOUR], ["1d", "Tomorrow", DAY], ["3d", "In 3 days", 3 * DAY], ["7d", "In a week", 7 * DAY], ["30d", "In a month", 30 * DAY]];
get("/post/:id/bookmark", (c) => {
  const u = c.need(), { p, t } = postOr404(c), b = C.bookmarkOf(u.id, p.id);
  return c.html(layout(c, { title: tr("Bookmark"), narrow: true, crumbs: [...crumbs(c, c.access.nodes.get(t.forum_id)), [url("topic", t.id, t.title), t.title]], body: html`<h1>${b ? tr("Your bookmark") : tr("Bookmark this post")}</h1>
    <form method="post" class="panel form"><blockquote>${p.body.slice(0, 200)}${p.body.length > 200 && "…"}</blockquote>${field({ label: tr("Note"), name: "note", value: b?.note, hint: tr("Only you can see this. You can leave it empty."), attrs: 'maxlength="200"' })}
      ${b?.remind_at && html`<p>Reminder set for ${fullDate(b.remind_at)}.</p>`}
      ${select(tr("Remind me"), "remind", [...(b?.remind_at ? [["keep", tr("As before")] as [string, string]] : []), ...REMIND.map(([v, l]): [string, string] => [v, tr(l)])], b?.remind_at ? "keep" : "")}
      <div class="row"><button class="btn">Save bookmark</button><a class="btn quiet" href="/post/${p.id}">Cancel</a></div></form>
    ${b && html`<form method="post" action="/post/${p.id}/bookmark/delete"><button class="btn danger">Delete bookmark</button></form>`}` }));
});
post("/post/:id/bookmark", async (c) => {
  const u = c.need(), { p } = postOr404(c), f = await c.form(), choice = f.str("remind");
  const span = REMIND.find(([v]) => v === choice)?.[2] ?? 0;
  C.bookmark(u.id, p.id, f.str("note"), choice === "keep" ? C.bookmarkOf(u.id, p.id)?.remind_at ?? null : span ? Date.now() + span : null);
  return c.redirect(`/post/${p.id}`, span ? "Bookmarked. We'll remind you." : "Bookmarked. You'll find it in the menu under your picture.");
});
post("/post/:id/bookmark/delete", (c) => {
  db.run("DELETE FROM bookmarks WHERE user_id = ? AND post_id = ?", c.need().id, c.id);
  return c.redirect("/bookmarks", "Bookmark deleted.");
});
get("/bookmarks", (c) => {
  const u = c.need();
  const from = `FROM bookmarks b JOIN posts p ON p.id = b.post_id JOIN topics t ON t.id = p.topic_id JOIN users a ON a.id = p.user_id WHERE b.user_id = ? AND p.deleted_at IS NULL AND ${F.visibleTopics(c.access)}`;
  const total: number = db.value(`SELECT COUNT(*) ${from}`, u.id);
  const list = db.all(`SELECT b.*, p.body, t.title, a.username ${from} ORDER BY b.created_at DESC LIMIT 30 OFFSET ?`, u.id, (c.page - 1) * 30);
  return c.html(layout(c, { title: tr("Bookmarks"), body: html`<h1>Bookmarks</h1>${list.length ? html`<ul class="hits panel">${list.map((b) => html`<li><h2 class="h3"><a href="/post/${b.post_id}">${b.title}</a></h2>${b.note && html`<p><b>${b.note}</b></p>`}
    <p>${b.username}: ${b.body.slice(0, 200)}${b.body.length > 200 && "…"}</p><p class="hint">Saved ${when(b.created_at)}${b.remind_at && html`, reminder on ${fullDate(b.remind_at)}`}. <a href="/post/${b.post_id}/bookmark">Change<span class="sr"> (${b.title})</span></a></p></li>`)}</ul>`
    : html`<p class="empty panel">No bookmarks yet. Choose “Bookmark” below a post to keep it here.</p>`}${pager(c, c.page, Math.ceil(total / 30))}` }));
});

/* ---------- Groups ---------- */

export const peopleTabs = (c: Ctx) => db.get("SELECT 1 FROM groups WHERE joining <> 'closed'") || (c.user && C.groupsOf(c.user.id).length)
  ? html`<nav class="tabs" aria-label="Members and groups">${[["/members", tr("Members")], ["/groups", tr("Groups")]].map(([h, l]) => html`<a href="${h}"${c.path === h && raw(' aria-current="page"')}>${l}</a>`)}</nav>` : html``;
get("/groups", (c) => {
  const mine = new Map((c.user ? C.groupsOf(c.user.id) : []).map((g) => [g.id, g]));
  const list = db.all(`SELECT g.*, (SELECT COUNT(*) FROM user_groups x WHERE x.group_id = g.id) n FROM groups g WHERE g.is_staff = 0 AND g.areas = '' AND g.builtin = 0 AND (g.joining <> 'closed' OR g.id IN ${idList([...mine.keys()])}) ORDER BY g.name`);
  const asked = new Set(c.user ? db.all("SELECT group_id FROM group_requests WHERE user_id = ?", c.user.id).map((r) => r.group_id) : []);
  return c.html(layout(c, { title: tr("Groups"), body: html`<h1>Groups</h1>${peopleTabs(c)}
    ${list.length ? list.map((g) => html`<section class="panel form"><h2>${g.name}</h2>${g.description && html`<p>${g.description}</p>`}<p class="hint">${plural(g.n, "member", "members")}.${g.joining === "auto" && tr` You get in automatically with: ${C.ruleText(g)}.`}</p>
      ${mine.has(g.id) ? html`<div class="row"><span class="tag good">You are a member</span>${!mine.get(g.id)!.auto && html`<form method="post" action="/groups/${g.id}/leave" data-confirm="Leave “${g.name}”?"><button class="btn quiet small">Leave</button></form>`}</div>`
      : !c.user || g.joining === "auto" || g.joining === "closed" ? "" : asked.has(g.id) ? html`<div class="row"><span class="tag">You asked to join</span><form method="post" action="/groups/${g.id}/leave"><button class="btn quiet small">Take back</button></form></div>`
      : html`<form method="post" action="/groups/${g.id}/join">${g.joining === "request" && field({ label: tr("Why would you like to join?"), name: "text", id: `why-${g.id}`, attrs: 'required maxlength="300"' })}<button class="btn">${g.joining === "request" ? tr("Ask to join") : tr("Join")}</button></form>`}</section>`)
    : html`<p class="empty panel">There are no groups to join.</p>`}` }));
});
post("/groups/:id/join", async (c) => {
  const u = c.needConfirmed(), g = db.get("SELECT * FROM groups WHERE id = ? AND is_staff = 0 AND areas = '' AND builtin = 0 AND joining IN ('open', 'request')", c.id);
  if (!g) throw notFound("You can't join this group.");
  if (g.joining === "open") { C.joinGroup(u.id, g.id); return c.redirect("/groups", tr`Welcome to “${g.name}”.`); }
  const text = (await c.form()).str("text", 300);
  if (!text) throw new HttpError(422, "Write a sentence about why you would like to join.");
  if (checkText(text) === "refuse") throw new HttpError(422, REFUSED);
  if (db.get("SELECT 1 FROM user_groups WHERE user_id = ? AND group_id = ?", u.id, g.id)) return c.redirect("/groups");
  if (db.run("INSERT OR IGNORE INTO group_requests VALUES (?, ?, ?, ?)", u.id, g.id, text, Date.now()).changes) {
    for (const a of db.all("SELECT u.id FROM users u JOIN groups g ON g.id = u.group_id WHERE (g.is_admin = 1 OR ',' || g.areas || ',' LIKE '%,members,%') AND u.deleted_at IS NULL")) C.alert(a.id, () => tr`${u.username} would like to join “${g.name}”`, `/admin/groups/${g.id}`);
  }
  return c.redirect("/groups", "Thanks. You'll hear from us once somebody has decided.");
});
post("/groups/:id/leave", (c) => {
  const u = c.need();
  db.run("DELETE FROM group_requests WHERE user_id = ? AND group_id = ?", u.id, c.id);
  db.run("DELETE FROM user_groups WHERE user_id = ? AND group_id = ? AND auto = 0", u.id, c.id);
  return c.redirect("/groups", "Done.");
});

const JOINING: [string, string][] = [["closed", "Only administrators add members"], ["request", "Members can ask to join"], ["open", "Everyone can join"], ["auto", "Automatically, by the rules below"]];
const groupOr404 = (c: Ctx) => { c.needAdmin(); const g = db.get("SELECT *, (is_staff OR areas <> '') is_staff FROM groups WHERE id = ?", c.id); if (!g || g.builtin) throw notFound("This group doesn't exist or can't be changed."); return g; };
get("/admin/groups/:id", (c) => {
  const g = groupOr404(c);
  const total: number = db.value("SELECT COUNT(*) FROM user_groups WHERE group_id = ?", g.id);
  const list = db.all("SELECT u.id, u.username, u.avatar_at, x.auto, x.created_at FROM user_groups x JOIN users u ON u.id = x.user_id WHERE x.group_id = ? ORDER BY u.username_key LIMIT 50 OFFSET ?", g.id, (c.page - 1) * 50);
  const wishes = db.all("SELECT r.*, u.username FROM group_requests r JOIN users u ON u.id = r.user_id WHERE r.group_id = ? ORDER BY r.created_at LIMIT 100", g.id);
  const act = (userId: number, action: string, label: string, name: string) => html`<form method="post" action="/admin/groups/${g.id}/members"><input type="hidden" name="user" value="${userId}"><button class="btn quiet small" name="action" value="${action}">${label}<span class="sr"> ${name}</span></button></form>`;
  return c.html(adminPage(c, g.name, html`<p><a href="/admin/groups">All groups</a> · <a href="/admin/groups/${g.id}/rights">Permissions of this group</a></p>
    ${wishes.length > 0 && html`<h3>Would like to join</h3><ul class="people one panel">${wishes.map((r) => html`<li><p>${userLink(r.user_id, r.username)}<span>${r.text} (${when(r.created_at)})</span></p><div class="row push">${act(r.user_id, "add", tr("Accept"), r.username)}${act(r.user_id, "decline", tr("Decline"), r.username)}</div></li>`)}</ul><br>`}
    <form method="post" class="panel form">${field({ label: tr("Name"), name: "name", value: g.name, attrs: 'required maxlength="40"' })}
      ${g.is_staff ? html`<p>This is a team group. It is a member's main group and is set under “Members”.</p>` : html`${field({ label: tr("Description"), name: "description", value: g.description, hint: tr("Shown on the page about groups."), attrs: 'maxlength="300"' })}${select(tr("Joining"), "joining", trPairs(JOINING), g.joining)}
      <fieldset><legend>Rules for automatic membership</legend><div class="inline">${field({ label: tr("Posts"), name: "posts", type: "number", value: g.need_posts, attrs: 'min="0" max="1000000"' })}${field({ label: tr("Days as a member"), name: "days", type: "number", value: g.need_days, attrs: 'min="0" max="10000"' })}${field({ label: tr("Different people who reacted"), name: "reactions", type: "number", value: g.need_reactions, attrs: 'min="0" max="100000"' })}</div><small>All of them have to be met. Everyone can read the rules. Who no longer meets them leaves the group.</small></fieldset>`}
      <button class="btn">Save group</button></form>
    ${!g.is_staff && html`<p class="hint">Members keep their main group, and this one adds its rights. Groups that people enter on their own, openly or automatically, never give the right to moderate.</p>
    <h3>Members (${fmt(total)})</h3><form method="post" action="/admin/groups/${g.id}/members" class="panel form inline">${field({ label: tr("Name of a member"), name: "name", id: "f-member", attrs: 'required maxlength="40"' })}<button class="btn" name="action" value="add">Add</button></form>
    ${list.length > 0 && html`<ul class="people one panel">${list.map((u) => html`<li>${avatar(u as any, "s")}<p>${userLink(u.id, u.username)}<span>Since ${shortDate(u.created_at)}${u.auto && tr(", automatically")}</span></p><div class="push">${act(u.id, "remove", tr("Remove"), u.username)}</div></li>`)}</ul>`}${pager(c, c.page, Math.ceil(total / 50))}`}`));
});
post("/admin/groups/:id", async (c) => {
  const g = groupOr404(c), f = await c.form(), name = f.str("name", 40);
  mustMayGive(c.access, g);
  if (!name) throw new HttpError(422, "Enter a name.");
  const at = (k: string, max: number) => Math.min(Math.max(0, f.int(k)), max);
  const joining = !g.is_staff && JOINING.some(([v]) => v === f.str("joining")) ? f.str("joining") : "closed";
  const need = [at("posts", 1e6), at("days", 10_000), at("reactions", 100_000)];
  if (joining === "auto" && !need.some(Boolean)) throw new HttpError(422, "Set at least one rule, or everybody would be in the group.");
  db.run("UPDATE groups SET name = ?, description = ?, joining = ?, need_posts = ?, need_days = ?, need_reactions = ? WHERE id = ?", name, f.str("description", 300), joining, ...need as [number, number, number], g.id);
  if (joining !== "request") db.run("DELETE FROM group_requests WHERE group_id = ?", g.id);
  if (joining === "auto") C.promote();
  F.logAction(c.user!.id, "Group changed", name, `/admin/groups/${g.id}`);
  return c.redirect(`/admin/groups/${g.id}`, "Saved.");
});
post("/admin/groups/:id/members", async (c) => {
  const g = groupOr404(c), f = await c.form(), action = f.str("action"), here = `/admin/groups/${g.id}`;
  mustMayGive(c.access, g);
  if (g.is_staff) throw forbidden("Team groups are given under “Members”.");
  const u = f.has("user") ? db.get("SELECT * FROM users WHERE id = ? AND deleted_at IS NULL", f.int("user")) : F.lookupUser(f.str("name", 60));
  if (!u) throw new HttpError(422, "There is no member with this name.");
  mustMayChange(c.access, u);
  if (action === "add") { C.joinGroup(u.id, g.id); C.alert(u.id, () => tr`You are now in the group “${g.name}”`, "/groups"); }
  else if (action === "remove") C.leaveGroup(u.id, g.id);
  else if (action === "decline") { if (db.run("DELETE FROM group_requests WHERE user_id = ? AND group_id = ?", u.id, g.id).changes) C.alert(u.id, () => tr`Your request to join “${g.name}” was declined`, "/groups"); }
  else throw new HttpError(400, "Unknown action.");
  const username = db.value("SELECT username FROM users WHERE id = ?", u.id);
  F.logAction(c.user!.id, `Group ${{ add: "joined", remove: "left", decline: "request declined" }[action]}: ${g.name}`, username, url("member", u.id, username));
  return c.redirect(here, "Done.");
});

/* ---------- Invitations ---------- */

const mayInvite = (c: Ctx) => { const u = c.need(); if (!C.mayInvite(c.access)) throw forbidden("You can't invite anyone at the moment."); return u; };
const invitesPage = (c: Ctx, error = "") => {
  const u = mayInvite(c), list = C.invitesOf(u.id);
  const groups = c.access.isAdmin ? db.all("SELECT id, name FROM groups WHERE is_staff = 0 AND areas = '' AND builtin = 0 ORDER BY name") : [];
  return layout(c, { title: tr("Invitations"), narrow: true, body: html`<h1>Invitations</h1><p>Create a link and send it to someone you know. ${c.access.isStaff ? "" : tr("Each link works once.")} The team can see who invited whom.</p>${problem(error)}
    ${settings().registration === "0" && html`<p class="note bad">Sign-up is closed at the moment, so nobody can use an invitation.</p>`}
    <form method="post" action="/invites" class="panel form">${field({ label: tr("For whom"), name: "note", hint: tr("Only for you, to keep track."), attrs: 'maxlength="80"' })}${select(tr("Valid for"), "days", [[7, plural(7, "day", "days")], [30, plural(30, "day", "days")], ...(c.access.isStaff ? [[365, tr("A year")] as [number, string]] : [])], 7)}
      ${c.access.isStaff && field({ label: tr("How many people can use it"), name: "uses", type: "number", value: 1, attrs: 'min="1" max="1000"' })}${groups.length > 0 && select(tr("Puts them in the group"), "group", [["", tr("None")], ...groups.map((g): [number, string] => [g.id, g.name])], "")}<button class="btn">Create invitation</button></form>
    ${list.map((i) => html`<article class="panel form"><h2>${i.note || tr("Invitation")}</h2>${C.isOpen(i) ? html`<div class="field"><label for="i-${i.id}">Link</label><input id="i-${i.id}" readonly value="${config.siteUrl}/invite/${i.token}"></div>` : html`<p><span class="tag">${i.uses >= i.max_uses ? tr("Used") : tr("Expired")}</span></p>`}
      <p class="hint">Used ${fmt(i.uses)} of ${plural(i.max_uses, "time", "times")}, valid until ${shortDate(i.expires_at)}.${i.group_name && tr` Group: ${i.group_name}.`}</p><form method="post" action="/invites/${i.id}/delete"><button class="btn quiet small">${C.isOpen(i) ? tr("Withdraw") : tr("Delete")}</button></form></article>`)}` });
};
get("/invites", (c) => c.html(invitesPage(c)));
post("/invites", async (c) => {
  mayInvite(c);
  const f = await c.form();
  const group = db.value("SELECT id FROM groups WHERE id = ? AND is_staff = 0 AND areas = '' AND builtin = 0", f.int("group")) ?? null;
  const error = C.createInvite(c.access, { note: f.str("note", 80), uses: Math.min(Math.max(1, f.int("uses")), 1000), days: Math.min(Math.max(1, f.int("days")), c.access.isStaff ? 365 : 30), groupId: group });
  return error ? c.html(invitesPage(c, error), 422) : c.redirect("/invites", "Here is your link.");
});
post("/invites/:id/delete", (c) => { db.run("DELETE FROM invites WHERE id = ? AND user_id = ?", c.id, c.need().id); return c.redirect("/invites", "Done."); });

/* ---------- First steps ---------- */

export function welcome(c: Ctx): Raw {
  const u = c.user, s = settings();
  if (!u || u.welcomed || c.access.isAdmin) return html``;
  const intro = Number(s.introForum), node = c.access.nodes.get(intro);
  return html`<section class="panel form welcome"><h2>Welcome, ${u.username}!</h2>${s.welcomeText && html`<p class="pre">${tr(s.welcomeText)}</p>`}
    <ul class="checks">${node && c.access.can("topic", intro) && html`<li><a href="/new-topic?forum=${intro}">Say hello</a> in “${node.title}”</li>`}<li><a href="/account">Add a picture and a few words about yourself</a></li>
      <li>Open a forum and choose “Follow” to hear about new topics</li><li>See <a href="/highlights">what others are talking about</a></li></ul>
    <form method="post" action="/welcome/close"><button class="btn quiet small">Got it</button></form></section>`;
}
post("/welcome/close", (c) => { db.run("UPDATE users SET welcomed = 1 WHERE id = ?", c.need().id); return c.redirect("/"); });
/** So that others are kind to people who are new here. */
export const isNewcomer = (u: Row) => !u.is_staff && (u.joined_at ?? u.created_at) > Date.now() - 30 * DAY && u.post_count < 10;

/* ---------- Voting for ideas ---------- */

post("/topic/:id/support", async (c) => {
  const u = c.need(), t = topicOr404(c, c.id);
  if (!c.access.nodes.get(t.forum_id)?.voting || t.deleted_at || t.locked || !c.access.can("reply", t.forum_id) || !c.access.fine("vote", t.forum_id)) throw forbidden("You can't vote on this topic.");
  const f = await c.form(), on = f.str("on") === "1";
  F.voteTopic(u.id, t.id, on);
  return c.redirect(url("topic", t.id, t.title), on ? "Your vote counts." : "Your vote was taken back.");
});
export function support(c: Ctx, t: Row): Raw {
  if (!c.access.nodes.get(t.forum_id)?.voting) return html``;
  const mine = !!c.user && F.hasVoted(c.user.id, t.id), can = !!c.user && !t.locked && !t.deleted_at && c.access.can("reply", t.forum_id) && c.access.fine("vote", t.forum_id);
  return html`<div class="panel support"><p><b>${fmt(t.vote_count)}</b> ${counted(t.vote_count, "person wants this", "people want this")}</p>${can ? html`<form method="post" action="/topic/${t.id}/support"><button class="btn${mine ? " quiet" : ""}" name="on" value="${mine ? 0 : 1}">${mine ? tr("Take back my vote") : tr("I want this, too")}</button></form>` : !c.user && !t.locked && html`<p><a href="/login?next=${encodeURIComponent(c.path)}">Log in to vote</a></p>`}</div>`;
}

/* ---------- Badges, ranks and profile fields ---------- */

const badgeForm = (b: Row) => html`<form method="post" action="/admin/badges" class="panel form">${b.id && html`<input type="hidden" name="id" value="${b.id}">`}<h2>${b.id ? tr("Change badge") : tr("New badge")}</h2>
  ${field({ label: tr("Name"), name: "title", value: b.title, attrs: 'required maxlength="40"' })}${field({ label: tr("What it is for"), name: "description", value: b.description, attrs: 'maxlength="150"' })}${symbolPicker(b.icon ?? "medal")}
  <div class="inline">${select(tr("Given"), "rule", [["", tr("By the team")], ...Object.entries(C.RULES).map(([k, r]): [string, string] => [k, tr`Automatically: ${tr(r.label)}`])], b.rule ?? "")}${field({ label: tr("From how many"), name: "amount", type: "number", value: b.amount || 1, attrs: 'min="1" max="1000000"' })}</div><button class="btn">Save badge</button></form>`;
get("/admin/badges", (c) => {
  c.needAdmin();
  const list = db.all("SELECT b.*, (SELECT COUNT(*) FROM user_badges x WHERE x.badge_id = b.id) n FROM badges b ORDER BY b.rule, b.amount, b.id");
  const edit = list.find((b) => String(b.id) === c.q("edit"));
  return c.html(adminPage(c, tr("Badges"), html`<p>Badges appear on profiles. Automatic ones are given within a few minutes and stay.</p>
    ${list.length > 0 && html`<div class="panel scroll"><table><thead><tr><th>Badge</th><th>Given</th><th>Members</th><th><span class="sr">Actions</span></th></tr></thead><tbody>${list.map((b) => html`<tr><td class="with-icon">${symbol(b.icon)} <a href="?edit=${b.id}">${tr(b.title)}</a></td><td>${b.rule ? `${tr(C.RULES[b.rule].label)}: ${fmt(b.amount)}` : tr("By the team")}</td><td>${fmt(b.n)}</td>
      <td><form method="post" action="/admin/badges/${b.id}/delete" data-confirm="Delete “${tr(b.title)}”? Everyone loses it."><button class="btn quiet small">Delete<span class="sr"> ${tr(b.title)}</span></button></form></td></tr>`)}</tbody></table></div>`}
    ${badgeForm(edit ?? {})}
    <form method="post" action="/admin/ranks" class="panel form"><h2>Ranks</h2><div class="field"><label for="f-ranks">Number of posts and title, one per line</label><textarea id="f-ranks" name="ranks" rows="5" aria-describedby="h-ranks">${"\n"}${C.ranks().map((r) => `${r.posts} ${r.title}`).join("\n")}</textarea>
      <small id="h-ranks">For example: 100 Regular guest. Shown below the name of everyone who hasn't chosen a title. Leave empty for no ranks.</small></div><button class="btn">Save ranks</button></form>`));
});
post("/admin/badges", async (c) => {
  c.needAdmin();
  const f = await c.form(), title = f.str("title", 40), icon = chosenSymbol(f.str("icon", 16), db.value("SELECT icon FROM badges WHERE id = ?", f.int("id")) ?? "") || "medal", rule = Object.hasOwn(C.RULES, f.str("rule")) ? f.str("rule") : "";
  if (!title) throw new HttpError(422, "A badge needs a name.");
  const v = [title, f.str("description", 150), icon, rule, rule ? Math.min(Math.max(1, f.int("amount")), 1e6) : 0] as const;
  if (f.int("id")) db.run("UPDATE badges SET title = ?, description = ?, icon = ?, rule = ?, amount = ? WHERE id = ?", ...v, f.int("id"));
  else db.run("INSERT INTO badges (title, description, icon, rule, amount) VALUES (?, ?, ?, ?, ?)", ...v);
  return c.redirect("/admin/badges", tr`Badge “${title}” saved.`);
});
post("/admin/badges/:id/delete", (c) => { c.needAdmin(); db.run("DELETE FROM badges WHERE id = ?", c.id); return c.redirect("/admin/badges", "Badge deleted."); });
post("/admin/ranks", async (c) => {
  c.needAdmin();
  const rows = (await c.form()).text("ranks").split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 50).map((l) => /^(\d{1,7})[\s:,-]+(.{1,40})$/.exec(l) ?? l);
  const wrong = rows.find((r) => typeof r === "string");
  if (wrong) throw new HttpError(422, tr`“${String(wrong).slice(0, 60)}” should be a number of posts and a title of up to 40 characters.`);
  db.tx(() => { db.run("DELETE FROM ranks"); for (const r of rows as RegExpExecArray[]) db.run("INSERT OR REPLACE INTO ranks VALUES (?, ?)", Number(r[1]), r[2].trim()); });
  return c.redirect("/admin/badges", "Ranks saved.");
});
post("/member/:id/badge", async (c) => {
  const me = c.needStaff(), f = await c.form(), u = db.get("SELECT * FROM users WHERE id = ? AND deleted_at IS NULL", c.id), b = db.get("SELECT * FROM badges WHERE id = ?", f.int("badge"));
  if (!u || !b) throw notFound("Choose a badge.");
  const here = url("member", u.id, u.username);
  if (f.str("action") === "remove") { db.run("DELETE FROM user_badges WHERE user_id = ? AND badge_id = ?", u.id, b.id); F.logAction(me.id, `Badge taken away: ${b.title}`, u.username, here); return c.redirect(here, "Badge removed."); }
  if (!C.giveBadge(u.id, b, f.str("reason", 150))) return c.redirect(here, tr`${u.username} already has this badge.`);
  F.logAction(me.id, `Badge given: ${b.title}`, u.username, here);
  return c.redirect(here, "Badge given.");
});
export function badgeView(c: Ctx, u: Row): Raw {
  const list = C.badgesOf(u.id), rest = c.access.isStaff ? db.all("SELECT * FROM badges ORDER BY title").filter((b) => !list.some((x) => x.id === b.id)) : [];
  if (!list.length && !rest.length) return html``;
  return html`<section><h2>Badges</h2>${list.length > 0 && html`<ul class="badges">${list.map((b) => html`<li class="panel"><span class="sign-f" aria-hidden="true">${symbol(b.icon)}</span><p><b>${tr(b.title)}</b><span>${b.reason || tr(b.description)}</span><small>${shortDate(b.created_at)}</small></p>
      ${c.access.isStaff && html`<form method="post" action="/member/${u.id}/badge"><input type="hidden" name="badge" value="${b.id}"><button class="act" name="action" value="remove">Remove<span class="sr"> ${tr(b.title)}</span></button></form>`}</li>`)}</ul>`}
    ${rest.length > 0 && html`<details class="give"><summary>Give a badge</summary><form method="post" action="/member/${u.id}/badge" class="panel form inline">${select(tr("Badge"), "badge", rest.map((b): [number, string] => [b.id, tr(b.title)]), "")}${field({ label: tr("Reason, public"), name: "reason", id: "f-badge-reason", attrs: 'maxlength="150"' })}<button class="btn">Give</button></form></details>`}</section>`;
}

const KINDS: [string, string][] = [["text", "One line"], ["long", "Several lines"], ["link", "Link"], ["choice", "One of several answers"]];
const AUDIENCE: [string, string][] = [["all", "Everyone"], ["members", "Members"], ["staff", "The member and the team"]];
get("/admin/fields", (c) => {
  c.needAdmin();
  const list = C.fields(), e = list.find((f) => String(f.id) === c.q("edit")) ?? {} as Row;
  return c.html(adminPage(c, tr("Profile fields"), html`<p>Things members can say about themselves, for example “My workshop”. All of them are voluntary. Only ask for what your community needs.</p>
    ${list.length > 0 && html`<div class="panel scroll"><table><thead><tr><th>Field</th><th>Kind</th><th>Who sees it</th><th>Next to posts</th><th><span class="sr">Actions</span></th></tr></thead><tbody>${list.map((f) => html`<tr><td><a href="?edit=${f.id}">${f.title}</a></td><td>${KINDS.find(([k]) => k === f.kind)![1]}</td><td>${AUDIENCE.find(([k]) => k === f.audience)![1]}</td><td>${f.in_posts ? tr("Yes") : tr("No")}</td>
      <td><form method="post" action="/admin/fields/${f.id}/delete" data-confirm="Delete “${f.title}” and everything members wrote there?"><button class="btn quiet small">Delete<span class="sr"> ${f.title}</span></button></form></td></tr>`)}</tbody></table></div>`}
    <form method="post" class="panel form">${e.id && html`<input type="hidden" name="id" value="${e.id}">`}<h2>${e.id ? tr("Change field") : tr("New field")}</h2>${field({ label: tr("Name"), name: "title", value: e.title, attrs: 'required maxlength="40"' })}${field({ label: tr("Hint"), name: "hint", value: e.hint, attrs: 'maxlength="150"' })}
      ${select(tr("Kind"), "kind", trPairs(KINDS), e.kind ?? "text")}<div class="field"><label for="f-choices">Answers to choose from, one per line</label><textarea id="f-choices" name="choices" rows="3" maxlength="2000">${"\n"}${e.choices ?? ""}</textarea></div>
      ${select(tr("Who sees it"), "audience", trPairs(AUDIENCE), e.audience ?? "members")}<label class="check"><input type="checkbox" name="in_posts"${e.in_posts && raw(" checked")}> Also show it next to posts</label>${field({ label: tr("Order"), name: "position", type: "number", value: e.position ?? 0 })}<button class="btn">Save field</button></form>`));
});
post("/admin/fields", async (c) => {
  c.needAdmin();
  const f = await c.form(), title = f.str("title", 40), kind = f.str("kind"), audience = f.str("audience");
  const choices = kind === "choice" ? [...new Set(f.text("choices").split("\n").map((x) => x.trim().slice(0, 80)).filter(Boolean))].slice(0, 50) : [];
  if (!title || !KINDS.some(([k]) => k === kind) || !AUDIENCE.some(([k]) => k === audience)) throw new HttpError(422, "Enter a name and choose a kind.");
  if (kind === "choice" && choices.length < 2) throw new HttpError(422, "Enter at least two answers to choose from.");
  const v = [title, f.str("hint", 150), kind, choices.join("\n"), audience, f.has("in_posts") && kind !== "long" ? 1 : 0, f.int("position")] as const;
  if (f.int("id")) db.run("UPDATE profile_fields SET title = ?, hint = ?, kind = ?, choices = ?, audience = ?, in_posts = ?, position = ? WHERE id = ?", ...v, f.int("id"));
  else db.run("INSERT INTO profile_fields (title, hint, kind, choices, audience, in_posts, position) VALUES (?, ?, ?, ?, ?, ?, ?)", ...v);
  return c.redirect("/admin/fields", tr`“${title}” saved.`);
});
post("/admin/fields/:id/delete", (c) => { c.needAdmin(); db.run("DELETE FROM profile_fields WHERE id = ?", c.id); return c.redirect("/admin/fields", "Field deleted."); });
export const fieldValue = (f: Row) => {
  // The kind may have been changed since, so a link is checked again before it becomes one.
  if (f.kind !== "link" || C.checkValue(f, f.value)) return html`<span class="pre">${f.value}</span>`;
  return html`<a href="${f.value}" rel="nofollow ugc noopener">${f.value.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "").slice(0, 60)}</a>`;
};

/* ---------- Live updates and messages from the browser ---------- */

get("/api/live", (c) => {
  const u = c.need(), topic = Number(c.q("topic")) || 0;
  if (topic) topicOr404(c, topic);
  return { status: 200, headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no" }, body: "", stream: (res) => connect(res, u.id, topic) };
});
post("/api/position", async (c) => {
  const u = c.need(), f = await c.form();
  db.run("UPDATE topic_reads SET position_id = ?1 WHERE user_id = ?2 AND topic_id = (SELECT topic_id FROM posts WHERE id = ?1)", f.int("post"), u.id);
  return c.json({ ok: true });
});
get("/sw.js", () => ({ status: 200, headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache" }, body: SW.replace("Something new on the forum", JSON.stringify(tr("Something new on the forum")).slice(1, -1)) }));
const SW = `// Shows a message when something new happens while the forum is closed, and a notice without a connection.
// The push itself is empty. This asks the forum what is new.
self.addEventListener("install", (e) => { self.skipWaiting(); e.waitUntil(caches.open("offline-1").then((c) => c.addAll(["/offline", "/static/style.css"]))); });
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
// Pages always come from the server. Only without a connection, a short notice takes their place.
self.addEventListener("fetch", (e) => {
  if (e.request.mode === "navigate" && e.request.method === "GET") e.respondWith(fetch(e.request).catch(() => caches.match("/offline")));
  else if (new URL(e.request.url).pathname === "/static/style.css") e.respondWith(fetch(e.request).catch(() => caches.match("/static/style.css")));
});
self.addEventListener("push", (e) => e.waitUntil((async () => {
  let n = { title: "Something new on the forum", body: "", url: "/notifications" };
  try {
    const r = await fetch("/api/news", { headers: { Accept: "application/json" } });
    if (r.redirected) await (await self.registration.pushManager.getSubscription())?.unsubscribe(); // logged out here
    else if (r.ok) n = await r.json();
  } catch { /* offline */ }
  await self.registration.showNotification(n.title, { body: n.body, tag: "news", data: n.url });
})()));
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const target = new URL(e.notification.data, self.location.origin).href;
    for (const w of await self.clients.matchAll({ type: "window" })) { try { await w.navigate(target); return w.focus(); } catch { /* next */ } }
    return self.clients.openWindow(target);
  })());
});
`;
post("/account/push", async (c) => {
  const u = c.need(), endpoint = (await c.form()).str("endpoint", 1000);
  if (!P.allowed(endpoint)) throw new HttpError(422, "This browser's message service isn't supported.");
  P.addDevice(u.id, endpoint, deviceName(String(c.req.headers["user-agent"] ?? "")) || "Browser");
  return c.json({ ok: true });
});
post("/account/push/:id/delete", (c) => { db.run("DELETE FROM push_devices WHERE id = ? AND user_id = ?", c.id, c.need().id); return c.redirect("/account/notifications#push", "This browser won't get any more messages."); });
export const pushSection = (u: Row) => { const list = P.devices(u.id); return html`<section class="panel form" id="push"><h2>Messages from the browser</h2><p>Hear about replies and messages even when the forum is closed. The message service of your browser only learns that there is something new, not what.</p>
  <p data-push="${P.publicKey()}" hidden><button type="button" class="btn quiet">Turn on in this browser</button> <span role="status"></span></p><noscript><p>This needs JavaScript.</p></noscript>
  ${list.length > 0 && html`<ul class="devices">${list.map((d) => html`<li><p>${d.device}<span class="hint">Since ${shortDate(d.created_at)}</span></p><form method="post" action="/account/push/${d.id}/delete"><button class="btn quiet small">Turn off<span class="sr"> for ${d.device}</span></button></form></li>`)}</ul>`}</section>`; };
