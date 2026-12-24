/** What a forum wants to know in new topics. Stored as one text per line, or as JSON as soon as there is more than plain text to answer. */
import { inLanguage, tr } from "./i18n.ts";
import type { Row } from "./db.ts";
import { settings } from "./settings.ts";

export const TYPES = [["text", "Text"], ["long", "Long text"], ["number", "Number"], ["choice", "One of several answers"], ["several", "Several answers"], ["check", "Checkbox"]] as const;
export type QuestionType = (typeof TYPES)[number][0];
export interface Question { text: string; must: boolean; type: QuestionType; options: string[]; min: number | null; max: number | null }
export const MAX_QUESTIONS = 12;
const isType = (x: unknown): x is QuestionType => TYPES.some(([k]) => k === x);
const limit = (x: unknown) => typeof x === "number" && Number.isFinite(x) ? x : null;

export function questionsOf(n?: Row): Question[] {
  const stored = String(n?.questions ?? "");
  if (stored.startsWith("[{")) try {
    return (JSON.parse(stored) as Partial<Question>[]).filter((q) => q.text && isType(q.type)).map((q) => ({ text: String(q.text), must: !!q.must, type: q.type!, options: Array.isArray(q.options) ? q.options.map(String) : [], min: limit(q.min), max: limit(q.max) }));
  } catch { /* somebody's question starts like this */ }
  return stored.split("\n").filter(Boolean).map((q) => ({ text: q.replace(/\s*\*$/, ""), must: q.endsWith("*"), type: "text", options: [], min: null, max: null }));
}
/** The simple list in the settings of a forum can show and change these. */
export const onlyTexts = (list: Question[]) => list.every((q) => q.type === "text" && !q.text.endsWith("*")) && list.length <= 8;
export const storeQuestions = (list: Question[]): string => onlyTexts(list) ? list.map((q) => q.text + (q.must ? " *" : "")).join("\n") : JSON.stringify(list);

/** What was sent for one question, always as text. Several answers are one per line. */
export const sentFor = (q: Question, sent: string[]): string => q.type === "several" ? sent.flatMap((s) => s.split("\n")).map((s) => s.trim()).filter(Boolean).join("\n") : (sent[0] ?? "").trim();
export const MAX_ANSWER = (q: Question) => q.type === "long" ? 5000 : 2000;
const asNumber = (s: string) => /^[+-]?\d{1,15}([.,]\d{1,6})?$/.test(s) ? Number(s.replace(",", ".")) : NaN;
/** What is wrong with the answers, or an empty string. */
export function answersProblem(questions: Question[], answers: string[]): string {
  if (questions.some((q, i) => q.must && (q.type === "check" ? !ticked(answers[i]) : !answers[i]))) return "This forum asks a few questions. Answer them first.";
  for (const [i, q] of questions.entries()) {
    const a = answers[i];
    if (!a) continue;
    if (q.type === "number") {
      const n = asNumber(a);
      if (Number.isNaN(n)) return tr`“${q.text}” needs a number.`;
      if (q.min !== null && n < q.min) return tr`“${q.text}” must be at least ${q.min}.`;
      if (q.max !== null && n > q.max) return tr`“${q.text}” can be at most ${q.max}.`;
    }
    if ((q.type === "choice" || q.type === "several") && a.split("\n").some((x) => !q.options.includes(x))) return tr`Choose one of the given answers for “${q.text}”.`;
  }
  return "";
}
export const ticked = (a?: string) => !!a && !/^(0|no|false|off)$/i.test(a);
/** The answers become a part of the topic, above its text. */
export const withAnswers = (questions: Question[], answers: string[], body: string): string => [...questions.flatMap((q, i) => {
  const a = answers[i];
  if (!a || (q.type === "check" && !ticked(a))) return [];
  const text = q.type === "check" ? inLanguage(settings().language, () => tr("Yes")) : q.type === "several" ? [...new Set(a.split("\n"))].map((x) => `- ${x}`).join("\n") : a;
  return [`**${q.text}**\n\n${text}`];
}), body].join("\n\n");
