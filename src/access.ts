import { mailEnabled } from "./config.ts";
import { db, type Row } from "./db.ts";
import { settings } from "./settings.ts";

export const GUEST = 1, MEMBER = 2, MODERATOR = 3, ADMIN = 4;
export type Right = "view" | "topic" | "reply" | "moderate";
export type Rights = Record<Right, boolean>;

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
  private confirm?: boolean;
  private agree?: boolean;

  constructor(user: Row | null, scopes?: ReadonlySet<string>) {
    this.user = user;
    this.scopes = scopes;
    this.group = db.get("SELECT * FROM groups WHERE id = ?", user?.group_id ?? GUEST)!;
    if (user && this.group.is_staff && !user.totp_at && settings().staff2fa === "1") {
      this.paused = true;
      this.group = db.get("SELECT * FROM groups WHERE id = ?", MEMBER)!;
    }
  }
  allows(scope: string) { return !this.scopes || this.scopes.has(scope); }
  get isStaff() { return !!this.group.is_staff && this.allows("moderate"); }
  /** Never with an API key: nothing in the admin area can be reached with one. */
  get isAdmin() { return !!this.group.is_admin && !this.scopes; }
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

  can(right: Right, nodeId: number): boolean {
    const node = this.nodes.get(nodeId);
    if (!node || node.type !== "forum") return false;
    // A subforum is only visible if the forum above it is.
    const parent = node.parent_id ? this.nodes.get(node.parent_id) : undefined;
    if (parent?.type === "forum" && !this.can("view", parent.id)) return false;
    if (right !== "view" && !this.allows(right === "moderate" ? "moderate" : "write")) return false;
    if (this.group.is_admin) return true;
    if ((!this.user || this.mustConfirm || this.mustAgree) && right !== "view") return false;
    this.perms ??= new Map(db.all(`SELECT * FROM permissions WHERE group_id IN ${idList(this.groups.map((g) => g.id))}`).map((p) => [`${p.group_id}:${p.node_id}`, p]));
    return this.groups.some((g, i) => {
      // Nobody becomes a moderator by joining a group on their own.
      if (i > 0 && right === "moderate" && (this.paused || g.joining === "open" || g.joining === "auto")) return false;
      const rights = this.perms!.get(`${g.id}:${nodeId}`) ?? (i === 0 ? defaultRights(g) : undefined);
      return !!rights?.view && !!rights[right];
    });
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
