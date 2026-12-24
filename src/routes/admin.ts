import { languages, tr, trPairs } from "../i18n.ts";
import { get, post, HttpError, forbidden, notFound, type Ctx } from "../http.ts";
import { html, raw, type Raw } from "../html.ts";
import { db, type Row } from "../db.ts";
import { cleanTypes } from "../files.ts";
import { ADMIN, GUEST, MEMBER, MODERATOR, defaultRights, type Right } from "../access.ts";
import { createReset } from "../auth.ts";
import { disable } from "../twofactor.ts";
import { config, mailEnabled } from "../config.ts";
import { saveSettings, settings } from "../settings.ts";
import { fmt, plural, shortDate, url } from "../util.ts";
import { chosenSymbol, field, layout, pager, problem, select, symbolPicker, userLink } from "../views/layout.ts";
import { forgetTitles, labels, logAction } from "../forum.ts";
import { onlyTexts, questionsOf } from "../questions.ts";
import { isKind, KINDS } from "../areas.ts";
import { labelTag } from "../views/layout.ts";
import { areasFor, menu } from "../admin-menu.ts";
import { hasMore, mayChangeMember, mayGrant, mustMayChange, mustMayGive } from "../admin-rights.ts";
import { adminPage } from "../views/admin.ts";

export { adminPage };

/* ---------- General ---------- */

get("/admin", (c) => {
  // Limited administrators start with the first page they may open.
  if (c.user && !c.access.paused && c.access.areas.size && !c.access.areas.has("general")) return c.redirect(menu().flatMap((g) => g.pages.filter((p) => c.access.mayAdmin(areasFor(g, p))))[0].href);
  c.needAdmin();
  const s = settings();
  const week = Date.now() - 7 * 86400_000;
  const stats: [string, number][] = [
    ["Members", db.value("SELECT COUNT(*) FROM users WHERE deleted_at IS NULL")], ["Topics", db.value("SELECT COUNT(*) FROM topics WHERE deleted_at IS NULL")],
    ["Posts", db.value("SELECT COUNT(*) FROM posts INDEXED BY posts_light WHERE deleted_at IS NULL")], ["Posts in 7 days", db.value("SELECT COUNT(*) FROM posts INDEXED BY posts_light WHERE deleted_at IS NULL AND created_at > ?", week)]];
  return c.html(adminPage(c, tr("General"), html`${s.guide === "open" && html`<p class="note"><a href="/admin/start">Continue with the first steps</a></p>`}<dl class="stats">${stats.map(([l, n]) => html`<div><dt>${tr(l)}</dt><dd>${fmt(n)}</dd></div>`)}</dl>
    <form method="post" class="panel form"><h2>Settings</h2>
      ${field({ label: tr("Forum name"), name: "name", value: s.name, attrs: 'required maxlength="40"' })}
      ${field({ label: tr("Homepage heading"), name: "tagline", value: s.tagline, attrs: 'maxlength="120"' })}
      ${languages.size > 1 && select(tr("Language"), "language", [...languages.values()].map((l): [string, string] => [l.code, l.name]), s.language)}
      ${select(tr("Registration"), "registration", [["1", tr("Open to everyone")], ["invite", tr("Only with an invitation")], ["0", tr("Closed")]], s.registration)}
      ${select(tr("Who can invite others"), "invites", [["staff", tr("Only the team")], ["regular", tr("The team and regular members")], ["members", tr("All members")]], s.invites)}
      <div class="field"><label for="f-welcomeText">Greeting for new members</label><textarea id="f-welcomeText" name="welcomeText" rows="3" maxlength="600" aria-describedby="h-welcomeText">${"\n"}${s.welcomeText}</textarea><small id="h-welcomeText">Shown on the first page with a few first steps, until they close it.</small></div>
      ${select(tr("Forum for introductions"), "introForum", [["0", tr("None")], ...[...c.access.nodes.values()].filter((n) => n.type === "forum").map((n): [number, string] => [n.id, n.title])], s.introForum)}
      ${select(tr("Members can change their name themselves"), "nameChange", [["0", tr("No, only administrators change names")], ["1", tr("Yes")]], s.nameChange)}
      ${select(tr("Time between two changes of a name"), "nameWait", [["0", tr("None")], ...[7, 30, 90, 180, 365].map((n): [number, string] => [n, plural(n, "day", "days")])], s.nameWait)}
      ${select(tr("Show an earlier name on the profile"), "nameShow", [["0", tr("Never, only the team sees it")], ...[30, 90, 180, 365].map((n): [number, string] => [n, tr`For ${plural(n, "day", "days")}`]), ["36500", tr("Always")]], s.nameShow)}
      <p class="hint">Earlier names stay reserved for the member in any case, and the log says who changed what.</p>
      ${select(tr("Approve new members' posts"), "approval", [["0", tr("Off: everything appears right away")], ["1", tr("First post is reviewed")], ["3", tr("First 3 posts are reviewed")], ["10", tr("First 10 posts are reviewed")]], s.approval)}
      ${select(tr("Links from new members"), "holdLinks", [["0", tr("Appear right away")], ["1", tr("Reviewed until the first post is up")], ["3", tr("Reviewed during the first 3 posts")], ["10", tr("Reviewed during the first 10 posts")]], s.holdLinks)}
      ${select(tr("Hide a post until a moderator decides"), "hideReports", [["0", tr("Never automatically")], ["2", tr("After 2 reports by regular members")], ["3", tr("After 3 reports by regular members")], ["5", tr("After 5 reports by regular members")]], s.hideReports)}
      ${select(tr("Ask stopforumspam.com at sign-up"), "spamDb", [["0", tr("No, nothing leaves this server")], ["hold", tr("Yes, and review the posts of hits")], ["refuse", tr("Yes, and refuse hits")]], s.spamDb)}
      <p class="hint">If you turn this on, the IP address and a hash of the email address are sent there with every sign-up. Say so in your privacy policy.</p>
      ${field({ label: tr("Question at sign-up"), name: "signupQuestion", value: s.signupQuestion, hint: tr("Something people in your field know, but programs don't. Leave empty for none."), attrs: 'maxlength="150"' })}
      ${field({ label: tr("Accepted answers"), name: "signupAnswer", value: s.signupAnswer, hint: tr("Separate several with commas. Upper and lower case don't matter."), attrs: 'maxlength="200"' })}
      ${select(tr("Members can change and delete their own posts"), "editMinutes", [["0", tr("Always")], ["15", tr("For 15 minutes")], ["60", tr("For an hour")], ["1440", tr("For a day")], ["10080", tr("For a week")], ["43200", tr("For 30 days")]], s.editMinutes)}
      ${field({ label: tr("Files members can upload, besides images"), name: "fileTypes", value: s.fileTypes, hint: tr("Endings, separated by commas. Types that can contain programs, such as html or exe, are never accepted. Size limits are set per group."), attrs: 'maxlength="200"' })}
      ${select(tr("Show title and summary of linked pages"), "linkPreviews", [["1", tr("Yes, the server fetches them once for public posts")], ["0", tr("No")]], s.linkPreviews)}
      ${select(tr("Two-factor login for the team"), "staff2fa", [["0", tr("Voluntary")], ["1", tr("Required: without it, team rights are on hold")]], s.staff2fa)}
      ${mailEnabled && select(tr("Members must confirm their email address before posting"), "confirmEmail", [["1", tr("Yes")], ["0", tr("No")]], s.confirmEmail)}
      ${select(tr("Search engines"), "indexing", [["1", tr("May list public topics")], ["0", tr("Should not list this forum")]], s.indexing)}
      ${select(tr("Programs that collect text for AI training"), "blockAi", [["1", tr("Refuse the known ones")], ["0", tr("Allow")]], s.blockAi)}
      <div class="field"><label for="f-blockedAgents">Refuse more programs</label><textarea id="f-blockedAgents" name="blockedAgents" rows="3" maxlength="2000" aria-describedby="h-blockedAgents">${"\n"}${s.blockedAgents}</textarea>
        <small id="h-blockedAgents">Part of the name they send (User-Agent), one per line, at least four characters.</small></div>
      <button class="btn">Save settings</button></form>
    <section class="panel form"><h2>Email</h2>${mailEnabled ? html`<p>${config.smtpUrl ? html`Sent through <b>${new URL(config.smtpUrl).hostname}</b> from ${config.mailFrom}.` : html`Development mode: mails are written to <code>${config.mailDir}</code> and not sent.`}
      ${fmt(db.value("SELECT COUNT(*) FROM mail_queue"))} waiting.</p><form method="post" action="/admin/test-mail"><button class="btn quiet">Send test email to ${c.user!.email}</button></form>`
      : html`<p>Not set up. Without a mail server, members can't confirm addresses, reset passwords themselves or get notifications by email. Set <code>SMTP_URL</code>, <code>MAIL_FROM</code> and <code>BASE_URL</code> and restart the server.</p>`}</section>`));
});
post("/admin", async (c) => {
  const me = c.needAdmin();
  const f = await c.form();
  if (f.str("staff2fa") === "1" && !me.totp_at) throw new HttpError(422, "Set up two-factor login for your own account first, or you would lock yourself out.");
  if (f.str("signupQuestion") && !f.str("signupAnswer").replaceAll(",", "").trim()) throw new HttpError(422, "The question at sign-up needs an accepted answer.");
  saveSettings({
    name: f.str("name", 40) || "Denofy", tagline: f.str("tagline", 120),
    registration: ["0", "invite"].includes(f.str("registration")) ? f.str("registration") : "1",
    ...(f.has("invites") ? { invites: ["members", "regular"].includes(f.str("invites")) ? f.str("invites") : "staff", welcomeText: f.text("welcomeText").slice(0, 600), introForum: String(f.int("introForum")) } : {}),
    ...(f.has("nameChange") ? { nameChange: f.str("nameChange") === "1" ? "1" : "0", nameWait: String(Math.min(Math.max(0, f.int("nameWait")), 3650)), nameShow: String(Math.min(Math.max(0, f.int("nameShow")), 36500)) } : {}),
    ...(languages.has(f.str("language")) ? { language: f.str("language") } : {}),
    ...(f.has("confirmEmail") ? { confirmEmail: f.str("confirmEmail") === "0" ? "0" : "1" } : {}),
    signupQuestion: f.str("signupQuestion", 150), signupAnswer: f.str("signupAnswer"),
    ...(f.has("staff2fa") ? { staff2fa: f.str("staff2fa") === "1" ? "1" : "0" } : {}),
    ...(f.has("holdLinks") ? { holdLinks: String(Math.min(Math.max(0, f.int("holdLinks")), 100)) } : {}),
    ...(f.has("indexing") ? { indexing: f.str("indexing") === "0" ? "0" : "1", blockAi: f.str("blockAi") === "0" ? "0" : "1" } : {}),
    ...(f.has("blockedAgents") ? { blockedAgents: f.text("blockedAgents").slice(0, 2000).split("\n").map((l) => l.trim()).filter((l) => l.length > 3).join("\n") } : {}),
    ...(f.has("editMinutes") ? { editMinutes: String(Math.min(Math.max(0, f.int("editMinutes")), 525600)), linkPreviews: f.str("linkPreviews") === "0" ? "0" : "1", fileTypes: cleanTypes(f.str("fileTypes")).join(", ") } : {}),
    ...(f.has("hideReports") ? { hideReports: String(Math.min(Math.max(0, f.int("hideReports")), 100)), spamDb: ["hold", "refuse"].includes(f.str("spamDb")) ? f.str("spamDb") : "0" } : {}),
    approval: String(Math.min(Math.max(0, f.int("approval")), 100)),
  });
  return c.redirect("/admin", "Settings saved.");
});

/* ---------- Forums ---------- */

const kindName = (k: string) => k === "articles" ? tr("Articles") : k === "blogs" ? tr("Blogs") : tr("Database");
const childrenOf = (c: Ctx, id: number | null) => [...c.access.nodes.values()].filter((n) => n.parent_id === id);
/** Limited administrators don't learn of forums that they can't see. */
const known = (c: Ctx, n: Row) => n.type === "category" || c.access.can("view", n.id);
export const forumOf = (c: Ctx, id: number): Row | undefined => { const n = c.access.nodes.get(id); return n && known(c, n) ? n : undefined; };

get("/admin/forums", (c) => {
  c.needAdmin();
  const tree = (parent: number | null): Raw => {
    const list = childrenOf(c, parent).filter((n) => known(c, n));
    return list.length ? html`<ul>${list.map((n) => html`<li><a href="/admin/forums/${n.id}">${n.title}</a>
      <span class="hint">${n.type === "category" ? tr("Category") : `${n.kind ? `${kindName(n.kind)}, ` : ""}${n.kind ? plural(n.topic_count, "entry", "entries") : tr`${n.topic_count} topics`}`}</span>${tree(n.id)}</li>`)}</ul>` : html``;
  };
  return c.html(adminPage(c, tr("Forums"), html`<div class="row"><a class="btn" href="/admin/forums/new?type=forum">New forum</a><a class="btn quiet" href="/admin/forums/new?type=category">New category</a><details class="menu"><summary class="btn quiet">New area</summary><div><a href="/admin/forums/new?kind=articles">Articles</a><a href="/admin/forums/new?kind=blogs">Blogs</a><a href="/admin/forums/new?kind=data">Database</a></div></details></div>
    <p class="hint">Areas for articles, blogs and databases work like forums, with the same permissions, comments and moderation.</p>
    ${c.access.nodes.size ? html`<div class="panel form tree">${tree(null)}</div>` : html`<p class="empty panel">Still empty. Create a category and then your first forum in it.</p>`}`));
});

const RIGHTS: [Right, string][] = [["view", "Read"], ["topic", "Start topics"], ["reply", "Reply"], ["moderate", "Moderate"]];

const area = (label: string, name: string, value: unknown, hint: string) => html`<div class="field"><label for="f-${name}">${label}</label><textarea id="f-${name}" name="${name}" rows="3" maxlength="1500" aria-describedby="h-${name}">${"\n"}${value ?? ""}</textarea><small id="h-${name}">${hint}</small></div>`;

function nodeForm(c: Ctx, n: Row, error = ""): Raw {
  const inside = new Set<number>([n.id]);
  for (const x of c.access.nodes.values()) if (inside.has(x.parent_id)) inside.add(x.id);
  const parents: [string | number, string][] = [["", tr("Top level")],
    ...[...c.access.nodes.values()].filter((x) => !inside.has(x.id) && known(c, x) && (x.type === "category" || !x.parent_id || c.access.nodes.get(x.parent_id)?.type === "category"))
      .map((x): [number, string] => [x.id, x.type === "category" ? x.title : tr`Subforum of ${x.title}`])];
  const groups = db.all("SELECT * FROM groups WHERE is_admin = 0 ORDER BY id");
  const isForum = n.type === "forum", kind: string = n.kind ?? "", fresh = kind === "articles" ? tr("New area for articles") : kind === "blogs" ? tr("New area for blogs") : kind === "data" ? tr("New database") : tr("New forum");
  return adminPage(c, n.id ? n.title : isForum ? fresh : tr("New category"), html`${!!n.id && kind === "data" && html`<p><a class="btn quiet" href="/admin/forums/${n.id}/fields">Fields of the entries</a></p>`}${problem(error)}
    <form method="post" class="panel form"><input type="hidden" name="type" value="${n.type}">
      ${field({ label: tr("Title"), name: "title", value: n.title, attrs: 'required maxlength="80"' })}${isForum && select(tr("Kind"), "kind", trPairs(KINDS), kind)}
      ${isForum && html`${field({ label: tr("Description"), name: "description", value: n.description, attrs: 'maxlength="200"' })}${area(tr("Hint for new topics"), "hint", n.hint, tr("Shown above the form, for example what to include."))}${!kind && (onlyTexts(questionsOf(n)) ? html`${area(tr("Questions for new topics"), "questions", n.questions, tr("One per line, eight at most. Put a * at the end if an answer is required, for example: Which device? *"))}${n.id && html`<p class="hint"><a href="/admin/forums/${n.id}/questions">Choices, numbers and checkboxes as answers</a></p>`}`
      : html`<div class="field"><b>Questions for new topics</b><ul>${questionsOf(n).map((q) => html`<li>${q.text}</li>`)}</ul><a href="/admin/forums/${n.id}/questions">Change the questions</a></div>`)}${select(tr("Located in"), "parent", parents, n.parent_id ?? "")}`}
      ${isForum && html`<label class="check"><input type="checkbox" name="voting"${n.voting && raw(" checked")}> Members can vote for topics here, for example for ideas</label>${!kind && html`<label class="check"><input type="checkbox" name="answers"${n.answers && raw(" checked")}> Members can vote for answers here, and the best answers come first</label>`}<label class="check"><input type="checkbox" name="menu"${n.menu && raw(" checked")}> Show in the menu at the top</label>${kind === "data" && select(tr("Show entries as"), "display", [["", tr("Table")], ["cards", tr("Cards with pictures")]], n.display ?? "")}`}
      ${isForum && html`<label class="check"><input type="checkbox" name="private"${n.private_topics && raw(" checked")} aria-describedby="h-private"> Private topics: members see only their own here</label><small id="h-private" class="under">For support or applications. Besides the author, only groups that may moderate this forum see a topic, and administrators. If you turn this off later, everyone who can read the forum sees all topics.</small>`}
      ${isForum && symbolPicker(n.icon ?? "")}
      ${field({ label: tr("Order"), name: "position", type: "number", value: n.position ?? 0, hint: tr("Smaller numbers come first.") })}
      ${isForum && html`<fieldset><legend>Permissions</legend><div class="scroll"><table class="rights"><thead><tr><th>Group</th>${RIGHTS.map(([, l]) => html`<th>${tr(l)}</th>`)}</tr></thead><tbody>
        ${groups.map((g) => {
          const have = (n.id && db.get("SELECT * FROM permissions WHERE node_id = ? AND group_id = ?", n.id, g.id)) || (kind === "articles" && !g.is_staff ? { ...defaultRights(g), topic: 0 } : defaultRights(g));
          return html`<tr><th>${tr(g.name)}</th>${RIGHTS.map(([r, l]) => html`<td><input type="checkbox" name="r-${g.id}-${r}" aria-label="${tr(g.name)}: ${tr(l)}"${!!have[r as keyof typeof have] && raw(" checked")}${
            ((g.id === GUEST && r !== "view") || (!have[r as keyof typeof have] && !mayGrant(c.access, r, n.id))) && raw(" disabled")}></td>`)}</tr>`;
        })}</tbody></table></div><small>Administrators can always do everything.</small>${n.id && html`<p><a href="/admin/forums/${n.id}/rights">Finer permissions in this forum</a> · <a href="/admin/permissions/copy?from=${n.id}">Copy to other forums</a> · <a href="/admin/permissions?forum=${n.id}">Explain a permission</a></p>`}</fieldset>`}
      <button class="btn">Save</button></form>
    ${n.id && html`<form method="post" action="/admin/forums/${n.id}/delete" data-confirm="Delete “${n.title}”?"><button class="btn danger">Delete</button> <span class="hint">Only possible when nothing is left in it.</span></form>`}`);
}
const nodeOr404 = (c: Ctx) => { const n = forumOf(c, c.id); if (!n) throw notFound(); return n; };

get("/admin/forums/new", (c) => { c.needAdmin(); return c.html(nodeForm(c, { type: c.q("type") === "category" ? "category" : "forum", kind: isKind(c.q("kind")) ? c.q("kind") : "", ...({ articles: { menu: 1, icon: "news" }, blogs: { menu: 1, icon: "book" }, data: { menu: 1, icon: "scroll" } }[c.q("kind")]) })); });
get("/admin/forums/:id", (c) => { c.needAdmin(); return c.html(nodeForm(c, nodeOr404(c))); });

async function saveNode(c: Ctx, old?: Row) {
  c.needAdmin();
  const f = await c.form();
  const type = old?.type ?? (f.str("type") === "category" ? "category" : "forum");
  const parentId = type === "forum" ? f.int("parent") || null : null;
  const v: Row = { ...old, type, title: f.str("title", 80), description: f.str("description"), hint: f.text("hint").slice(0, 1000), questions: !f.has("questions") ? old?.questions ?? "" : f.text("questions").split("\n").map((q) => q.trim().slice(0, 150)).filter((q) => q && q !== "*").slice(0, 8).join("\n"), parent_id: parentId, position: f.int("position"), voting: f.has("voting") ? 1 : 0, icon: chosenSymbol(f.str("icon", 40), old?.icon) };
  v.kind = type === "forum" && isKind(f.str("kind")) ? f.str("kind") : ""; v.menu = f.has("menu") ? 1 : 0; v.private_topics = type === "forum" && f.has("private") ? 1 : 0; v.answers = !v.kind && f.has("answers") ? 1 : 0;
  v.display = f.has("display") ? f.str("display") === "cards" ? "cards" : "" : old?.display ?? ""; if (v.kind) v.questions = "";
  if (!v.title) return c.html(nodeForm(c, v, "Enter a title."), 422);
  // At most category > forum > subforum, and never inside itself.
  for (let p = parentId ? c.access.nodes.get(parentId) : undefined, depth = 0; p; p = c.access.nodes.get(p.parent_id), depth++) {
    if (p.id === old?.id || depth > 4) return c.html(nodeForm(c, v, "A forum can't be inside itself."), 422);
  }
  if (parentId && parentId !== old?.parent_id && !forumOf(c, parentId)) return c.html(nodeForm(c, v, "The parent forum doesn't exist."), 422);
  const id = db.tx(() => {
    let nodeId = old?.id;
    if (nodeId) db.run("UPDATE nodes SET title = ?, description = ?, hint = ?, questions = ?, parent_id = ?, position = ?, voting = ?, icon = ? WHERE id = ?", v.title, v.description, v.hint, v.questions, parentId, v.position, v.voting, v.icon, nodeId);
    else nodeId = db.run("INSERT INTO nodes (type, title, description, hint, questions, parent_id, position, voting, icon) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", type, v.title, v.description, v.hint, v.questions, parentId, v.position, v.voting, v.icon).id;
    db.run("UPDATE nodes SET kind = ?, display = ?, menu = ?, private_topics = ?, answers = ? WHERE id = ?", v.kind, v.display, v.menu, v.private_topics, v.answers, nodeId);
    if (v.private_topics && old && !old.private_topics) forgetTitles(db.all("SELECT id FROM topics WHERE forum_id = ?", nodeId).map((t) => t.id));
    if (type === "forum") {
      for (const g of db.all("SELECT id FROM groups WHERE is_admin = 0")) {
        const had = old && db.get("SELECT * FROM permissions WHERE node_id = ? AND group_id = ?", nodeId, g.id);
        const on = (r: Right) => (f.has(`r-${g.id}-${r}`) && (g.id !== GUEST || r === "view") && (had?.[r] || mayGrant(c.access, r, old?.id)) ? 1 : 0);
        db.run("INSERT OR REPLACE INTO permissions VALUES (?, ?, ?, ?, ?, ?)", nodeId, g.id, on("view"), on("topic"), on("reply"), on("moderate"));
      }
    }
    return nodeId;
  });
  logAction(c.user!.id, old ? "Forum changed" : "Forum created", v.title, `/admin/forums/${id}`);
  return c.redirect(v.kind === "data" && old?.kind !== "data" ? `/admin/forums/${id}/fields` : "/admin/forums", tr`“${v.title}” saved.`);
}
post("/admin/forums/new", (c) => saveNode(c));
post("/admin/forums/:id", (c) => saveNode(c, nodeOr404(c)));
post("/admin/forums/:id/delete", (c) => {
  c.needAdmin();
  const n = nodeOr404(c);
  if (childrenOf(c, n.id).length || db.get("SELECT 1 FROM topics WHERE forum_id = ? LIMIT 1", n.id)) {
    return c.html(nodeForm(c, n, "There are still forums or topics in here (deleted ones count too). Move them first."), 422);
  }
  db.run("DELETE FROM nodes WHERE id = ?", n.id);
  db.run("DELETE FROM watches WHERE kind = 'forum' AND ref = ?", n.id);
  logAction(c.user!.id, "Forum deleted", n.title);
  return c.redirect("/admin/forums", tr`“${n.title}” deleted.`);
});

/* ---------- Members ---------- */

function memberPage(c: Ctx, link = "") {
  const q = c.q("name").slice(0, 60);
  const like = `%${q.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;
  const total: number = db.value("SELECT COUNT(*) FROM users WHERE deleted_at IS NULL AND (username_key LIKE ?1 ESCAPE '\\' OR email LIKE ?1 ESCAPE '\\')", like);
  const list = db.all("SELECT * FROM users WHERE deleted_at IS NULL AND (username_key LIKE ?1 ESCAPE '\\' OR email LIKE ?1 ESCAPE '\\') ORDER BY id DESC LIMIT 30 OFFSET ?2", like, (c.page - 1) * 30);
  const groups = db.all("SELECT * FROM groups WHERE id <> ? ORDER BY id", GUEST), given = groups.filter((g) => !hasMore(c.access, g));
  return adminPage(c, tr("Members"), html`
    ${link && html`<div class="note ok"><p><b>Password reset link</b>, valid for 24 hours. It is only shown this once.</p><p><code>${link}</code></p></div>`}
    <form class="panel form inline" action="/admin/members">${field({ label: tr("Name or email"), name: "name", type: "search", value: q })}<button class="btn">Search</button></form>
    <div class="panel scroll"><table><thead><tr><th>Name</th><th>Email</th><th>Joined</th><th>Group</th><th>Password</th><th>Two-factor</th></tr></thead><tbody>${list.map((u) => html`<tr>
      <td>${userLink(u.id, u.username)}${mayChangeMember(c.access, u) && html` <a class="hint" href="/admin/members/${u.id}/name">Change<span class="sr"> the name of ${u.username}</span></a>`}</td><td>${u.email}</td><td>${shortDate(u.created_at)}</td>
      <td>${u.id === c.user!.id || !mayChangeMember(c.access, u) ? tr(groups.find((g) => g.id === u.group_id)?.name ?? "") : html`<form method="post" action="/admin/members/${u.id}/group" class="row"><select name="group" aria-label="Group of ${u.username}">${given.map((g) =>
        html`<option value="${g.id}"${g.id === u.group_id && raw(" selected")}>${tr(g.name)}</option>`)}</select><button class="btn quiet small">Change</button></form>`}</td>
      <td>${mayChangeMember(c.access, u) ? html`<form method="post" action="/admin/members/${u.id}/link"><button class="btn quiet small">Create link</button></form>` : "–"}</td>
      <td>${u.totp_at && !mayChangeMember(c.access, u) ? tr("On") : u.totp_at ? html`<form method="post" action="/admin/members/${u.id}/2fa" data-confirm="Turn off two-factor login for ${u.username}? Make sure it is really them asking."><button class="btn quiet small">Turn off</button></form>` : tr("Off")}</td></tr>`)}</tbody></table></div>${
      c.req.method === "GET" && pager(c, c.page, Math.ceil(total / 30))}`);
}
const memberOr404 = (c: Ctx) => { const u = db.get("SELECT * FROM users WHERE id = ? AND deleted_at IS NULL", c.id); if (!u) throw notFound(); return u; };
get("/admin/members", (c) => { c.needAdmin(); return c.html(memberPage(c)); });
post("/admin/members/:id/group", async (c) => {
  const me = c.needAdmin();
  const u = memberOr404(c);
  const g = db.get("SELECT * FROM groups WHERE id = ? AND id <> ?", (await c.form()).int("group"), GUEST);
  if (u.id === me.id) throw new HttpError(403, "You can't change your own group. That way there is always an administrator left.");
  if (!g) throw notFound("This group doesn't exist.");
  mustMayChange(c.access, u);
  mustMayGive(c.access, g);
  db.run("UPDATE users SET group_id = ? WHERE id = ?", g.id, u.id);
  logAction(me.id, `Group changed: ${g.name}`, u.username, url("member", u.id, u.username));
  return c.redirect("/admin/members", tr`${u.username} is now in “${tr(g.name)}”.`);
});
post("/admin/members/:id/link", (c) => {
  const me = c.needAdmin();
  const u = memberOr404(c);
  mustMayChange(c.access, u);
  const base = config.baseUrl.replace(/\/$/, "") || `http://${c.req.headers.host}`;
  logAction(me.id, "Password link created", u.username, url("member", u.id, u.username));
  return c.html(memberPage(c, `${base}/reset/${createReset(u.id)}`));
});

post("/admin/members/:id/2fa", (c) => {
  const me = c.needAdmin();
  const u = memberOr404(c);
  if (u.id === me.id) return c.redirect("/account/security");
  mustMayChange(c.access, u);
  disable(u);
  logAction(me.id, "Two-factor login turned off", u.username, url("member", u.id, u.username));
  return c.redirect("/admin/members", tr`Two-factor login is off for ${u.username}.`);
});

/* ---------- Groups ---------- */

const GROUP_COLORS = ["None", "Red", "Orange", "Green", "Teal", "Blue", "Violet"];
const groupPage = (c: Ctx, error = "") => adminPage(c, tr("Groups"), html`${problem(error)}<div class="panel scroll"><table><thead><tr><th>Group</th><th>Members</th><th>Staff</th><th>Permissions</th><th>Settings</th><th><span class="sr">Actions</span></th></tr></thead><tbody>
  ${db.all("SELECT g.*, (SELECT COUNT(*) FROM users WHERE group_id = g.id AND deleted_at IS NULL) + (SELECT COUNT(*) FROM user_groups WHERE group_id = g.id) n FROM groups g ORDER BY id").map((g) => html`<tr><td>${g.builtin ? tr(g.name) : html`<a href="/admin/groups/${g.id}">${g.name}</a>`}</td><td>${g.id === GUEST ? "–" : fmt(g.n)}</td><td>${g.is_staff ? tr("Yes") : tr("No")}</td><td>${g.id === GUEST ? "–" : g.is_admin ? tr("All") : html`<a href="/admin/groups/${g.id}/rights">${g.areas ? tr("Limited administrators") : tr("Permissions")}<span class="sr"> of ${tr(g.name)}</span></a>`}</td><td>${g.id === GUEST ? "–" : html`<form method="post" action="/admin/groups/${g.id}/limits" class="limits"><label>Name colour <select name="color">${GROUP_COLORS.map((x, i) => html`<option value="${i}"${i === g.color && raw(" selected")}>${tr(x)}</option>`)}</select></label> <label>MB per file <input name="file" type="number" min="0" max="500" value="${g.file_mb}"></label><label>MB in total <input name="quota" type="number" min="0" max="1000000" value="${g.quota_mb}"></label><button class="btn quiet small">Save<span class="sr"> limits for ${tr(g.name)}</span></button></form>`}</td>
    <td>${!g.builtin && html`<form method="post" action="/admin/groups/${g.id}/delete" data-confirm="Delete group “${g.name}”?"><button class="btn quiet small">Delete</button></form>`}</td></tr>`)}</tbody></table></div>
  <form method="post" class="panel form"><h2>New group</h2>${field({ label: tr("Name"), name: "name", attrs: 'required maxlength="40"' })}
    <label class="check"><input type="checkbox" name="staff"> Staff: can ban members and moderates every forum that isn't set up differently</label>
    <button class="btn">Create group</button></form><p class="hint">What a group can do in a forum is set on that forum's page, and everything else under “Permissions”. Open a group to add members or to let people join. Members can be in several groups and have the rights of all of them.</p>`);
get("/admin/groups", (c) => { c.needAdmin(); return c.html(groupPage(c)); });
post("/admin/groups", async (c) => {
  const me = c.needAdmin();
  const f = await c.form();
  const name = f.str("name", 40);
  if (!name) return c.html(groupPage(c, "Enter a name."), 422);
  if (f.has("staff")) mustMayGive(c.access, db.get("SELECT * FROM groups WHERE id = ?", MODERATOR)!);
  const from = f.has("staff") ? MODERATOR : MEMBER;
  const id = db.run("INSERT INTO groups (name, is_staff) VALUES (?, ?)", name, f.has("staff") ? 1 : 0).id;
  // Without stored rights a group would see every forum, so it starts with those of members, or for the team with those of moderators.
  db.run("INSERT INTO permissions SELECT node_id, ?1, view, topic, reply, moderate AND ?2 FROM permissions WHERE group_id = ?3", id, f.has("staff") ? 1 : 0, from);
  db.run("INSERT INTO fine_rights SELECT ?, node_id, name, value FROM fine_rights WHERE group_id = ?", id, from);
  logAction(me.id, "Group created", name, "/admin/groups");
  return c.redirect("/admin/groups", tr`Group “${name}” created.`);
});
post("/admin/groups/:id/limits", async (c) => {
  const me = c.needAdmin();
  const g = db.get("SELECT * FROM groups WHERE id = ?", c.id);
  if (!g || g.id === GUEST) throw notFound();
  const f = await c.form();
  mustMayGive(c.access, g);
  if (!c.access.isAdmin && (f.int("file") > c.access.fileMb || f.int("quota") > c.access.quotaMb)) throw forbidden("You can't give a group more space than you have yourself.");
  const at = (n: string, max: number) => Math.min(Math.max(0, f.int(n)), max);
  db.run("UPDATE groups SET file_mb = ?, quota_mb = ?, color = ? WHERE id = ?", at("file", 500), at("quota", 1e6), f.has("color") ? at("color", GROUP_COLORS.length - 1) : g.color, g.id);
  logAction(me.id, "Upload limits changed", `${g.name}: ${at("file", 500)} MB per file, ${at("quota", 1e6)} MB in total`, "/admin/groups");
  return c.redirect("/admin/groups", "Limits saved.");
});
post("/admin/groups/:id/delete", (c) => {
  const me = c.needAdmin();
  const g = db.get("SELECT * FROM groups WHERE id = ?", c.id);
  if (!g || g.builtin || g.id === ADMIN) throw notFound();
  mustMayGive(c.access, g);
  if (db.get("SELECT 1 FROM users WHERE group_id = ? LIMIT 1", g.id)) return c.html(groupPage(c, "This group still has members."), 422);
  db.run("DELETE FROM groups WHERE id = ?", g.id);
  logAction(me.id, "Group deleted", g.name);
  return c.redirect("/admin/groups", tr`Group “${g.name}” deleted.`);
});

/* ---------- Labels ---------- */

const COLORS: [number, string][] = [[0, "Brown"], [1, "Blue"], [2, "Berry"], [3, "Green"], [4, "Purple"], [5, "Teal"]];
const labelPage = (c: Ctx, error = "") => adminPage(c, tr("Labels"), html`${problem(error)}<p>Labels mark topics, for example “Question” or “Guide”. Every forum can be filtered by them.</p>
  ${labels().length > 0 && html`<div class="panel scroll"><table><thead><tr><th>Label</th><th>Used in</th><th><span class="sr">Actions</span></th></tr></thead><tbody>${labels().map((l) => html`<tr><td>${labelTag(l.name, l.color)}</td><td>${plural(db.value("SELECT COUNT(*) FROM topic_labels WHERE label_id = ?", l.id), "topic", "topics")}</td>
    <td><form method="post" action="/admin/labels/${l.id}/delete" data-confirm="Delete label “${l.name}”? The topics are kept."><button class="btn quiet small">Delete</button></form></td></tr>`)}</tbody></table></div>`}
  <form method="post" action="/admin/labels" class="panel form"><h2>New label</h2>${field({ label: tr("Name"), name: "name", attrs: 'required maxlength="24"' })}${select(tr("Colour"), "color", trPairs(COLORS), 1)}<button class="btn">Create label</button></form>`);
get("/admin/labels", (c) => { c.needAdmin(); return c.html(labelPage(c)); });
post("/admin/labels", async (c) => {
  c.needAdmin();
  const f = await c.form();
  const name = f.str("name", 24);
  if (!name) return c.html(labelPage(c, "Enter a name."), 422);
  db.run("INSERT INTO labels (name, color) VALUES (?, ?)", name, Math.min(Math.max(0, f.int("color")), 5));
  return c.redirect("/admin/labels", tr`Label “${name}” created.`);
});
post("/admin/labels/:id/delete", (c) => {
  c.needAdmin();
  db.run("DELETE FROM labels WHERE id = ?", c.id);
  db.run("DELETE FROM watches WHERE kind = 'label' AND ref = ?", c.id);
  return c.redirect("/admin/labels", "Label deleted.");
});
