/** Who may write what, and why not. The pages and the API both ask here. */
import { tr } from "./i18n.ts";
import type { Access } from "./access.ts";
import { db, type Row } from "./db.ts";
import * as F from "./forum.ts";
import { HttpError } from "./http.ts";
import { refusal } from "./hooks.ts";
import { checkText, REFUSED } from "./rules.ts";
import { settings } from "./settings.ts";
import { REGULAR, trustOf } from "./trust.ts";
import { Limiter, MIN, plural } from "./util.ts";

const postLimit = new Limiter(6, MIN);
export function throttle(a: Access) {
  if (a.isStaff) return;
  const key = String(a.user!.id);
  if (postLimit.blocked(key)) throw new HttpError(429, a.scopes ? "Too many posts. Wait a minute." : "You're posting very fast. Wait a minute; your text is kept as a draft.");
  postLimit.hit(key);
}

export const mayReply = (a: Access, t: Row) => a.can("reply", t.forum_id) && !t.deleted_at && (!t.locked || a.can("moderate", t.forum_id));
const inTime = (p: Row) => settings().editMinutes === "0" || p.created_at > Date.now() - Number(settings().editMinutes) * MIN;
export const mayChange = (a: Access, p: Row, t: Row) => !!a.user && !p.deleted_at &&
  (a.can("moderate", t.forum_id) || (p.user_id === a.user.id && !t.locked && !t.deleted_at && inTime(p) && a.can("reply", t.forum_id)));
/** Wiki posts can be improved by regular members, but only the text. */
export const mayEdit = (a: Access, p: Row, t: Row) => mayChange(a, p, t) ||
  (!!a.user && !!p.wiki && !p.deleted_at && !t.deleted_at && !t.locked && a.can("reply", t.forum_id) && trustOf(a.user) >= REGULAR);
export const mayDelete = (a: Access, p: Row, t: Row) => p.id !== t.first_post_id && mayChange(a, p, t);
export const maySolve = (a: Access, t: Row) => !!a.user && a.allows("write") && !t.deleted_at && (a.user.id === t.user_id || a.can("moderate", t.forum_id));

/** Minutes to wait until the next reply in slow mode. */
export function slowFor(a: Access, t: Row): number {
  if (!t.slow_minutes || !a.user || a.can("moderate", t.forum_id)) return 0;
  const last: number = db.value("SELECT MAX(created_at) FROM posts WHERE topic_id = ? AND user_id = ?", t.id, a.user.id) ?? 0;
  return Math.max(0, Math.ceil((last + t.slow_minutes * MIN - Date.now()) / MIN));
}
export const duration = (min: number) => min < 60 ? plural(min, "minute", "minutes") : plural(Math.ceil(min / 60), "hour", "hours");

export interface Question { text: string; must: boolean }
/** Questions the administration wants answered in new topics. */
export const questionsOf = (n?: Row): Question[] => String(n?.questions ?? "").split("\n").filter(Boolean).map((q) => ({ text: q.replace(/\s*\*$/, ""), must: q.endsWith("*") }));
export const withAnswers = (questions: Question[], answers: string[], body: string) => [...questions.flatMap((q, i) => answers[i] ? [`**${q.text}**\n\n${answers[i]}`] : []), body].join("\n\n");

/** What the rules say about a text. Regular members only have to follow the strict ones. */
const refused = (a: Access, text: string) => a.isStaff ? "" : checkText(text) === "refuse" ? REFUSED : refusal(text, a.user!);
const tooMany = (labels: number[]) => labels.length > F.MAX_LABELS ? tr`Choose up to ${F.MAX_LABELS} labels.` : "";

/* Each of these returns an error message or an empty string. */

export interface NewTopic { title: string; body: string; labels: number[]; answers: string[]; question: string; options: string[]; poll?: F.PollInput }
export const topicProblem = (a: Access, v: NewTopic, full: string, questions: Question[]): string =>
  F.checkTitle(v.title) || F.checkBody(v.body) || F.checkBody(full) || refused(a, allText(v, full)) || (v.poll ? F.checkPoll(v.poll) : "") || tooMany(v.labels)
  || (questions.some((q, i) => q.must && !v.answers[i]) ? "This forum asks a few questions. Answer them first." : "");
export const allText = (v: NewTopic, full: string) => `${v.title} ${full} ${v.question} ${v.options.join(" ")}`;

export function replyProblem(a: Access, t: Row, body: string): string {
  const wait = slowFor(a, t);
  return F.checkBody(body) || refused(a, body) || (wait ? tr`This topic is in slow mode. You can write again in ${duration(wait)}.` : "");
}
export function editProblem(a: Access, p: Row, t: Row, title: string | undefined, body: string, labels: number[]): string {
  const added = F.outsideLinks(body).some((l) => !p.body.includes(l));
  return (title !== undefined && F.checkTitle(title)) || F.checkBody(body) || tooMany(labels) || refused(a, `${title ?? ""} ${body}`)
    || (!a.can("moderate", t.forum_id) && trustOf(a.user!) < REGULAR && checkText(body) === "hold" && checkText(p.body) !== "hold" ? "A moderator has to look at this text first. Write it as a new post instead." : "")
    || (added && F.linksHeld(a, t.forum_id, body) ? "New members can't add links to a post afterwards. Write a new post instead, a moderator will review it." : "");
}
