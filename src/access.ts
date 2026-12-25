import { mailEnabled } from "./config.ts";
import { db, type Row } from "./db.ts";
import { AREAS, FULL, isArea } from "./admin-menu.ts";
import { settings } from "./settings.ts";

export const GUEST = 1, MEMBER = 2, MODERATOR = 3, ADMIN = 4;
export type Right = "view" | "topic" | "reply" | "moderate";
export type Rights = Record<Right, boolean>;
/** Finer rights, on top of those above. Without an entry in fine_rights the main group has them, and further groups say nothing. */
export type Fine = "edit" | "delete" | "attach" | "poll" | "vote" | "react" | "message" | "download";
export const FINE: Record<Fine, string> = { edit: "Edit own posts", delete: "Delete own posts", attach: "Attach files", poll: "Create polls", vote: "Vote in polls, for topics and for answers", react: "React to posts", message: "Start private messages", download: "Download files of versions" };
export const isFine = (s: string): s is Fine => Object.hasOwn(FINE, s);

/** Why something is allowed or not, see explain.ts for the words. */
export type Reason =
  /** No such forum, or the one above is hidden, or an API key without this permission. */
  | { code: "unknown" | "hidden" | "key"; node?: Row }
  | { code: "admin" | "guest" | "confirm" | "agree" }
  /** What one group says: stored for this forum, for the whole group, or the standard. */
  | { code: "group"; group: Row; yes: boolean; from: "forum" | "group" | "standard" | "nothing"; main: boolean; but?: "read" | "joining"; minutes?: number };
export interface Decision { yes: boolean; reasons: Reason[] }
const no = (reason: Reason): Decision => ({ yes: false, reasons: [reason] });

/** Applies when nothing is stored for a forum and group. */
export function defaultRights(group: Row): Rights {
  return { view: true, topic: group.id !== GUEST, reply: group.id !== GUEST, moderate: !!group.is_staff };
}

/** Answers every permission question for one member (or guest). One instance per request. */
export class Access {
  readonly user: Row | null;
  readonly group: Row;
  /** Team member whose rights are on hold until two-factor login is set up. */
  readonly paused: boolean = false;
  /** What an API key may do. Missing for members who are logged in. */
  readonly scopes?: ReadonlySet<string>;
  /** Further groups the member belongs to. They only add rights, and are never team groups. */
  private more?: Row[];
  private nodeMap?: Map<number, Row>;
  private perms?: Map<string, Row>;
  private fines?: Map<string, number>;
  private open?: ReadonlySet<string>;
  private confirm?: boolean;
  private agree?: boolean;

  constructor(user: Row | null, scopes?: ReadonlySet<string>) {
    this.user = user;
    this.scopes = scopes;
    this.group = db.get("SELECT * FROM groups WHERE id = ?", user?.group_id ?? GUEST)!;
    if (user && (this.group.is_staff || this.group.areas) && !user.totp_at && settings().staff2fa === "1") {
      this.paused = true;
      this.group = db.get("SELECT * FROM groups WHERE id = ?", MEMBER)!;
    }
  }
  allows(scope: string) { return !this.scopes || this.scopes.has(scope); }
  get isStaff() { return !!this.group.is_staff && this.allows("moderate"); }
  /** Never with an API key: nothing in the admin area can be reached with one. */
  get isAdmin() { return !!this.group.is_admin && !this.scopes; }
  /** Areas of the administration that are open. Full administrators have all of them, others those of their main group. */
  get areas(): ReadonlySet<string> {
    return this.open ??= new Set(this.scopes || !this.user ? [] : this.group.is_admin ? [...Object.keys(AREAS), FULL] : String(this.group.areas).split(",").filter(isArea));
  }
  mayAdmin(areas: readonly string[]) { return areas.some((x) => this.areas.has(x)); }
  get groups(): Row[] {
    this.more ??= this.user ? db.all("SELECT g.* FROM user_groups x JOIN groups g ON g.id = x.group_id WHERE x.user_id = ? AND g.is_staff = 0 ORDER BY g.name", this.user.id) : [];
    return [this.group, ...this.more];
  }
  /** Upload limits in megabytes: the best of all groups. */
  get fileMb(): number { return Math.max(...this.groups.map((g) => g.file_mb)); }
  get quotaMb(): number { return Math.max(...this.groups.map((g) => g.quota_mb)); }

  /** Has to confirm the email address before writing anything. */
  get mustConfirm(): boolean {
    return this.confirm ??= !!this.user && mailEnabled && !this.group.is_admin && !this.user.email_verified_at && settings().confirmEmail === "1";
  }

  /** The rules changed and this member hasn't agreed to them yet. */
  get mustAgree(): boolean {
    return this.agree ??= !!this.user && !this.group.is_admin && Number(settings().rulesSince) > (this.user.rules_at ?? 0);
  }

  get nodes(): Map<number, Row> {
    if (this.nodeMap) return this.nodeMap;
    const map = this.nodeMap = new Map(db.all("SELECT * FROM nodes ORDER BY position, id").map((n) => [n.id as number, n]));
    // Numbers and the latest topic must not tell anything about private topics of others
    for (const n of map.values()) if (n.private_topics && this.ownOnly(n.id)) Object.assign(n, db.get(
      `SELECT COUNT(*) topic_count, COALESCE(SUM(reply_count + 1), 0) post_count, (SELECT id FROM topics WHERE forum_id = ?1 AND user_id = ?2 AND deleted_at IS NULL ORDER BY last_post_id DESC LIMIT 1) last_topic_id
       FROM topics WHERE forum_id = ?1 AND user_id = ?2 AND deleted_at IS NULL`, n.id, this.user?.id ?? 0));
    return map;
  }

  can(right: Right, nodeId: number): boolean { return this.decide(right, nodeId).yes; }

  /** Every answer about a right in a forum comes from here, with its reasons. */
  decide(right: Right, nodeId: number): Decision {
    const node = this.nodes.get(nodeId);
    if (!node || node.type !== "forum") return no({ code: "unknown" });
    // A subforum is only visible if the forum above it is.
    const parent = node.parent_id ? this.nodes.get(node.parent_id) : undefined;
    if (parent?.type === "forum" && !this.can("view", parent.id)) return no({ code: "hidden", node: parent });
    if (right !== "view" && !this.allows(right === "moderate" ? "moderate" : "write")) return no({ code: "key" });
    if (this.group.is_admin) return { yes: true, reasons: [{ code: "admin" }] };
    if (right !== "view" && !this.user) return no({ code: "guest" });
    if (right !== "view" && this.mustConfirm) return no({ code: "confirm" });
    if (right !== "view" && this.mustAgree) return no({ code: "agree" });
    this.perms ??= new Map(db.all(`SELECT * FROM permissions WHERE group_id IN ${idList(this.groups.map((g) => g.id))}`).map((p) => [`${p.group_id}:${p.node_id}`, p]));
    const reasons = this.groups.map((group, i): Reason => {
      const stored = this.perms!.get(`${group.id}:${nodeId}`), rights = stored ?? (i === 0 ? defaultRights(group) : undefined);
      const has = !!rights?.[right], from = stored ? "forum" : rights ? "standard" : "nothing";
      // Nobody becomes a moderator by joining a group on their own.
      const but = has && !rights!.view ? "read" : has && i > 0 && right === "moderate" && (this.paused || group.joining === "open" || group.joining === "auto") ? "joining" : undefined;
      return { code: "group", group, yes: has && !but, from, main: i === 0, but };
    });
    return { yes: reasons.some((r) => r.code === "group" && r.yes), reasons };
  }

  /** The same for the finer rights. Without a forum it asks what counts where nothing else is set. */
  decideFine(right: Fine, nodeId = 0): Decision {
    // Reading, not writing: guests may do it unless an area says otherwise
    if (!this.user && right !== "download") return no({ code: "guest" });
    if (right !== "download" && !this.allows("write")) return no({ code: "key" });
    if (this.group.is_admin) return { yes: true, reasons: [{ code: "admin" }] };
    const reasons = this.groups.map((group, i): Reason => {
      const { value, from } = this.fineValue(group, right, nodeId);
      return { code: "group", group, yes: value === undefined ? i === 0 : value > 0, from: from ?? (i === 0 ? "standard" : "nothing"), main: i === 0 };
    });
    return { yes: reasons.some((r) => r.code === "group" && r.yes), reasons };
  }
  fine(right: Fine, nodeId = 0): boolean { return this.decideFine(right, nodeId).yes; }
  /** In at least one forum. */
  fineSomewhere(right: Fine): boolean { return this.fine(right) || [...this.nodes.keys()].some((id) => this.fine(right, id) && this.can("view", id)); }
  /** How long own posts can be changed there, in minutes: the best of all groups. 0 = always. */
  minutes(nodeId: number): number {
    if (this.group.is_admin) return 0;
    const all = this.groups.flatMap((group, i) => this.fineValue(group, "minutes", nodeId).value ?? (i === 0 ? [Number(settings().editMinutes) || 0] : []));
    return all.includes(0) ? 0 : Math.max(...all);
  }
  private fineValue(group: Row, name: Fine | "minutes", nodeId: number): { value?: number; from?: "forum" | "group" } {
    this.fines ??= new Map(db.all(`SELECT * FROM fine_rights WHERE group_id IN ${idList(this.groups.map((g) => g.id))}`).map((r) => [`${r.group_id}:${r.node_id ?? 0}:${r.name}`, r.value]));
    const here = nodeId ? this.fines.get(`${group.id}:${nodeId}:${name}`) : undefined, all = this.fines.get(`${group.id}:0:${name}`);
    return here !== undefined ? { value: here, from: "forum" } : all !== undefined ? { value: all, from: "group" } : {};
  }

  forums(right: Right = "view"): number[] {
    return [...this.nodes.keys()].filter((id) => this.can(right, id));
  }

  /* Private topics: in some forums, members see their own topics only. Whatever shows topics asks one of these. */

  /** Sees nothing but own topics in this forum. Its moderators see all. */
  ownOnly(nodeId: number): boolean { return !!this.nodes.get(nodeId)?.private_topics && !this.can("moderate", nodeId); }
  /** May read every topic in this forum. */
  seesAll(nodeId: number): boolean { return this.can("view", nodeId) && !this.ownOnly(nodeId); }
  /** May read this topic, as far as the place where it is decides about that. Needs forum_id and user_id. */
  sees(t: Row): boolean { return this.can("view", t.forum_id) && (!this.ownOnly(t.forum_id) || (!!this.user && t.user_id === this.user.id)); }
  /** The same as an SQL condition for the topic `t`. */
  get topics(): string {
    // The plus keeps SQLite from collecting all topics of all forums first: walking through the newest ones is much faster
    const all = this.forums(), own = all.filter((id) => this.ownOnly(id)), rest = `+t.forum_id IN ${idList(all.filter((id) => !own.includes(id)))}`;
    return own.length && this.user ? `(${rest} OR (+t.forum_id IN ${idList(own)} AND t.user_id = ${Math.trunc(Number(this.user.id))}))` : rest;
  }
  get moderatesAny() { return this.isStaff || this.forums("moderate").length > 0; }
}

/** IDs as a safe SQL list. Accepts numbers only. */
export const idList = (ids: number[]) => `(${ids.map((n) => Math.trunc(Number(n))).join(",") || "NULL"})`;
