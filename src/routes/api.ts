/** The API for other programs. The list of calls below is also the documentation. */
import { api, get, HttpError, notFound, forbidden, lines, oneLine, Redirect, type Ctx, type Res } from "../http.ts";
import { html, type Raw } from "../html.ts";
import { db, type Row } from "../db.ts";
import { config } from "../config.ts";
import * as X from "../attached.ts";
import * as files from "../files.ts";
import { uploads } from "./writing.ts";
import { fieldsOf, needsFiles, readValues, valuesOf, type Values } from "../areas.ts";
import * as F from "../forum.ts";
import { forumJson, iso, memberJson, postJson, topicJson } from "../json.ts";
import { SCOPES } from "../keys.ts";
import * as M from "../moderation.ts";
import * as P from "../posting.ts";
import { MAX_ANSWER, sentFor, type Question } from "../questions.ts";
import { absolute } from "../seo.ts";
import { settings } from "../settings.ts";
import { Limiter, MIN } from "../util.ts";
import { layout } from "../views/layout.ts";
import { postOr404, topicOr404 } from "./forums.ts";
import { sendTo } from "./people.ts";

export const API_VERSION = "1";
const perMember = new Limiter(120, MIN);

/** The fields of a request, with clear messages when something has the wrong type. */
class Input {
  private readonly data: Record<string, unknown>;
  constructor(data: Record<string, unknown>) { this.data = data; }
  has(k: string) { return this.data[k] !== undefined; }
  any(k: string): unknown { return this.data[k]; }
  private is<T>(k: string, type: string, what: string, empty: T): T {
    const v = this.data[k];
    if (v === undefined || v === null) return empty;
    if (typeof v !== type) throw new HttpError(422, `“${k}” must be ${what}.`);
    return v as T;
  }
  str(k: string, max = 400) { return oneLine(this.is(k, "string", "a text", ""), max); }
  text(k: string) { return lines(this.is(k, "string", "a text", "")); }
  bool(k: string) { return this.is(k, "boolean", "true or false", false); }
  int(k: string) { const n = this.is(k, "number", "a whole number", 0); if (!Number.isSafeInteger(n)) throw new HttpError(422, `“${k}” must be a whole number.`); return n; }
  /** Names or numbers with a value each. */
  map(k: string): Record<string, string> {
    const v = this.data[k] ?? {};
    if (typeof v !== "object" || Array.isArray(v)) throw new HttpError(422, `“${k}” must be an object.`);
    return Object.fromEntries(Object.entries(v as object).slice(0, 50).map(([n, x]) => {
      if (x !== null && !["string", "number", "boolean"].includes(typeof x)) throw new HttpError(422, `“${k}” may only contain texts, numbers, true and false.`);
      return [n, x === null ? "" : lines(String(x))];
    }));
  }
  list(k: string, type: "number" | "string"): any[] {
    const v = this.data[k] ?? [];
    if (!Array.isArray(v) || v.length > 100 || v.some((x) => typeof x !== type)) throw new HttpError(422, `“${k}” must be a list of ${type}s.`);
    return v;
  }
}
async function input(c: Ctx): Promise<Input> {
  const s = (await c.raw(400_000)).toString("utf8");
  try {
    const v = JSON.parse(s || "{}");
    if (v && typeof v === "object" && !Array.isArray(v)) return new Input(v);
  } catch { /* the same message as below */ }
  throw new HttpError(400, "The request must contain a JSON object.");
}

type Type = "integer" | "string" | "boolean" | "array" | "object";
type Fields = Record<string, [type: Type, about: string, required?: true]>;
interface Call { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; scope?: keyof typeof SCOPES | ""; about: string; query?: Fields; body?: Fields; gives: string; fn: (c: Ctx, f: Input) => unknown | Promise<unknown> }
export const calls: Call[] = [];
/** `scope` is what a key needs. An empty one means that public things can be read without any key. */
function call(x: Call) {
  calls.push(x);
  api(x.method, "/api/v1" + x.path, async (c): Promise<Res> => {
    if (c.badKey) throw new HttpError(401, "This key doesn't exist, has expired, or its member is banned.");
    if (x.scope) {
      c.need();
      if (!c.access.allows(x.scope)) throw forbidden(`This key isn't allowed to do that. It needs “${x.scope}”.`);
    }
    if (c.user) {
      const key = String(c.user.id);
      if (perMember.blocked(key)) { const r = c.json({ error: "Too many requests. The limit is 120 a minute." }, 429); r.headers["Retry-After"] = "60"; return r; }
      perMember.hit(key);
    }
    if (x.method !== "GET" && c.access.paused) throw forbidden("Your team rights are on hold until you set up two-factor login.");
    try {
      const out = await x.fn(c, x.body ? await input(c) : new Input({}));
      return out === undefined ? { status: 204, headers: {}, body: "" } : c.json(out, x.method === "POST" ? 201 : 200);
    } catch (e) {
      // A merged topic has moved
      const to = e instanceof Redirect && /^\/topic\/(\d+)$/.exec(e.to);
      if (to) return { status: 308, headers: { Location: c.path.replace(/\/topics\/\d+/, `/topics/${to[1]}`) }, body: "" };
      throw e;
    }
  });
}
const PAGING: Fields = { page: ["integer", "Which page, starting with 1"], per_page: ["integer", "How many per page, up to 100. Usually 25"] };
const perPage = (c: Ctx) => Math.min(Math.max(1, parseInt(c.q("per_page")) || 25), 100);
/** One more than needed is read, to know whether there is a next page. */
function paged(c: Ctx, name: string, read: (limit: number, offset: number) => Row[], show: (r: Row) => unknown) {
  const n = perPage(c), list = read(n + 1, (c.page - 1) * n);
  return { [name]: list.slice(0, n).map(show), page: c.page, more: list.length > n };
}
const member = (c: Ctx) => c.user!.id as number;
const one = (c: Ctx, id: number) => F.topicList(c.access, `t.id = ${Math.trunc(id)}`, "t.id", 1)[0];

/* ---------- Forum and member ---------- */

call({ method: "GET", path: "", about: "Name and version of this forum", gives: "name, tagline, api_version, url", fn: () => ({ name: settings().name, tagline: settings().tagline, api_version: API_VERSION, url: config.siteUrl }) });
call({ method: "GET", path: "/me", scope: "read", about: "The member this key belongs to", gives: "A member, with email and what the key may do", fn: (c) => ({ ...memberJson(c.user!, c.access), email: c.user!.email, scopes: [...c.access.scopes!], unread: { notifications: F.unreadNotices(c.access), messages: c.access.allows("messages") ? F.unreadConversations(member(c)) : null } }) });
call({ method: "GET", path: "/forums", about: "All categories and forums you can see", gives: "forums", fn: (c) => {
  const seen = new Set(c.access.forums());
  return { forums: [...c.access.nodes.values()].filter((n) => seen.has(n.id) || (n.type === "category" && [...seen].some((id) => c.access.nodes.get(id)!.parent_id === n.id))).map((n) => forumJson(n, c.access)) };
} });
call({ method: "GET", path: "/forums/:id", about: "One forum", gives: "A forum", fn: (c) => { if (!c.access.can("view", c.id)) throw notFound("This forum doesn't exist, or you're not allowed to see it."); return forumJson(c.access.nodes.get(c.id)!, c.access); } });
call({ method: "GET", path: "/labels", about: "All labels", gives: "labels", fn: () => ({ labels: F.labels().map((l) => ({ id: l.id, name: l.name })) }) });
call({ method: "GET", path: "/members/:id", about: "One member", gives: "A member", fn: (c) => { const u = db.get("SELECT * FROM users WHERE id = ? AND deleted_at IS NULL", c.id); if (!u) throw notFound("This member doesn't exist."); return memberJson(u, c.access); } });

/* ---------- Topics ---------- */

const ORDER: Record<string, string> = { active: "t.last_post_id DESC", new: "t.id DESC", votes: "t.vote_count DESC, t.id DESC" };
call({ method: "GET", path: "/topics", about: "Topics, those with the latest replies first", gives: "topics, page, more",
  query: { forum: ["integer", "Only from this forum"], label: ["integer", "Only with this label"], author: ["integer", "Only by this member"], sort: ["string", "active, new or votes"], ...PAGING },
  fn: (c) => {
    let where = F.visibleTopics(c.access);
    if (c.q("forum")) where += ` AND t.forum_id = ${Number(c.q("forum")) || 0}`;
    if (c.q("author")) where += ` AND t.user_id = ${Number(c.q("author")) || 0}`;
    if (c.q("label")) where += ` AND EXISTS (SELECT 1 FROM topic_labels x WHERE x.topic_id = t.id AND x.label_id = ${Number(c.q("label")) || 0})`;
    const order = Object.hasOwn(ORDER, c.q("sort")) ? ORDER[c.q("sort")] : ORDER.active;
    return paged(c, "topics", (n, o) => F.topicList(c.access, where, order, n, o), (t) => topicJson(t, c.access));
  } });
call({ method: "GET", path: "/topics/:id", about: "One topic, without its posts", gives: "A topic", fn: (c) => topicJson(one(c, topicOr404(c, c.id).id), c.access) });
const EXTRAS: Fields = { summary: ["string", "A few sentences about an article or blog entry, up to 300 characters"], fields: ["object", "For databases: names or numbers of the fields with their values. See the call for one forum"] };
const SHELF: Fields = { files: ["array", "For albums and downloads: keys of uploaded files, in their order"], captions: ["array", "Texts below the pictures of an album, in the same order"], version: ["string", "For downloads: the version, for example 1.0"], link: ["string", "For downloads: where the files lie, if not here"] };
/** Pictures of an album, or a version with its files. */
function attachedFrom(f: Input, kind: string, before?: X.Attached): X.Attached | undefined {
  if (!needsFiles(kind)) return undefined;
  const captions = f.list("captions", "string") as string[], keys = f.has("files") || !before ? f.list("files", "string") as string[] : before.items!.map((i) => i.key);
  const items = keys.map((key, i) => ({ key, note: f.has("captions") ? oneLine(captions[i] ?? "", 400) : before?.items?.find((x) => x.key === key)?.note ?? "" }));
  return kind === "gallery" ? { items } : { items, version: { name: f.has("version") || !before ? f.str("version", 100) : before.version?.name ?? "", link: f.has("link") || !before ? f.str("link", 600) : before.version?.link ?? "" } };
}
/** Fields of a database entry. What isn't sent stays as it was. */
function valuesFrom(f: Input, forum: number, before: Values = {}): Values {
  const sent = f.map("fields"), all = fieldsOf(forum), unknown = Object.keys(sent).find((k) => !all.some((x) => String(x.id) === k || x.title === k));
  if (unknown) throw new HttpError(422, `There is no field “${unknown}” here.`);
  const r = readValues(all, (x) => sent[x.id] ?? sent[x.title] ?? before[x.id] ?? "");
  if (r.error) throw new HttpError(422, r.error);
  return r.values;
}
/** One text per question. Numbers, true and false may come as such, several answers as a list. */
function answersFrom(f: Input, questions: Question[]): string[] {
  const sent = f.any("answers") ?? [], simple = (x: unknown) => ["string", "number", "boolean"].includes(typeof x);
  if (!Array.isArray(sent) || sent.length > 50 || sent.some((x) => x !== null && !simple(x) && !(Array.isArray(x) && x.length <= 50 && x.every(simple)))) throw new HttpError(422, "“answers” must be a list with one answer per question.");
  return questions.map((q, i) => sentFor(q, [sent[i] ?? ""].flat().map((x) => lines(String(x)))).slice(0, MAX_ANSWER(q)));
}
const NEW_TOPIC: Fields = { forum: ["integer", "Where to start it", true], title: ["string", "3 to 120 characters", true], text: ["string", "The first post, as Markdown. Only albums can do without", true], labels: ["array", "Up to three label numbers"], answers: ["array", "Answers to the questions of the forum, in their order. A list for “several”, true for “check”"], ...EXTRAS, ...SHELF };
call({ method: "POST", path: "/topics", scope: "write", about: "Start a topic. New members' topics may have to wait for a moderator: then “state” is “waiting”", body: NEW_TOPIC, gives: "The new topic",
  fn: (c, f) => {
    const u = c.needConfirmed(), forum = f.int("forum");
    if (!c.access.can("topic", forum)) throw forbidden("You can't start topics in this forum.");
    const questions = P.questionsOf(c.access.nodes.get(forum)), answers = answersFrom(f, questions);
    const v = { forum, title: f.str("title"), body: f.text("text"), labels: f.list("labels", "number") as number[], answers, question: "", options: [], summary: f.text("summary"), values: valuesFrom(f, forum), attached: attachedFrom(f, c.access.nodes.get(forum)?.kind) }, body = P.withAnswers(questions, answers, v.body);
    const error = P.topicProblem(c.access, v, body, questions);
    if (error) throw new HttpError(422, error);
    P.throttle(c.access);
    const id = F.createTopic(forum, u.id, v.title, body, { labelIds: v.labels, pending: F.needsApproval(c.access, forum, P.allText(v, body)), summary: v.summary, values: v.values, attached: v.attached });
    return topicJson(one(c, id), c.access);
  } });
call({ method: "PATCH", path: "/topics/:id", scope: "write", about: "Change a topic. Pinning, locking and moving are for moderators", gives: "The topic",
  body: { title: ["string", "New title"], labels: ["array", "New label numbers"], pinned: ["boolean", "Keep it at the top"], locked: ["boolean", "No more replies"], forum: ["integer", "Move it to this forum"], reveal: ["boolean", "Needed when a private topic moves to where others can read it"], ...EXTRAS, ...SHELF },
  fn: (c, f) => {
    const u = c.needConfirmed(), t = topicOr404(c, c.id), first = db.get("SELECT * FROM posts WHERE id = ?", t.first_post_id)!;
    const mod = c.access.can("moderate", t.forum_id), log = (what: string) => F.logAction(u.id, `Topic ${what}`, t.title, `/topic/${t.id}`, t.forum_id);
    if (["pinned", "locked", "forum"].some((k) => f.has(k)) && !mod) throw forbidden("Only moderators can pin, lock and move.");
    if (f.has("forum") && !c.access.can("moderate", f.int("forum"))) throw forbidden("You can't move topics to that forum.");
    if (f.has("forum") && !f.bool("reveal") && F.reveals(t, { forum_id: f.int("forum") })) throw new HttpError(422, "This topic is private, and others could read it there. Send “reveal” if that is intended.");
    const title = f.has("title") ? f.str("title") : undefined, labels = f.list("labels", "number") as number[], pinned = f.bool("pinned"), locked = f.bool("locked");
    const extras = { summary: f.has("summary") ? f.text("summary") : undefined, values: f.has("fields") ? valuesFrom(f, t.forum_id, valuesOf([t.id]).get(t.id)) : undefined, attached: Object.keys(SHELF).some((k) => f.has(k)) ? attachedFrom(f, c.access.nodes.get(t.forum_id)!.kind, X.attachedOf(first.id)) : undefined };
    if (title !== undefined || f.has("labels") || extras.summary !== undefined || extras.values || extras.attached) {
      if (!P.mayChange(c.access, first, t)) throw forbidden();
      const error = P.editProblem(c.access, first, t, title, first.body, labels, extras);
      if (error) throw new HttpError(422, error);
      db.tx(() => { if (title !== undefined) F.editPost(first, t, u.id, first.body, title); if (f.has("labels")) F.setLabels(t.id, labels); F.setExtras(t.id, extras); if (extras.attached) F.editAttached(first, t, u.id, extras.attached); });
      if (t.user_id !== u.id) log("changed");
    }
    for (const [k, on, yes, no] of [["pinned", pinned, "pinned", "unpinned"], ["locked", locked, "locked", "unlocked"]] as const) {
      if (f.has(k) && !!t[k] !== on) { db.run(`UPDATE topics SET ${k} = ? WHERE id = ?`, on ? 1 : 0, t.id); log(on ? yes : no); }
    }
    if (f.has("forum") && f.int("forum") !== t.forum_id) { F.moveTopic(t, f.int("forum")); log("moved"); }
    return topicJson(one(c, t.id), c.access);
  } });
call({ method: "DELETE", path: "/topics/:id", scope: "moderate", about: "Remove a topic. The author reads the reason", body: { reason: ["string", "Why. Required for topics of others"] }, gives: "",
  fn: (c, f) => {
    const u = c.needConfirmed(), t = topicOr404(c, c.id), reason = f.text("reason").slice(0, 1000);
    if (!c.access.can("moderate", t.forum_id)) throw forbidden();
    if (t.deleted_at && !t.pending) throw new HttpError(409, "This topic was already removed.");
    if (!reason && t.user_id !== u.id) throw new HttpError(422, "Give a reason. The author will read it.");
    M.removeTopic(t, u.id, reason);
  } });
for (const [method, on] of [["PUT", true], ["DELETE", false]] as const) {
  call({ method, path: "/topics/:id/follow", scope: "write", about: on ? "Follow a topic and hear about replies" : "Stop following", gives: "", fn: (c) => { F.follow(c.needConfirmed().id, topicOr404(c, c.id).id, on); } });
}

/* ---------- Posts ---------- */

const postRow = (c: Ctx, id: number) => postJson(db.get("SELECT * FROM posts WHERE id = ?", id)!, c.user?.id);
call({ method: "GET", path: "/topics/:id/posts", about: "The posts of a topic, oldest first", query: { after: ["integer", "Only posts with a higher number. Good for asking what is new"], order: ["string", "“votes” for the best answers first"], ...PAGING }, gives: "posts, page, more",
  fn: (c) => { const t = topicOr404(c, c.id); return paged(c, "posts", (n, o) => db.all("SELECT p.*, u.username FROM posts p JOIN users u ON u.id = p.user_id WHERE p.topic_id = ? AND p.deleted_at IS NULL AND p.id > ? ORDER BY " + (c.q("order") === "votes" ? F.bestOrder(t) : "p.id") + " LIMIT ? OFFSET ?", t.id, Number(c.q("after")) || 0, n, o), (p) => postJson(p, c.user?.id)); } });
call({ method: "POST", path: "/topics/:id/posts", scope: "write", about: "Reply to a topic", body: { text: ["string", "Markdown", true], stars: ["integer", "For downloads: a rating from 1 to 5. Everybody can give one"] }, gives: "The new post",
  fn: (c, f) => {
    const u = c.needConfirmed(), t = topicOr404(c, c.id), body = f.text("text"), stars = f.has("stars") ? f.int("stars") : undefined;
    if (!P.mayReply(c.access, t)) throw forbidden(P.whyNoReply(c.access, t));
    if (stars !== undefined && (stars < 1 || stars > 5)) throw new HttpError(422, "“stars” must be a whole number from 1 to 5.");
    if (stars && !P.mayRate(c.access, t)) throw forbidden("You can't rate this download, or have done it already.");
    const error = P.replyProblem(c.access, t, body);
    if (error) throw new HttpError(422, error);
    P.throttle(c.access);
    return postRow(c, F.createReply(t, u.id, body, F.needsApproval(c.access, t.forum_id, body), stars ? { stars } : undefined));
  } });
call({ method: "POST", path: "/topics/:id/versions", scope: "write", about: "Publish a new version of a download. Those who follow it hear about it", gives: "The post that announces the version",
  body: { version: ["string", "For example 1.1", true], text: ["string", "What is new, as Markdown", true], files: ["array", "Keys of uploaded files"], link: ["string", "Where the files lie, if not here"] },
  fn: (c, f) => {
    const u = c.needConfirmed(), t = topicOr404(c, c.id), body = f.text("text"), attached = attachedFrom(f, "downloads")!;
    if (!P.mayRelease(c.access, t)) throw forbidden("You can't publish versions here.");
    const error = P.versionProblem(c.access, t, body, attached);
    if (error) throw new HttpError(422, error);
    P.throttle(c.access);
    return postRow(c, F.createReply(t, u.id, body, F.needsApproval(c.access, t.forum_id, `${body} ${X.attachedText(attached)}`), attached));
  } });
call({ method: "POST", path: "/files", scope: "write", about: "Upload a file. Send its content as the body, not as JSON. It is deleted after a week if nothing uses it", query: { name: ["string", "Name of the file with its ending"] }, gives: "key, name, url, and text to put into a post",
  fn: async (c) => {
    const u = c.needConfirmed(), data = await c.raw(c.access.fileMb * files.MB);
    if (uploads.blocked(String(u.id))) throw new HttpError(429, "You've uploaded a lot in the last hour. Try again later.");
    uploads.hit(String(u.id));
    const r = files.store(c.access, c.q("name"), data);
    if (typeof r === "string") throw new HttpError(422, r);
    return { key: r.key, name: r.name, url: absolute(files.href(r)), text: files.markdown(r) };
  } });
call({ method: "GET", path: "/posts/:id", about: "One post", gives: "A post", fn: (c) => postRow(c, postOr404(c).p.id) });
call({ method: "PATCH", path: "/posts/:id", scope: "write", about: "Change the text of a post. The old text stays in its history", body: { text: ["string", "Markdown", true] }, gives: "The post",
  fn: (c, f) => {
    const u = c.needConfirmed(), { p, t } = postOr404(c), body = f.text("text");
    if (!P.mayEdit(c.access, p, t)) throw forbidden();
    const error = P.editProblem(c.access, p, t, undefined, body, []);
    if (error) throw new HttpError(422, error);
    F.editPost(p, t, u.id, body);
    if (p.user_id !== u.id && !p.wiki) F.logAction(u.id, "Post edited", t.title, `/post/${p.id}`, t.forum_id);
    return postRow(c, p.id);
  } });
call({ method: "DELETE", path: "/posts/:id", scope: "write", about: "Delete a post of your own, or remove one as a moderator. The first post goes with its topic", body: { reason: ["string", "Why. Required for posts of others"] }, gives: "",
  fn: (c, f) => {
    const u = c.needConfirmed(), { p, t } = postOr404(c), reason = f.text("reason").slice(0, 1000);
    if (!P.mayDelete(c.access, p, t)) throw forbidden();
    if (!reason && p.user_id !== u.id) throw new HttpError(422, "Give a reason. The author will read it.");
    M.removePost(p, t, u.id, reason);
  } });
const reacted = (c: Ctx, type: string) => {
  const u = c.needConfirmed(), { p, t } = postOr404(c), old = db.value("SELECT type FROM reactions WHERE post_id = ? AND user_id = ?", p.id, u.id) ?? "";
  if (p.user_id === u.id || p.deleted_at) throw forbidden("You can't react to this post.");
  if (type && !c.access.fine("react", t.forum_id)) throw forbidden("You can't react in this forum.");
  if (type && !Object.hasOwn(F.REACTIONS, type)) throw new HttpError(422, `Unknown reaction. Possible are ${Object.keys(F.REACTIONS).join(", ")}.`);
  if (old !== type) F.react(p, u.id, type || old);
  return postRow(c, p.id);
};
call({ method: "PUT", path: "/posts/:id/reaction", scope: "write", about: "React to a post", body: { type: ["string", Object.keys(F.REACTIONS).join(", "), true] }, gives: "The post", fn: (c, f) => { if (!f.str("type")) throw new HttpError(422, "Name a reaction in “type”."); return reacted(c, f.str("type")); } });
call({ method: "DELETE", path: "/posts/:id/reaction", scope: "write", about: "Take the reaction back", gives: "The post", fn: (c) => reacted(c, "") });
for (const [method, on] of [["PUT", true], ["DELETE", false]] as const) {
  call({ method, path: "/posts/:id/solution", scope: "write", about: on ? "Mark a reply as the solution. For the author of the topic and moderators" : "Take the mark back", gives: "The topic",
    fn: (c) => {
      const u = c.needConfirmed(), { p, t } = postOr404(c);
      if (!P.maySolve(c.access, t) || p.id === t.first_post_id || p.deleted_at) throw forbidden();
      if ((t.solution_id === p.id) !== on) F.setSolution(t, p, u.id);
      return topicJson(one(c, t.id), c.access);
    } });
}
for (const [method, on] of [["PUT", true], ["DELETE", false]] as const) {
  call({ method, path: "/posts/:id/vote", scope: "write", about: on ? "Vote for an answer, in forums with “answer_votes”" : "Take the vote back", gives: "The post",
    fn: (c) => {
      const u = c.needConfirmed(), { p, t } = postOr404(c);
      if (!P.mayVoteFor(c.access, p, t)) throw forbidden("You can't vote for this post.");
      F.votePost(u.id, p.id, on);
      return postRow(c, p.id);
    } });
}
call({ method: "GET", path: "/search", about: "Search in titles and texts", query: { q: ["string", "What to look for. Can be left out if you name an author"], forum: ["integer", "Only in this forum and those below it"], author: ["string", "Name of the member who wrote it"], label: ["integer", "Only topics with this label"], from: ["string", "First day, as 2026-12-24"], to: ["string", "Last day"], state: ["string", F.SEARCH_STATE.join(", ")], within: ["string", F.SEARCH_WITHIN.join(", ")], sort: ["string", F.SEARCH_SORT.join(", ")], ...PAGING }, gives: "total (at most 10,000, then more_than_total is true), hits, page, more",
  fn: (c) => { const n = perPage(c), r = F.search(c.access, { q: c.q("q").slice(0, 200), forum: Number(c.q("forum")) || 0, author: c.q("author"), label: Number(c.q("label")) || 0, from: c.q("from"), to: c.q("to"), state: c.q("state"), within: c.q("within"), sort: c.q("sort") }, n, (c.page - 1) * n);
    return { total: r.total, more_than_total: r.more, hits: r.hits.map((h) => ({ post_id: h.id, title: h.title, forum_id: h.forum_id, author: h.username, created_at: iso(h.created_at), excerpt: h.snippet.replace(/[\x01\x02]/g, ""), url: absolute(`/post/${h.id}`) })), page: c.page, more: r.total > c.page * n }; } });

/* ---------- Personal ---------- */

call({ method: "GET", path: "/notifications", scope: "read", about: "Your notifications, newest first", gives: "notifications", fn: (c) => ({ notifications: F.notices(c.access).map((n) => ({ id: n.id, type: n.type, by: { id: n.actor_id, name: n.username }, topic: n.title, post_id: n.post_id, created_at: iso(n.created_at), read: !!n.read_at, url: absolute(`/notification/${n.id}`) })) }) });
call({ method: "POST", path: "/notifications/read", scope: "write", about: "Mark all notifications as read", gives: "", fn: (c) => { db.run("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND hidden = 0", Date.now(), member(c)); } });
const conversation = (c: Ctx): Row => {
  const x = db.get("SELECT c.* FROM conversations c JOIN conversation_members m ON m.conversation_id = c.id WHERE c.id = ? AND m.user_id = ?", c.id, member(c));
  if (!x) throw notFound("This conversation doesn't exist, or you're not part of it.");
  return x;
};
const people = (id: number) => db.all("SELECT u.id, u.username name FROM conversation_members m JOIN users u ON u.id = m.user_id WHERE m.conversation_id = ?", id);
call({ method: "GET", path: "/messages", scope: "messages", about: "Your conversations, latest first", query: PAGING, gives: "conversations, page, more",
  fn: (c) => paged(c, "conversations", (n, o) => db.all(`SELECT c.*, m.last_read_id, x.created_at FROM conversation_members m JOIN conversations c ON c.id = m.conversation_id JOIN messages x ON x.id = c.last_message_id WHERE m.user_id = ? AND ${F.LISTED} ORDER BY c.last_message_id DESC LIMIT ? OFFSET ?`, member(c), n, o),
    (x) => ({ id: x.id, title: x.title, members: people(x.id), last_message_at: iso(x.created_at), unread: x.last_message_id > x.last_read_id, url: absolute(`/messages/${x.id}`) })) });
call({ method: "GET", path: "/messages/:id", scope: "messages", about: "The messages of a conversation, oldest first", query: PAGING, gives: "messages, page, more",
  fn: (c) => { const x = conversation(c); return paged(c, "messages", (n, o) => db.all("SELECT m.*, u.username FROM messages m JOIN users u ON u.id = m.user_id WHERE m.conversation_id = ? ORDER BY m.id LIMIT ? OFFSET ?", x.id, n, o), (m) => ({ id: m.id, author: { id: m.user_id, name: m.username }, html: m.html, created_at: iso(m.created_at) })); } });
call({ method: "POST", path: "/messages/:id", scope: "messages", about: "Answer in a conversation", body: { text: ["string", "Markdown", true] }, gives: "id",
  fn: (c, f) => ({ id: sendTo(c, conversation(c), f.text("text")) }) });

/* ---------- Documentation ---------- */

const schema = (f: Fields) => ({ type: "object", required: Object.keys(f).filter((k) => f[k][2]), properties: Object.fromEntries(Object.entries(f).map(([k, [type, description]]) => [k, { type, description, ...(type === "array" ? { items: {} } : {}) }])) });
export function openapi() {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const x of calls) {
    (paths[x.path.replace(/:(\w+)/g, "{$1}") || "/"] ??= {})[x.method.toLowerCase()] = {
      summary: x.about, security: x.scope ? [{ key: [] }] : [{}, { key: [] }], ...(x.scope ? { description: `The key needs “${x.scope}”.` } : {}),
      parameters: [...[...x.path.matchAll(/:(\w+)/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: { type: "integer" } })), ...Object.entries(x.query ?? {}).map(([name, [type, description, required]]) => ({ name, in: "query", description, required: !!required, schema: { type } }))],
      ...(x.body ? { requestBody: { content: { "application/json": { schema: schema(x.body) } } } } : {}),
      responses: { [x.method === "POST" ? "201" : "200"]: { description: x.gives || "Nothing to return" }, default: { description: "An error, as {\"error\": \"…\"}" } },
    };
  }
  return { openapi: "3.1.0", info: { title: `${settings().name} API`, version: API_VERSION, license: { name: "MIT" } }, servers: [{ url: config.siteUrl + "/api/v1" }], paths, components: { securitySchemes: { key: { type: "http", scheme: "bearer" } } } };
}
get("/developers/openapi.json", (c) => c.json(openapi()));
const fieldList = (title: string, f?: Fields): Raw | false => !!f && html`<h3>${title}</h3><dl class="facts">${Object.entries(f).map(([k, [type, about, must]]) => html`<div><dt><code>${k}</code></dt><dd>${about} <span class="hint">(${type}${must ? ", required" : ""})</span></dd></div>`)}</dl>`;
get("/developers", (c) => c.html(layout(c, { title: "For developers", body: html`<h1>For developers</h1>
  <p>Programs can read and write here through a REST API. It speaks JSON, and its base address is <code>${config.siteUrl}/api/v1</code>. The same list <a href="/developers/openapi.json">as an OpenAPI file</a> works with many tools.</p>
  <h2>Keys</h2><p>Public topics can be read without a key. For everything else, ${c.user ? html`<a href="/account/keys">make a key in your settings</a>` : "log in and make a key in your settings"}. It acts in your name, but only does what you tick. Send it with every request:</p>
  <pre>curl -H "Authorization: Bearer dnf_…" ${config.siteUrl}/api/v1/me</pre>
  <h2>Limits and errors</h2><p>120 requests a minute per member, and the same limits for writing as on the pages. Errors have a status from 400 up and look like <code>{"error": "This topic is locked."}</code>. Lists have a “page” and tell with “more” whether there is another one.</p>
  <p>Fields may be added at any time. Nothing is renamed or removed within version 1.</p>
  <h2>Calls</h2>${calls.map((x) => html`<details class="panel call"><summary><b class="verb">${x.method}</b> <code>${x.path || "/"}</code> <span>${x.about}</span></summary>
    <p>${x.scope ? html`Needs a key with <b>${x.scope}</b>.` : "Works without a key for everything guests can see."}${x.gives && html` Returns: ${x.gives}.`}</p>${fieldList("In the address", x.query)}${fieldList("In the request", x.body)}</details>`)}` })));
