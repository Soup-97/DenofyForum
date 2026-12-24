/** What members hear about, and where: on the site, by email, as a message from the browser. New kinds go into this list. */
import { mailEnabled } from "./config.ts";
import { db, type Row } from "./db.ts";

export type Way = "here" | "mail" | "push";
export interface NoticeKind {
  key: string; label: string;
  /** Name of the column for emails, after mail_. Without one, there is no choice: decisions are always sent. */
  mail?: string;
  /** False = always shown on the site. */
  here?: false;
}
export const KINDS: NoticeKind[] = [
  { key: "mention", label: "Someone mentions me", mail: "mentions" },
  { key: "reply", label: "New replies in topics I follow", mail: "replies" },
  { key: "solution", label: "My reply is marked as the solution", mail: "solutions" },
  { key: "reaction", label: "Reactions to my posts", mail: "reactions" },
  { key: "topic", label: "New topics in forums and labels and from members I follow", mail: "topics" },
  { key: "message", label: "New private messages", mail: "messages", here: false },
  { key: "reminder", label: "Reminders I set on bookmarks", mail: "reminders" },
  { key: "badge", label: "Badges I receive", mail: "badges" },
  { key: "group", label: "Everything else, such as news about my groups and invitations", mail: "groups" },
  { key: "decision", label: "Decisions by the moderators about me", here: false },
];
/** Every column with a choice about emails, for turning them all off. */
export const MAILS = [...KINDS.flatMap((k) => k.mail ? [`mail_${k.mail}`] : []), "mail_weekly"];
const kindOf = new Map(KINDS.map((k) => [k.key, k]));

/** Does this member want to hear about it this way? Kinds nobody can choose are shown and pushed, but never emailed. */
export function wants(u: Row, way: Way, key: string): boolean {
  if (way === "mail") { const k = kindOf.get(key); return !!k?.mail && !!u[`mail_${k.mail}`]; }
  return !String(way === "here" ? u.here_off : u.push_off).split(" ").includes(key);
}
/** How to store something new for a member: undefined if nobody would ever see it. */
export function place(userId: number, key: string): { hidden: number; push: boolean } | undefined {
  const u = db.get("SELECT * FROM users WHERE id = ?", userId);
  if (!u) return undefined;
  const here = wants(u, "here", key), push = wants(u, "push", key);
  return here || push || (mailEnabled && wants(u, "mail", key)) ? { hidden: here ? 0 : 1, push } : undefined;
}
/** The kinds that may come as a message from the browser, as part of a query. */
export const pushed = (u: Row, column: string) => `${column} NOT IN (${KINDS.filter((k) => !wants(u, "push", k.key)).map((k) => `'${k.key}'`).join(", ")})`;
