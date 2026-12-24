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
    return this.nodeMap ??= new Map(db.all("SELECT * FROM nodes ORDER BY position, id").map((n) => [n.id, n]));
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
  get moderatesAny() { return this.isStaff || this.forums("moderate").length > 0; }
}

/** IDs as a safe SQL list. Accepts numbers only. */
export const idList = (ids: number[]) => `(${ids.map((n) => Math.trunc(Number(n))).join(",") || "NULL"})`;
