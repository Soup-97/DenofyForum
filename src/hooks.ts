import { logError } from "./errors.ts";
import type { Row } from "./db.ts";

/** Events after saving and text filters before it. Extensions register here. */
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
type Handler<K extends keyof Events> = (data: Events[K]) => void | Promise<void>;
const handlers = new Map<string, Handler<any>[]>();
const filters: ((text: string) => string)[] = [];
export const navLinks: { href: string; label: string }[] = [];

export function on<K extends keyof Events>(event: K, fn: Handler<K>) {
  handlers.set(event, [...(handlers.get(event) ?? []), fn]);
}
/** Errors in an extension are logged and never stop the forum. */
export function emit<K extends keyof Events>(event: K, data: Events[K]) {
  for (const fn of handlers.get(event) ?? []) {
    Promise.resolve().then(() => fn(data)).catch((e) => logError(`Extension, event ${event}`, e));
  }
}
export const addFilter = (fn: (text: string) => string) => void filters.push(fn);
export function filterText(text: string): string {
  for (const fn of filters) {
    try { text = String(fn(text)); } catch (e) { logError("Extension, text filter", e); }
  }
  return text;
}
export type { Row };
