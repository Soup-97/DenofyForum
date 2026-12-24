/** Where extensions connect: events, filters, blocks on pages, menu entries, scripts and regular work. Everything returns a function that takes it back. */
import { logError } from "./errors.ts";
import { raw, type Raw } from "./html.ts";
import type { Ctx } from "./http.ts";
import type { Row } from "./db.ts";

/** Events after saving. */
export interface Events {
  "topic.created": { topicId: number; postId: number; userId: number; pending: boolean };
  "post.created": { topicId: number; postId: number; userId: number; pending: boolean };
  /** Visible for others now: right after writing, or once a moderator has approved it. */
  "topic.published": { topicId: number; postId: number };
  "post.published": { topicId: number; postId: number };
  "post.edited": { topicId: number; postId: number; byId: number };
  "topic.solved": { topicId: number; postId: number };
  "report.created": { postId: number };
  "user.registered": { userId: number };
}
/** Places on pages where extensions can show something, with what they get to know about the page. */
export interface Slots {
  "page.top": {}; "page.bottom": {}; "side": {}; "menu": {}; "footer": {};
  "home.top": {}; "home.aside": {}; "home.bottom": {};
  "forum.top": { forum: Row }; "topic.top": { topic: Row }; "topic.bottom": { topic: Row };
  "post.author": { post: Row; topic: Row }; "post.bottom": { post: Row; topic: Row };
  "member.bottom": { member: Row };
}
export type Undo = () => void;
type Handler<K extends keyof Events> = (data: Events[K]) => void | Promise<void>;
type Block<K extends keyof Slots> = (c: Ctx, data: Slots[K]) => Raw | undefined | false | "";
interface Link { href: string; label: string }
interface Job { minutes: number; next: number; busy: boolean; fn: () => void | Promise<void>; name: string }

const handlers = new Map<string, Handler<any>[]>();
const blocks = new Map<string, { fn: Block<any>; order: number }[]>();
const filters: ((text: string) => string)[] = [];
const checks: ((text: string, user: Row) => string | undefined | false)[] = [];
const jobs: Job[] = [];
export const navLinks: Link[] = [];
/** Addresses of style sheets and scripts that every page loads. */
export const styles: string[] = [];
export const scripts: string[] = [];

export function put<T>(list: T[], item: T): Undo {
  list.push(item);
  return () => { const i = list.indexOf(item); if (i >= 0) list.splice(i, 1); };
}
const listIn = <T>(map: Map<string, T[]>, key: string) => { let l = map.get(key); if (!l) map.set(key, l = []); return l; };

export const on = <K extends keyof Events>(event: K, fn: Handler<K>): Undo => put(listIn(handlers, event), fn);
/** Errors in an extension are logged and never stop the forum. */
export function emit<K extends keyof Events>(event: K, data: Events[K]) {
  for (const fn of [...handlers.get(event) ?? []]) {
    Promise.resolve().then(() => fn(data)).catch((e) => logError(`Extension, event ${event}`, e));
  }
}
export const addFilter = (fn: (text: string) => string): Undo => put(filters, fn);
export function filterText(text: string): string {
  for (const fn of filters) {
    try { text = String(fn(text)); } catch (e) { logError("Extension, text filter", e); }
  }
  return text;
}
export const addCheck = (fn: (typeof checks)[number]): Undo => put(checks, fn);
/** Why an extension refuses a text, or an empty string. */
export function refusal(text: string, user: Row): string {
  for (const fn of checks) {
    try { const why = fn(text, user); if (why) return String(why); } catch (e) { logError("Extension, check of a text", e); }
  }
  return "";
}
export function addBlock<K extends keyof Slots>(slot: K, fn: Block<K>, order = 0): Undo {
  const list = listIn(blocks, slot), undo = put(list, { fn, order });
  list.sort((a, b) => a.order - b.order);
  return undo;
}
/** What extensions show in this place. */
export function block<K extends keyof Slots>(slot: K, c: Ctx, data: Slots[K]): Raw {
  let out = "";
  for (const { fn } of blocks.get(slot) ?? []) {
    try { const x = fn(c, data); if (x) out += x.s; } catch (e) { logError(`Extension, block ${slot}`, e); }
  }
  return raw(out);
}
export function every(minutes: number, fn: Job["fn"], name = "job"): Undo {
  const m = Math.max(1, minutes);
  return put(jobs, { minutes: m, next: Date.now() + m * 60_000, busy: false, fn, name });
}
export async function runJobs(now = Date.now()) {
  await Promise.all(jobs.filter((j) => !j.busy && j.next <= now).map(async (j) => {
    j.busy = true; j.next = now + j.minutes * 60_000;
    try { await j.fn(); } catch (e) { logError(`Extension, ${j.name}`, e); } finally { j.busy = false; }
  }));
}
export type { Row };
