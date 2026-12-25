import { languages, tr, trPairs } from "../i18n.ts";
import { get, post, HttpError, forbidden, notFound, type Ctx } from "../http.ts";
import { html, raw, type Raw } from "../html.ts";
import { db, type Row } from "../db.ts";
import { cleanTypes } from "../files.ts";
import { ADMIN, GUEST, MEMBER, MODERATOR, defaultRights, type Right } from "../access.ts";
import { checkEmail, createReset, createUser } from "../auth.ts";
import { deleteUser, isLastAdmin } from "../privacy.ts";
import { ban, unban } from "../moderation.ts";
import { disable } from "../twofactor.ts";
import { config, mailEnabled } from "../config.ts";
import { saveSettings, settings } from "../settings.ts";
import { fmt, plural, shortDate, url } from "../util.ts";
import { avatar, chosenSymbol, field, forumSign, icon, when, layout, pager, problem, select, symbolPicker, userLink } from "../views/layout.ts";
import { forgetTitles, labels, logAction } from "../forum.ts";
import { onlyTexts, questionsOf } from "../questions.ts";
import * as AR from "../admin-rights.ts";
import { isKind, KINDS } from "../areas.ts";
import { labelTag } from "../views/layout.ts";
import { areasFor, menu } from "../admin-menu.ts";
import { hasMore, mayChangeMember, mayGrant, mustMayChange, mustMayGive } from "../admin-rights.ts";
import { adminPage } from "../views/admin.ts";

export { adminPage };

/* ---------- General ---------- */

get("/admin/settings", (c) => {
  c.needAdmin();
  const s = settings();
  return c.html(adminPage(c, "Settings", html`<nav class="jump" aria-label="Parts of the settings"><a href="#s-forum">The forum</a><a href="#s-join">Joining</a><a href="#s-names">Names</a><a href="#s-guard">Protection</a><a href="#s-posts">Posts</a><a href="#s-robots">Search engines and programs</a><a href="#mail">Email</a></nav>
    <form method="post" action="/admin" class="panel form sheet"><h2 id="s-forum">The forum</h2>
      ${field({ label: tr("Forum name"), name: "name", value: s.name, attrs: 'required maxlength="40"' })}
      ${field({ label: tr("Homepage heading"), name: "tagline", value: s.tagline, attrs: 'maxlength="120"' })}
      ${languages.size > 1 && select(tr("Language"), "language", [...languages.values()].map((l): [string, string] => [l.code, l.name]), s.language)}
      <h2 id="s-join">Joining</h2>
      ${select(tr("Registration"), "registration", [["1", tr("Open to everyone")], ["invite", tr("Only with an invitation")], ["0", tr("Closed")]], s.registration)}
      ${select(tr("Who can invite others"), "invites", [["staff", tr("Only the team")], ["regular", tr("The team and regular members")], ["members", tr("All members")]], s.invites)}
      <div class="field"><label for="f-welcomeText">Greeting for new members</label><textarea id="f-welcomeText" name="welcomeText" rows="3" maxlength="600" aria-describedby="h-welcomeText">${"\n"}${s.welcomeText}</textarea><small id="h-welcomeText">Shown on the first page with a few first steps, until they close it.</small></div>
      ${select(tr("Forum for introductions"), "introForum", [["0", tr("None")], ...[...c.access.nodes.values()].filter((n) => n.type === "forum").map((n): [number, string] => [n.id, n.title])], s.introForum)}
      <h2 id="s-names">Names</h2>
      ${select(tr("Members can change their name themselves"), "nameChange", [["0", tr("No, only administrators change names")], ["1", tr("Yes")]], s.nameChange)}
      ${select(tr("Time between two changes of a name"), "nameWait", [["0", tr("None")], ...[7, 30, 90, 180, 365].map((n): [number, string] => [n, plural(n, "day", "days")])], s.nameWait)}
      ${select(tr("Show an earlier name on the profile"), "nameShow", [["0", tr("Never, only the team sees it")], ...[30, 90, 180, 365].map((n): [number, string] => [n, tr`For ${plural(n, "day", "days")}`]), ["36500", tr("Always")]], s.nameShow)}
      <p class="hint">Earlier names stay reserved for the member in any case, and the log says who changed what.</p>
      <h2 id="s-guard">Protection</h2>
      ${select(tr("Approve new members' posts"), "approval", [["0", tr("Off: everything appears right away")], ["1", tr("First post is reviewed")], ["3", tr("First 3 posts are reviewed")], ["10", tr("First 10 posts are reviewed")]], s.approval)}
      ${select(tr("Links from new members"), "holdLinks", [["0", tr("Appear right away")], ["1", tr("Reviewed until the first post is up")], ["3", tr("Reviewed during the first 3 posts")], ["10", tr("Reviewed during the first 10 posts")]], s.holdLinks)}
      ${select(tr("Hide a post until a moderator decides"), "hideReports", [["0", tr("Never automatically")], ["2", tr("After 2 reports by regular members")], ["3", tr("After 3 reports by regular members")], ["5", tr("After 5 reports by regular members")]], s.hideReports)}
      ${select(tr("Ask stopforumspam.com at sign-up"), "spamDb", [["0", tr("No, nothing leaves this server")], ["hold", tr("Yes, and review the posts of hits")], ["refuse", tr("Yes, and refuse hits")]], s.spamDb)}
      <p class="hint">If you turn this on, the IP address and a hash of the email address are sent there with every sign-up. Say so in your privacy policy.</p>
      ${field({ label: tr("Question at sign-up"), name: "signupQuestion", value: s.signupQuestion, hint: tr("Something people in your field know, but programs don't. Leave empty for none."), attrs: 'maxlength="150"' })}
      ${field({ label: tr("Accepted answers"), name: "signupAnswer", value: s.signupAnswer, hint: tr("Separate several with commas. Upper and lower case don't matter."), attrs: 'maxlength="200"' })}
      <h2 id="s-posts">Posts</h2>
      ${select(tr("Members can change and delete their own posts"), "editMinutes", [["0", tr("Always")], ["15", tr("For 15 minutes")], ["60", tr("For an hour")], ["1440", tr("For a day")], ["10080", tr("For a week")], ["43200", tr("For 30 days")]], s.editMinutes)}
      ${field({ label: tr("Files members can upload, besides images"), name: "fileTypes", value: s.fileTypes, hint: tr("Endings, separated by commas. Types that can contain programs, such as html or exe, are never accepted. Size limits are set per group."), attrs: 'maxlength="200"' })}
      ${select(tr("Show title and summary of linked pages"), "linkPreviews", [["1", tr("Yes, the server fetches them once for public posts")], ["0", tr("No")]], s.linkPreviews)}
      ${select(tr("Two-factor login for the team"), "staff2fa", [["0", tr("Voluntary")], ["1", tr("Required: without it, team rights are on hold")]], s.staff2fa)}
      ${mailEnabled && select(tr("Members must confirm their email address before posting"), "confirmEmail", [["1", tr("Yes")], ["0", tr("No")]], s.confirmEmail)}
      <h2 id="s-robots">Search engines and programs</h2>
      ${select(tr("Search engines"), "indexing", [["1", tr("May list public topics")], ["0", tr("Should not list this forum")]], s.indexing)}
      ${select(tr("Programs that collect text for AI training"), "blockAi", [["1", tr("Refuse the known ones")], ["0", tr("Allow")]], s.blockAi)}
      <div class="field"><label for="f-blockedAgents">Refuse more programs</label><textarea id="f-blockedAgents" name="blockedAgents" rows="3" maxlength="2000" aria-describedby="h-blockedAgents">${"\n"}${s.blockedAgents}</textarea>
        <small id="h-blockedAgents">Part of the name they send (User-Agent), one per line, at least four characters.</small></div>
      <button class="btn">Save settings</button></form>
    <section class="panel form" id="mail"><h2>Email</h2>${mailEnabled ? html`<p>${config.smtpUrl ? html`Sent through <b>${new URL(config.smtpUrl).hostname}</b> from ${config.mailFrom}.` : html`Development mode: mails are written to <code>${config.mailDir}</code> and not sent.`}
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
  return c.redirect("/admin/settings", "Settings saved.");
});

/* ---------- Forums ---------- */

const kindName = (k: string) => k === "articles" ? tr("Articles") : k === "blogs" ? tr("Blogs") : k === "gallery" ? tr("Gallery") : k === "downloads" ? tr("Downloads") : tr("Database");
const childrenOf = (c: Ctx, id: number | null) => [...c.access.nodes.values()].filter((n) => n.parent_id === id);
/** Limited administrators don't learn of forums that they can't see. */
const known = (c: Ctx, n: Row) => n.type === "category" || c.access.can("view", n.id);
export const forumOf = (c: Ctx, id: number): Row | undefined => { const n = c.access.nodes.get(id); return n && known(c, n) ? n : undefined; };

get("/admin/forums", (c) => {
  c.needAdmin();
  const tree = (parent: number | null): Raw => {
    const list = childrenOf(c, parent).filter((n) => known(c, n));
    return list.length ? html`<ul>${list.map((n, i) => html`<li data-node="${n.id}"><div class="node${n.type === "category" ? " cat" : ""}">${n.type !== "category" && forumSign(n)}<a href="/admin/forums/${n.id}">${n.title}</a>
      <span class="hint">${n.type === "category" ? tr("Category") : `${n.kind ? `${kindName(n.kind)}, ` : ""}${n.kind ? plural(n.topic_count, "entry", "entries") : plural(n.topic_count, "topic", "topics")}`}</span>
      <span class="node-acts"><form method="post" action="/admin/forums/${n.id}/move">${i > 0 ? html`<button class="act" name="to" value="up" title="Move up" aria-label="Move ${n.title} up">↑</button>` : html`<span class="act off" aria-hidden="true">↑</span>`}${
        i < list.length - 1 ? html`<button class="act" name="to" value="down" title="Move down" aria-label="Move ${n.title} down">↓</button>` : html`<span class="act off" aria-hidden="true">↓</span>`}</form>
        ${(n.type === "category" || !n.parent_id || c.access.nodes.get(n.parent_id)?.type === "category") && !n.kind && html`<a class="act" href="/admin/forums/new?type=forum&amp;parent=${n.id}">${n.type === "category" ? tr("Add a forum") : tr("Add a subforum")}</a>`}
        ${n.type !== "category" && html`<a class="act" href="${url("forum", n.id, n.title)}">Open</a>`}<a class="act" href="/admin/forums/${n.id}">Edit</a></span></div>${tree(n.id)}</li>`)}</ul>` : html``;
  };
  return c.html(adminPage(c, tr("Forums"), html`<div class="row"><a class="btn" href="/admin/forums/new?type=forum">New forum</a><a class="btn quiet" href="/admin/forums/new?type=category">New category</a><details class="menu"><summary class="btn quiet">New area</summary><div><a href="/admin/forums/new?kind=articles">Articles</a><a href="/admin/forums/new?kind=blogs">Blogs</a><a href="/admin/forums/new?kind=data">Database</a><a href="/admin/forums/new?kind=gallery">Gallery</a><a href="/admin/forums/new?kind=downloads">Downloads</a></div></details></div>
    <p class="hint">Areas for articles, blogs, databases, pictures and downloads work like forums, with the same permissions, comments and moderation.</p>
    ${c.access.nodes.size ? html`<div class="panel tree">${tree(null)}</div>` : html`<p class="empty panel">Still empty. Create a category and then your first forum in it.</p>`}`));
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
  const isForum = n.type === "forum", kind: string = n.kind ?? "", fresh = kind === "articles" ? tr("New area for articles") : kind === "blogs" ? tr("New area for blogs") : kind === "data" ? tr("New database") : kind === "gallery" ? tr("New gallery") : kind === "downloads" ? tr("New area for downloads") : tr("New forum");
  return adminPage(c, n.id ? n.title : isForum ? fresh : tr("New category"), html`${!!n.id && kind === "data" && html`<p><a class="btn quiet" href="/admin/forums/${n.id}/fields">Fields of the entries</a></p>`}${problem(error)}
    <form method="post" class="panel form"><input type="hidden" name="type" value="${n.type}">
      ${field({ label: tr("Title"), name: "title", value: n.title, attrs: 'required maxlength="80"' })}${isForum && select(tr("Kind"), "kind", trPairs(KINDS), kind)}
      ${isForum && html`${field({ label: tr("Description"), name: "description", value: n.description, attrs: 'maxlength="200"' })}${area(tr("Hint for new topics"), "hint", n.hint, tr("Shown above the form, for example what to include."))}${!kind && (onlyTexts(questionsOf(n)) ? html`${area(tr("Questions for new topics"), "questions", n.questions, tr("One per line, eight at most. Put a * at the end if an answer is required, for example: Which device? *"))}${n.id && html`<p class="hint"><a href="/admin/forums/${n.id}/questions">Choices, numbers and checkboxes as answers</a></p>`}`
      : html`<div class="field"><b>Questions for new topics</b><ul>${questionsOf(n).map((q) => html`<li>${q.text}</li>`)}</ul><a href="/admin/forums/${n.id}/questions">Change the questions</a></div>`)}${select(tr("Located in"), "parent", parents, n.parent_id ?? "")}`}
      ${isForum && html`<label class="check"><input type="checkbox" name="voting"${n.voting && raw(" checked")}> Members can vote for topics here, for example for ideas</label>${!kind && html`<label class="check"><input type="checkbox" name="answers"${n.answers && raw(" checked")}> Members can vote for answers here, and the best answers come first</label>`}<label class="check"><input type="checkbox" name="menu"${n.menu && raw(" checked")}> Show in the menu at the top</label>${kind === "data" && select(tr("Show entries as"), "display", [["", tr("Table")], ["cards", tr("Cards with pictures")]], n.display ?? "")}${kind === "downloads" && html`${select(tr("Support topics"), "support", [["", tr("None: questions go into the comments")], ...[...c.access.nodes.values()].filter((x) => x.type === "forum" && !x.kind && !x.private_topics && known(c, x)).map((x): [number, string] => [x.id, tr`In ${x.title}`])], n.support_id ?? "")}<p class="hint">With a forum chosen, every new download gets a topic of its own there. Everybody who reads that forum sees the names of the downloads.</p>
        <label class="check"><input type="checkbox" name="guests"${(n.guests ?? (!n.id || AR.fineOf(GUEST, n.id).download !== 0)) && raw(" checked")}> Guests may download, if they can read this area</label>`}`}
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

get("/admin/forums/new", (c) => { c.needAdmin(); return c.html(nodeForm(c, { type: c.q("type") === "category" ? "category" : "forum", parent_id: Number(c.q("parent")) || null, kind: isKind(c.q("kind")) ? c.q("kind") : "", ...({ articles: { menu: 1, icon: "news" }, blogs: { menu: 1, icon: "book" }, data: { menu: 1, icon: "scroll" }, gallery: { menu: 1, icon: "camera" }, downloads: { menu: 1, icon: "download" } }[c.q("kind")]) })); });
get("/admin/forums/:id", (c) => { c.needAdmin(); return c.html(nodeForm(c, nodeOr404(c))); });

async function saveNode(c: Ctx, old?: Row) {
  c.needAdmin();
  const f = await c.form();
  const type = old?.type ?? (f.str("type") === "category" ? "category" : "forum");
  const parentId = type === "forum" ? f.int("parent") || null : null;
  const v: Row = { ...old, type, title: f.str("title", 80), description: f.str("description"), hint: f.text("hint").slice(0, 1000), questions: !f.has("questions") ? old?.questions ?? "" : f.text("questions").split("\n").map((q) => q.trim().slice(0, 150)).filter((q) => q && q !== "*").slice(0, 8).join("\n"), parent_id: parentId, position: f.int("position"), voting: f.has("voting") ? 1 : 0, icon: chosenSymbol(f.str("icon", 40), old?.icon) };
  v.kind = type === "forum" && isKind(f.str("kind")) ? f.str("kind") : ""; v.menu = f.has("menu") ? 1 : 0; v.private_topics = type === "forum" && f.has("private") ? 1 : 0; v.answers = !v.kind && f.has("answers") ? 1 : 0;
  v.display = f.has("display") ? f.str("display") === "cards" ? "cards" : "" : old?.display ?? ""; if (v.kind) v.questions = "";
  if (f.has("support")) { v.support_id = f.int("support") || null; v.guests = f.has("guests"); }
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
    if (v.kind === "downloads" && f.has("support")) {
      const support = c.access.nodes.get(f.int("support"));
      db.run("UPDATE nodes SET support_id = ? WHERE id = ?", support?.type === "forum" && !support.kind && !support.private_topics && known(c, support) ? support.id : null, nodeId);
      AR.setFine(GUEST, nodeId!, "download", f.has("guests") ? undefined : 0);
    }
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
post("/admin/forums/:id/move", async (c) => {
  c.needAdmin();
  const n = nodeOr404(c), f = await c.form(), list = childrenOf(c, n.parent_id ?? null), at = list.findIndex((x) => x.id === n.id);
  const to = f.has("place") ? Math.min(Math.max(0, f.int("place")), list.length - 1) : at + (f.str("to") === "up" ? -1 : 1);
  if (to >= 0 && to < list.length && to !== at) {
    list.splice(to, 0, ...list.splice(at, 1));
    db.tx(() => list.forEach((x, i) => db.run("UPDATE nodes SET position = ? WHERE id = ?", (i + 1) * 10, x.id)));
  }
  return c.redirect("/admin/forums");
});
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

const memberOr404 = (c: Ctx) => { const u = db.get("SELECT * FROM users WHERE id = ? AND deleted_at IS NULL", c.id); if (!u) throw notFound(); return u; };
const SORTS: Record<string, [string, string]> = { new: ["Newest first", "u.id DESC"], name: ["By name", "u.username_key"], posts: ["Most posts", "u.post_count DESC, u.id"], seen: ["Last seen", "u.last_seen_at DESC, u.id"] };
const STATES: Record<string, [string, string]> = { "": ["Everyone", "1"], banned: ["Banned", "u.banned_at IS NOT NULL AND (u.banned_until IS NULL OR u.banned_until > :now)"], open: ["Email not confirmed", "u.email_verified_at IS NULL"],
  twofactor: ["With two-factor login", "u.totp_at IS NOT NULL"], quiet: ["Never wrote", "u.post_count = 0"], team: ["Team", "g.is_staff = 1"] };
const banned = (u: Row) => !!u.banned_at && (!u.banned_until || u.banned_until > Date.now());
const stateTags = (u: Row) => html`${banned(u) && html`<span class="tag bad">Banned</span>`}${mailEnabled && !u.email_verified_at && html`<span class="tag">Not confirmed</span>`}`;
function memberPage(c: Ctx, error = "") {
  const q = c.q("name").slice(0, 60), sort = Object.hasOwn(SORTS, c.q("sort")) ? c.q("sort") : "new", state = Object.hasOwn(STATES, c.q("state")) ? c.q("state") : "", group = Number(c.q("group")) || 0;
  const like = `%${q.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`, groups = db.all("SELECT * FROM groups WHERE id <> ? ORDER BY id", GUEST), given = groups.filter((g) => !hasMore(c.access, g));
  const where = `u.deleted_at IS NULL AND (u.username_key LIKE ?1 ESCAPE '\\' OR u.email LIKE ?1 ESCAPE '\\') AND (?2 = 0 OR u.group_id = ?2 OR EXISTS (SELECT 1 FROM user_groups x WHERE x.user_id = u.id AND x.group_id = ?2)) AND ${STATES[state][1].replace(":now", String(Date.now()))}`;
  const total: number = db.value(`SELECT COUNT(*) FROM users u JOIN groups g ON g.id = u.group_id WHERE ${where}`, like, group);
  const list = db.all(`SELECT u.*, g.name group_name, g.is_staff FROM users u JOIN groups g ON g.id = u.group_id WHERE ${where} ORDER BY ${SORTS[sort][1]} LIMIT 30 OFFSET ?3`, like, group, (c.page - 1) * 30);
  return adminPage(c, tr("Members"), html`${problem(error)}
    <form class="panel form filter" action="/admin/members">${field({ label: tr("Name or email"), name: "name", type: "search", value: q })}
      ${select(tr("Group"), "group", [["0", tr("All groups")], ...groups.map((g): [number, string] => [g.id, tr(g.name)])], group)}
      ${select(tr("Status"), "state", Object.entries(STATES).map(([k, [l]]): [string, string] => [k, tr(l)]), state)}
      ${select(tr("Order"), "sort", Object.entries(SORTS).map(([k, [l]]): [string, string] => [k, tr(l)]), sort)}<button class="btn">Show</button></form>
    <div class="head tight"><p class="hint">${plural(total, "member", "members")}</p><details class="menu"><summary class="btn quiet">${icon("plus")}Add a member</summary><div class="wide">
      <form method="post" action="/admin/members/new">${field({ label: tr("Name"), name: "username", attrs: 'required maxlength="24" autocomplete="off"' })}${field({ label: tr("Email"), name: "email", type: "email", attrs: 'required autocomplete="off"' })}
        ${field({ label: tr("Password"), name: "password", type: "password", attrs: 'required minlength="10" autocomplete="new-password"', hint: tr("At least 10 characters. They can change it after logging in.") })}<button class="btn">Create the account</button></form></div></details></div>
    ${list.length ? html`<form method="post" action="/admin/members/bulk"><div class="panel scroll"><table class="rows"><thead><tr><th class="pick"><span class="sr">Choose</span></th><th>Name</th><th>Email</th><th>Group</th><th class="end">Posts</th><th>Joined</th><th>Last seen</th><th>Two-factor</th><th><span class="sr">Actions</span></th></tr></thead><tbody>${list.map((u) => html`<tr>
      <td class="pick">${u.id !== c.user!.id && mayChangeMember(c.access, u) && html`<input type="checkbox" name="member" value="${u.id}" aria-label="Choose ${u.username}">`}</td>
      <td><span class="who-cell">${avatar(u as any, "s")}<a href="/admin/members/${u.id}"><b>${u.username}</b></a>${stateTags(u)}</span></td><td>${u.email}</td><td>${u.is_staff ? html`<span class="tag team">${tr(u.group_name)}</span>` : tr(u.group_name)}</td>
      <td class="end">${fmt(u.post_count)}</td><td>${shortDate(u.created_at)}</td><td>${u.last_seen_at ? when(u.last_seen_at) : "–"}</td><td>${u.totp_at ? tr("On") : tr("Off")}</td>
      <td class="end"><a class="btn quiet small" href="/admin/members/${u.id}">Manage<span class="sr"> ${u.username}</span></a></td></tr>`)}</tbody></table></div>
      <div class="panel form bulk"><b>With the chosen members</b><select name="do" aria-label="What to do">${given.map((g) => html`<option value="group-${g.id}">${tr`Move to “${tr(g.name)}”`}</option>`)}${c.access.isStaff && html`<option value="ban">Ban for good</option><option value="unban">Lift the ban</option>`}</select>
        <input name="reason" maxlength="300" placeholder="Reason, for a ban" aria-label="Reason, for a ban"><button class="btn quiet" data-confirm="Do this with all chosen members?">Do it</button></div></form>` : html`<p class="empty panel">Nobody fits.</p>`}${
      c.req.method === "GET" && pager(c, c.page, Math.ceil(total / 30))}`);
}
/** Everything about one member in one place. */
function memberSheet(c: Ctx, u: Row, link = ""): Raw {
  const may = mayChangeMember(c.access, u), me = u.id === c.user!.id, g = db.get("SELECT * FROM groups WHERE id = ?", u.group_id)!;
  const given = db.all("SELECT * FROM groups WHERE id <> ? ORDER BY id", GUEST).filter((x) => !hasMore(c.access, x)), profile = url("member", u.id, u.username);
  const more = db.all("SELECT g.name FROM user_groups x JOIN groups g ON g.id = x.group_id WHERE x.user_id = ?", u.id), warnings: number = db.value("SELECT COUNT(*) FROM decisions WHERE user_id = ? AND kind = 'warning' AND withdrawn_at IS NULL", u.id);
  const inviter = u.invited_by && db.get("SELECT id, username FROM users WHERE id = ?", u.invited_by);
  const facts: [string, unknown][] = [[tr("Email"), html`${u.email}${mailEnabled && html` <span class="hint">(${u.email_verified_at ? tr("confirmed") : tr("not confirmed")})</span>`}`], [tr("Joined"), when(u.created_at)], [tr("Last seen"), u.last_seen_at ? when(u.last_seen_at) : "–"],
    [tr("Posts"), fmt(u.post_count)], [tr("Warnings"), fmt(warnings)], ...(inviter ? [[tr("Invited by"), userLink(inviter.id, inviter.username)] as [string, unknown]] : []), ...(more.length ? [[tr("Further groups"), more.map((x) => tr(x.name)).join(", ")] as [string, unknown]] : [])];
  return adminPage(c, u.username, html`<p class="up-link"><a href="/admin/members">All members</a></p>
    ${link && html`<div class="note ok"><p><b>Password reset link</b>, valid for 24 hours. It is only shown this once.</p><p><code>${link}</code></p></div>`}
    <section class="panel sheet-head">${avatar(u as any, "l")}<div><h2>${u.username} ${g.is_staff ? html`<span class="tag team">${tr(g.name)}</span>` : html`<span class="tag">${tr(g.name)}</span>`}${stateTags(u)}</h2>
      <dl class="known">${facts.map(([l, v]) => html`<div><dt>${l}</dt><dd>${v as Raw}</dd></div>`)}</dl></div>
      <p class="row"><a class="btn quiet" href="${profile}">Profile</a><a class="btn quiet" href="/search?author=${encodeURIComponent(u.username)}">Posts</a></p></section>
    ${!may && html`<p class="note">You can look at this account, but not change it, because it has more rights than yours.</p>`}
    <div class="duo">
      <section class="panel form"><h2>Group</h2>${me ? html`<p class="hint">You can't change your own group. That way there is always an administrator left.</p>` : !may ? html`<p>${tr(g.name)}</p>` : html`<form method="post" action="/admin/members/${u.id}/group"><input type="hidden" name="back" value="1">
        <div class="field"><label for="m-group">Main group</label><select id="m-group" name="group">${given.map((x) => html`<option value="${x.id}"${x.id === u.group_id && raw(" selected")}>${tr(x.name)}</option>`)}</select><small>It decides the rights. Further groups are added on the page of the group.</small></div><button class="btn">Save group</button></form>`}</section>
      <section class="panel form"><h2>Name</h2><p>${u.username}</p>${may && html`<a class="btn quiet" href="/admin/members/${u.id}/name">Change the name</a>`}</section>
      <section class="panel form"><h2>Login</h2><p class="hint">You never see a password. With a link, the member sets a new one.</p>
        ${may ? html`<form method="post" action="/admin/members/${u.id}/link"><input type="hidden" name="back" value="1"><button class="btn quiet">Create a password link</button></form>` : ""}
        <p class="gap-top">Two-factor login: <b>${u.totp_at ? tr("On") : tr("Off")}</b></p>${may && u.totp_at && !me ? html`<form method="post" action="/admin/members/${u.id}/2fa" data-confirm="Turn off two-factor login for ${u.username}? Make sure it is really them asking."><input type="hidden" name="back" value="1"><button class="btn quiet">Turn off</button></form>` : ""}</section>
      ${may && !me && html`<section class="panel form"><h2>Email address</h2><form method="post" action="/admin/members/${u.id}/email">${field({ label: tr("Address"), name: "email", type: "email", value: u.email, attrs: 'required maxlength="200" autocomplete="off"' })}
        ${mailEnabled && html`<label class="check"><input type="checkbox" name="sure"> I know that it is theirs: no confirmation needed</label>`}<button class="btn quiet">Save address</button></form></section>`}
      ${c.access.isStaff && !g.is_staff && !me && html`<section class="panel form"><h2>Ban</h2>${banned(u) ? html`<p>Banned ${u.banned_until ? html`until ${shortDate(u.banned_until)}` : tr("for good")}. Reason: ${u.ban_reason}</p><form method="post" action="/member/${u.id}/unban"><button class="btn quiet">Lift the ban</button></form>`
        : html`<form method="post" action="/member/${u.id}/ban">${field({ label: tr("Reason"), name: "reason", attrs: 'required maxlength="300"', hint: tr("The member reads it.") })}${select(tr("For how long"), "days", [["1", tr("1 day")], ["7", tr("7 days")], ["30", tr("30 days")], ["0", tr("For good")]], "7")}
          <div class="row"><button class="btn danger">Ban</button><a class="btn quiet" href="/member/${u.id}/warn">Warn instead</a></div></form>`}</section>`}
      ${may && !me && c.access.isAdmin && html`<section class="panel form"><h2>Delete the account</h2><p class="hint">The account, the profile and private data are removed for good. Posts stay without a name, unless you remove them, too.</p>
        <form method="post" action="/admin/members/${u.id}/delete" data-confirm="Delete the account of ${u.username} for good? This can't be undone."><label class="check"><input type="checkbox" name="posts"> Remove their posts, too</label><button class="btn danger">Delete the account</button></form></section>`}
    </div>`, false);
}
get("/admin/members", (c) => { c.needAdmin(); return c.html(memberPage(c)); });
post("/admin/members/new", async (c) => {
  const me = c.needAdmin(), f = await c.form(), name = f.str("username", 24);
  const made = await createUser(name, f.str("email", 200).toLowerCase(), f.str("password", 200));
  if (!made.id) return c.html(memberPage(c, made.error), 422);
  logAction(me.id, "Member added", name, url("member", made.id, name));
  return c.redirect(`/admin/members/${made.id}`, tr`${name} has an account now.`);
});
get("/admin/members/:id", (c) => { c.needAdmin(); return c.html(memberSheet(c, memberOr404(c))); });
post("/admin/members/bulk", async (c) => {
  const me = c.needAdmin(), f = await c.form(), what = f.str("do"), reason = f.str("reason", 300), ids = [...new Set(f.all("member").map(Number))].filter((n) => n > 0 && n !== me.id).slice(0, 100);
  const g = what.startsWith("group-") ? db.get("SELECT * FROM groups WHERE id = ? AND id <> ?", Number(what.slice(6)), GUEST) : undefined;
  if (!ids.length) return c.redirect("/admin/members", "Nobody was chosen.");
  if (g) mustMayGive(c.access, g); else if (!["ban", "unban"].includes(what)) throw notFound(); else if (!c.access.isStaff) throw forbidden();
  if (what === "ban" && !reason) return c.html(memberPage(c, "Give a reason for the ban."), 422);
  let done = 0;
  for (const id of ids) {
    const u = db.get("SELECT u.*, g.is_staff FROM users u JOIN groups g ON g.id = u.group_id WHERE u.id = ? AND u.deleted_at IS NULL", id);
    if (!u || !mayChangeMember(c.access, u) || (!g && u.is_staff)) continue;
    if (g) { if (u.group_id === g.id) continue; db.run("UPDATE users SET group_id = ? WHERE id = ?", g.id, u.id); logAction(me.id, `Group changed: ${g.name}`, u.username, url("member", u.id, u.username)); }
    else if (what === "ban") { if (banned(u)) continue; ban(u, me.id, 0, reason); }
    else { if (!banned(u)) continue; unban(u, me.id); }
    done++;
  }
  return c.redirect("/admin/members", done === ids.length ? tr`Done for ${plural(done, "member", "members")}.` : tr`Done for ${done} of ${ids.length}. The others were already like that or are out of your reach.`);
});
post("/admin/members/:id/email", async (c) => {
  const me = c.needAdmin(), u = memberOr404(c), f = await c.form(), email = f.str("email", 200).toLowerCase();
  if (u.id === me.id) return c.redirect("/account");
  mustMayChange(c.access, u);
  if (email === u.email) return c.redirect(`/admin/members/${u.id}`);
  const error = checkEmail(email);
  if (error) throw new HttpError(422, error);
  db.run("UPDATE users SET email = ?, email_verified_at = ? WHERE id = ?", email, f.has("sure") || !mailEnabled ? Date.now() : null, u.id);
  db.run("DELETE FROM sessions WHERE user_id = ?", u.id);
  logAction(me.id, "Email address changed", u.username, url("member", u.id, u.username));
  return c.redirect(`/admin/members/${u.id}`, tr`The address of ${u.username} is changed. They have to log in again.`);
});
post("/admin/members/:id/delete", async (c) => {
  const me = c.needAdmin(), u = memberOr404(c), f = await c.form();
  if (!c.access.isAdmin || u.id === me.id) throw forbidden();
  mustMayChange(c.access, u);
  if (isLastAdmin(u)) throw new HttpError(422, "This is the only administrator. Appoint someone else first.");
  await deleteUser(u, f.has("posts"));
  logAction(me.id, "Account deleted", u.username);
  return c.redirect("/admin/members", tr`The account of ${u.username} is deleted.`);
});
post("/admin/members/:id/group", async (c) => {
  const me = c.needAdmin();
  const u = memberOr404(c);
  const f = await c.form(), g = db.get("SELECT * FROM groups WHERE id = ? AND id <> ?", f.int("group"), GUEST);
  if (u.id === me.id) throw new HttpError(403, "You can't change your own group. That way there is always an administrator left.");
  if (!g) throw notFound("This group doesn't exist.");
  mustMayChange(c.access, u);
  mustMayGive(c.access, g);
  db.run("UPDATE users SET group_id = ? WHERE id = ?", g.id, u.id);
  logAction(me.id, `Group changed: ${g.name}`, u.username, url("member", u.id, u.username));
  return c.redirect(f.has("back") ? `/admin/members/${u.id}` : "/admin/members", tr`${u.username} is now in “${tr(g.name)}”.`);
});
post("/admin/members/:id/link", (c) => {
  const me = c.needAdmin();
  const u = memberOr404(c);
  mustMayChange(c.access, u);
  const base = config.baseUrl.replace(/\/$/, "") || `http://${c.req.headers.host}`;
  logAction(me.id, "Password link created", u.username, url("member", u.id, u.username));
  return c.html(memberSheet(c, u, `${base}/reset/${createReset(u.id)}`));
});

post("/admin/members/:id/2fa", (c) => {
  const me = c.needAdmin();
  const u = memberOr404(c);
  if (u.id === me.id) return c.redirect("/account/security");
  mustMayChange(c.access, u);
  disable(u);
  logAction(me.id, "Two-factor login turned off", u.username, url("member", u.id, u.username));
  return c.redirect(`/admin/members/${u.id}`, tr`Two-factor login is off for ${u.username}.`);
});

/* ---------- Groups ---------- */

const GROUP_COLORS = ["None", "Red", "Orange", "Green", "Teal", "Blue", "Violet"];
const groupPage = (c: Ctx, error = "") => adminPage(c, tr("Groups"), html`${problem(error)}<div class="panel scroll"><table class="rows"><thead><tr><th>Group</th><th class="end">Members</th><th>Team</th><th>Uploads</th><th><span class="sr">Actions</span></th></tr></thead><tbody>
  ${db.all("SELECT g.*, (SELECT COUNT(*) FROM users WHERE group_id = g.id AND deleted_at IS NULL) + (SELECT COUNT(*) FROM user_groups WHERE group_id = g.id) n FROM groups g ORDER BY id").map((g) => html`<tr>
    <td><b class="${g.color ? `gc-${g.color}` : ""}">${g.builtin ? tr(g.name) : g.name}</b>${g.areas && html` <span class="tag">Limited administrators</span>`}</td>
    <td class="end">${g.id === GUEST ? "–" : html`<a href="/admin/members?group=${g.id}">${fmt(g.n)}</a>`}</td><td>${g.is_staff ? tr("Yes") : tr("No")}</td>
    <td>${g.id === GUEST ? "–" : g.file_mb ? tr`${g.file_mb} MB per file, ${fmt(g.quota_mb)} MB in total` : tr("None")}</td>
    <td class="end"><span class="row-acts">${!g.builtin && html`<a class="act" href="/admin/groups/${g.id}">Members and joining<span class="sr"> of ${g.name}</span></a>`}
      ${g.id !== GUEST && html`<a class="act" href="/admin/groups/${g.id}/limits">Colour and uploads<span class="sr"> of ${tr(g.name)}</span></a>`}
      ${g.id === GUEST ? "" : g.is_admin ? html`<span class="hint">All permissions</span>` : html`<a class="act" href="/admin/groups/${g.id}/rights">Permissions<span class="sr"> of ${tr(g.name)}</span></a>`}
      ${!g.builtin && html`<form method="post" action="/admin/groups/${g.id}/delete" data-confirm="Delete group “${g.name}”?"><button class="act bad">Delete<span class="sr"> ${g.name}</span></button></form>`}</span></td></tr>`)}</tbody></table></div>
  <form method="post" class="panel form"><h2>New group</h2>${field({ label: tr("Name"), name: "name", attrs: 'required maxlength="40"' })}
    <label class="check"><input type="checkbox" name="staff"> Staff: can ban members and moderates every forum that isn't set up differently</label>
    <button class="btn">Create group</button></form><p class="hint">What a group can do in a forum is set on that forum's page, and everything else under “Permissions”. Open a group to add members or to let people join. Members can be in several groups and have the rights of all of them.</p>`);
get("/admin/groups/:id/limits", (c) => {
  c.needAdmin();
  const g = db.get("SELECT * FROM groups WHERE id = ?", c.id);
  if (!g || g.id === GUEST) throw notFound();
  return c.html(adminPage(c, tr`Colour and uploads of “${tr(g.name)}”`, html`<p class="up-link"><a href="/admin/groups">All groups</a></p><form method="post" action="/admin/groups/${g.id}/limits" class="panel form">
    ${select(tr("Name colour"), "color", GROUP_COLORS.map((x, i): [number, string] => [i, tr(x)]), g.color)}
    ${field({ label: tr("MB per file"), name: "file", type: "number", value: g.file_mb, attrs: 'min="0" max="500"', hint: tr("0 means that members of this group can't upload anything.") })}
    ${field({ label: tr("MB in total"), name: "quota", type: "number", value: g.quota_mb, attrs: 'min="0" max="1000000"', hint: tr("For everything one member has uploaded.") })}<button class="btn">Save</button></form>`, false));
});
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
