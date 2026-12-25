/** Who may write what, and why not. The pages and the API both ask here. */
import { tr } from "./i18n.ts";
import type { Access } from "./access.ts";
import { db, type Row } from "./db.ts";
import * as files from "./files.ts";
import { extraText, MAX_SUMMARY, needsFiles, storedText, type Values } from "./areas.ts";
import * as X from "./attached.ts";
import * as F from "./forum.ts";
import { HttpError } from "./http.ts";
import { refusal } from "./hooks.ts";
import { answersProblem, type Question } from "./questions.ts";
import { checkText, REFUSED } from "./rules.ts";
import { settings } from "./settings.ts";
import { stopped, stopText } from "./stops.ts";
import { REGULAR, trustOf } from "./trust.ts";
import { Limiter, MIN, plural } from "./util.ts";

const postLimit = new Limiter(6, MIN);
export function throttle(a: Access) {
  if (a.isStaff) return;
  const key = String(a.user!.id);
  if (postLimit.blocked(key)) throw new HttpError(429, a.scopes ? "Too many posts. Wait a minute." : "You're posting very fast. Wait a minute; your text is kept as a draft.");
  postLimit.hit(key);
}

export const mayReply = (a: Access, t: Row) => a.can("reply", t.forum_id) && !t.deleted_at && ((!t.locked && !t.comments_off) || a.can("moderate", t.forum_id)) && !stopped(a, t);
/** Why somebody who could reply elsewhere in the forum can't do it here, for error messages. */
export const whyNoReply = (a: Access, t: Row): string | undefined => { const s = stopped(a, t); return s ? `${stopText(s)} ${tr`Reason: ${s.reason}`}` : t.locked ? "This topic is locked." : t.comments_off ? "Comments are closed." : undefined; };
/** Authors decide about comments below their own blog entries. A lock by moderators stays above that. */
export const maySilence = (a: Access, t: Row) => !!a.user && a.user.id === t.user_id && a.allows("write") && !t.deleted_at && !t.locked && a.nodes.get(t.forum_id)?.kind === "blogs" && a.can("reply", t.forum_id);
/** Topics in an area for articles, blogs or data have no solution, and their authors can always improve them, and the versions of downloads. */
const inArea = (a: Access, t: Row) => !!a.nodes.get(t.forum_id)?.kind;
const inTime = (a: Access, p: Row, t: Row) => { const minutes = a.minutes(t.forum_id); return !minutes || p.created_at > Date.now() - minutes * MIN; };
const mayTouch = (a: Access, p: Row, t: Row, how: "edit" | "delete") => !!a.user && !p.deleted_at &&
  (a.can("moderate", t.forum_id) || (p.user_id === a.user.id && !t.locked && !t.deleted_at && a.fine(how, t.forum_id) && (inTime(a, p, t) || (inArea(a, t) && (p.id === t.first_post_id || !!X.versionOf(p.id)))) && a.can("reply", t.forum_id)));
export const mayChange = (a: Access, p: Row, t: Row) => mayTouch(a, p, t, "edit");
/** Wiki posts can be improved by regular members, but only the text. */
export const mayEdit = (a: Access, p: Row, t: Row) => mayChange(a, p, t) ||
  (!!a.user && !!p.wiki && !p.deleted_at && !t.deleted_at && !t.locked && a.can("reply", t.forum_id) && trustOf(a.user) >= REGULAR && !stopped(a, t));
export const mayDelete = (a: Access, p: Row, t: Row) => p.id !== t.first_post_id && mayTouch(a, p, t, "delete");
/** Polls and wishes. */
export const mayVote = (a: Access, t: Row) => mayReply(a, t) && a.fine("vote", t.forum_id);
export const maySolve = (a: Access, t: Row) => !!a.user && a.allows("write") && !t.deleted_at && !inArea(a, t) && (a.user.id === t.user_id || a.can("moderate", t.forum_id));

/** Forums for questions, where answers can get votes. */
export const hasAnswers = (a: Access, t: Row) => { const n = a.nodes.get(t.forum_id); return !!n?.answers && !n.kind; };
/** Nobody votes for their own answer. There are only votes for, none against: who thinks an answer is wrong helps more by saying why. */
export const mayVoteFor = (a: Access, p: Row, t: Row) => !!a.user && a.allows("write") && hasAnswers(a, t) && p.id !== t.first_post_id && p.user_id !== a.user.id && !p.deleted_at && !t.deleted_at && !t.locked && a.can("reply", t.forum_id) && a.fine("vote", t.forum_id);

/** New versions of a download come from its author or a moderator. */
export const mayRelease = (a: Access, t: Row) => !!a.user && a.nodes.get(t.forum_id)?.kind === "downloads" && !t.deleted_at && a.allows("write") && (a.can("moderate", t.forum_id) || (a.user.id === t.user_id && !t.locked && a.can("topic", t.forum_id))) && !stopped(a, t);
/** Whether somebody may download the files of its versions. */
export const mayLoad = (a: Access, t: Row) => a.fine("download", t.forum_id) || (!!a.user && a.user.id === t.user_id);
/** Everybody rates a download once, and nobody their own. */
export const mayRate = (a: Access, t: Row) => mayReply(a, t) && a.nodes.get(t.forum_id)?.kind === "downloads" && a.user!.id !== t.user_id && a.fine("vote", t.forum_id) && !X.reviewBy(t.id, a.user!.id);

/** Minutes to wait until the next reply in slow mode. */
export function slowFor(a: Access, t: Row): number {
  if (!t.slow_minutes || !a.user || a.can("moderate", t.forum_id)) return 0;
  const last: number = db.value("SELECT MAX(created_at) FROM posts WHERE topic_id = ? AND user_id = ?", t.id, a.user.id) ?? 0;
  return Math.max(0, Math.ceil((last + t.slow_minutes * MIN - Date.now()) / MIN));
}
export const duration = (min: number) => min < 60 ? plural(min, "minute", "minutes") : plural(Math.ceil(min / 60), "hour", "hours");

export { questionsOf, withAnswers } from "./questions.ts";

/** What is wrong with pictures, files or a version. `before` are the files that were there already. */
export function attachedProblem(a: Access, forumId: number, kind: string, x: X.Attached, before: string[] = []): string {
  const items = x.items ?? [], list = items.map((i) => files.byKey(i.key)), fresh = items.filter((i) => !before.includes(i.key));
  if (list.some((f) => !f || f.big_id) || fresh.some((i) => files.byKey(i.key)!.user_id !== a.user?.id)) return "One of the files doesn't exist any more, or isn't yours. Add it again.";
  if (fresh.length && !a.fine("attach", forumId)) return "You can't attach files here.";
  if (items.some((i) => i.note.length > X.MAX_NOTE)) return tr`A caption can have at most ${X.MAX_NOTE} characters.`;
  if (kind !== "downloads") return !items.length && kind ? "An album needs at least one picture." : items.length > X.MAX_PICTURES ? tr`An album can have at most ${X.MAX_PICTURES} pictures.` : kind && fresh.some((i) => !files.isImage(files.byKey(i.key)!)) ? "Only pictures fit into an album." : "";
  const v = x.version ?? { name: "", link: "" };
  if (!v.name) return "Enter the version, for example 1.0.";
  if (v.name.length > X.MAX_NAME) return tr`The version can have at most ${X.MAX_NAME} characters.`;
  if (v.link && !X.hasLink(v.link)) return "The link must be a complete address, starting with https.";
  return !items.length && !v.link ? "Add a file, or enter a link to it." : items.length > X.MAX_FILES ? tr`A version can have at most ${X.MAX_FILES} files.` : "";
}

/** What the rules say about a text. Regular members only have to follow the strict ones. */
const refused = (a: Access, text: string) => a.isStaff ? "" : checkText(text) === "refuse" ? REFUSED : refusal(text, a.user!);
/** Files of one's own that are new in a text. Without a forum it is about messages. */
export const filesRefused = (a: Access, text: string, forumId = 0, before = ""): string => !a.user || a.fine("attach", forumId) ? ""
  : [...text.matchAll(/\/file\/([\w-]{22})\./g)].some(([, key]) => !before.includes(key) && files.byKey(key)?.user_id === a.user!.id) ? "You can't attach files here. Remove them from the text." : "";
const NO_POLL = "You can't create polls here.";
const tooMany = (labels: number[]) => labels.length > F.MAX_LABELS ? tr`Choose up to ${F.MAX_LABELS} labels.` : "";

/* Each of these returns an error message or an empty string. */

const longSummary = (s = "") => s.length > MAX_SUMMARY ? tr`The summary can have at most ${MAX_SUMMARY} characters.` : "";
export interface NewTopic { forum?: number; title: string; body: string; labels: number[]; answers: string[]; question: string; options: string[]; poll?: F.PollInput; summary?: string; values?: Values; attached?: X.Attached }
/** An album can do without words, everything else can't. */
const textProblem = (kind: string | undefined, s: string) => kind === "gallery" && !s ? "" : F.checkBody(s);
const kindOf = (a: Access, forumId = 0): string => a.nodes.get(forumId)?.kind ?? "";
export const topicProblem = (a: Access, v: NewTopic, full: string, questions: Question[]): string =>
  F.checkTitle(v.title) || longSummary(v.summary) || textProblem(kindOf(a, v.forum), v.body) || textProblem(kindOf(a, v.forum), full) || refused(a, allText(v, full)) || (v.poll ? (a.fine("poll", v.forum) ? F.checkPoll(v.poll) : NO_POLL) : "") || filesRefused(a, allText(v, full), v.forum) || tooMany(v.labels) || (needsFiles(kindOf(a, v.forum)) ? attachedProblem(a, v.forum!, kindOf(a, v.forum), v.attached ?? {}) : "")
  || answersProblem(questions, v.answers);
export const allText = (v: NewTopic, full: string) => `${v.title} ${full} ${v.question} ${v.options.join(" ")} ${extraText(v.summary, v.values)} ${X.attachedText(v.attached ?? {})}`;

export function replyProblem(a: Access, t: Row, body: string): string {
  const wait = slowFor(a, t);
  return F.checkBody(body) || refused(a, body) || filesRefused(a, body, t.forum_id) || (wait ? tr`This topic is in slow mode. You can write again in ${duration(wait)}.` : "");
}
const sameVersion = (t: Row, name: string) => X.versionsOf(t.id).some((v) => v.name.toLowerCase() === name.toLowerCase()) ? "This version already exists. Give the new one another name." : "";
/** For a new version of a download. */
export const versionProblem = (a: Access, t: Row, notes: string, x: X.Attached): string => F.checkBody(notes) || attachedProblem(a, t.forum_id, "downloads", x)
  || sameVersion(t, x.version!.name)
  || refused(a, `${notes} ${X.attachedText(x)}`) || filesRefused(a, notes, t.forum_id);
export function editProblem(a: Access, p: Row, t: Row, title: string | undefined, text: string, labels: number[], x: { summary?: string; values?: Values; attached?: X.Attached } = {}): string {
  const kind = kindOf(a, t.forum_id), first = p.id === t.first_post_id, old = X.attachedOf(p.id), now = x.attached;
  const more = `${extraText(x.summary, x.values)}\n${X.attachedText(now ?? old)}`, all = `${text} ${more}`, before = p.id === t.first_post_id ? `${p.body} ${storedText(t.id)} ${X.attachedText(old)}` : `${p.body} ${X.attachedText(old)}`;
  const added = F.outsideLinks(all).some((l) => !before.includes(l));
  return (title !== undefined && F.checkTitle(title)) || longSummary(x.summary) || textProblem(first ? kind : "", text) || (now?.items ? attachedProblem(a, t.forum_id, now.version ? "downloads" : first && kind === "gallery" && (old.items!.length || now.items.length) ? kind : "", now, old.items!.map((i) => i.key)) : "") || (now?.version && now.version.name.toLowerCase() !== old.version?.name.toLowerCase() ? sameVersion(t, now.version.name) : "") || tooMany(labels) || refused(a, `${title ?? ""} ${all}`) || filesRefused(a, all, t.forum_id, before)
    || (!a.can("moderate", t.forum_id) && trustOf(a.user!) < REGULAR && checkText(all) === "hold" && checkText(before) !== "hold" ? "A moderator has to look at this text first. Write it as a new post instead." : "")
    || (added && F.linksHeld(a, t.forum_id, all) ? "New members can't add links to a post afterwards. Write a new post instead, a moderator will review it." : "");
}
