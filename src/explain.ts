/** Says why a member may or may not do something. It asks the same functions that decide everywhere else, and only puts their answer into words. */
import { Access, type Decision, type Fine, type Reason, type Right, isFine } from "./access.ts";
import { isBanned } from "./auth.ts";
import type { Row } from "./db.ts";
import { linksHeld, needsApproval } from "./forum.ts";
import { html, type Raw } from "./html.ts";
import { tr } from "./i18n.ts";
import * as P from "./posting.ts";
import { settings } from "./settings.ts";
import { LEVELS, trustOf } from "./trust.ts";
import { numericDate, plural } from "./util.ts";

export interface Answer { yes: boolean; why: { yes?: boolean; text: Raw }[] }

function words(r: Reason, forumId: number): { yes?: boolean; text: Raw } {
  if (r.code === "admin") return { yes: true, text: html`Full administrators can always do everything.` };
  if (r.code === "guest") return { yes: false, text: html`Visitors who aren't logged in can only read.` };
  if (r.code === "confirm") return { yes: false, text: html`The email address isn't confirmed yet, and the settings ask for that before writing.` };
  if (r.code === "agree") return { yes: false, text: html`The rules have changed, and this member hasn't agreed to them yet.` };
  if (r.code === "hidden") return { yes: false, text: html`The forum lies in <a href="/admin/forums/${r.node!.id}">${r.node!.title}</a>, which this member can't read.` };
  if (r.code !== "group") return { yes: false, text: html`This forum doesn't exist.` };
  const name = tr(r.group.name), who = r.main ? tr`Main group “${name}”` : tr`Additional group “${name}”`;
  if (r.but === "read") return { yes: false, text: html`${who}: has this permission, but can't read the forum, so it doesn't count.` };
  if (r.but === "joining") return { yes: false, text: html`${who}: people can join this group on their own, so it never gives the right to moderate.` };
  if (r.from === "forum") return { yes: r.yes, text: r.yes ? html`${who}: allowed in <a href="/admin/forums/${forumId}">this forum</a>.` : html`${who}: not allowed in <a href="/admin/forums/${forumId}">this forum</a>.` };
  if (r.from === "group") return { yes: r.yes, text: r.yes ? html`${who}: allowed in the <a href="/admin/groups/${r.group.id}/rights">permissions of the group</a>.` : html`${who}: not allowed in the <a href="/admin/groups/${r.group.id}/rights">permissions of the group</a>.` };
  if (r.from === "standard") return { yes: r.yes, text: r.yes ? html`${who}: nothing is set, and the standard is yes.` : html`${who}: nothing is set, and the standard is no.` };
  return { text: html`${who}: says nothing about it.` };
}

/** What has to be allowed in the forum before a finer right can count. */
const BASE: Partial<Record<Fine, Right>> = { edit: "reply", delete: "reply", poll: "topic", vote: "reply", react: "view", download: "view", attach: "reply" };

export function explain(u: Row | null, forumId: number, right: Right | Fine): Answer {
  const why: Answer["why"] = [], say = (yes: boolean | undefined, text: Raw) => { why.push({ yes, text }); };
  if (u && isBanned(u)) {
    say(false, u.banned_until ? html`The account is banned until ${numericDate(u.banned_until)}. Nobody can log in with it.` : html`The account is banned. Nobody can log in with it.`);
    if (right !== "view") return { yes: false, why };
    say(undefined, html`Without logging in, they see what every visitor sees:`);
    u = null;
  }
  const a = new Access(u), use = (d: Decision) => { for (const r of d.reasons) why.push(words(r, forumId)); return d.yes; };
  if (a.paused) say(undefined, html`Team permissions are on hold until this member sets up two-factor login. Until then, those of the group “${tr(a.group.name)}” count.`);
  let yes: boolean;
  if (!isFine(right)) yes = use(a.decide(right, forumId));
  else {
    const base = BASE[right];
    // A post of one's own from this moment, in an open topic: the real rules decide about it.
    const t = { id: 0, forum_id: forumId, first_post_id: 1, user_id: u?.id ?? 0 } as Row, p = { id: 2, user_id: u?.id, created_at: Date.now() } as Row, mod = a.can("moderate", forumId);
    if (u && mod && !a.group.is_admin && (right === "edit" || right === "delete")) { say(true, html`Moderators of this forum can change and delete every post.`); use(a.decide("moderate", forumId)); yes = right === "edit" ? P.mayChange(a, p, t) : P.mayDelete(a, p, t); }
    else {
      if (base) { say(undefined, base === "view" ? html`They have to be able to read the forum:` : base === "topic" ? html`They have to be able to start topics:` : html`They have to be able to reply:`); use(a.decide(base, forumId)); say(undefined, html`Besides that, the permission itself:`); }
      use(a.decideFine(right, right === "message" ? 0 : forumId));
      yes = right === "edit" ? P.mayChange(a, p, t) : right === "delete" ? P.mayDelete(a, p, t) : right === "vote" ? P.mayVote(a, t) : a.fine(right, right === "message" ? 0 : forumId) && (!base || a.can(base, forumId) || (right === "attach" && a.can("topic", forumId)));
      const minutes = a.minutes(forumId);
      if (yes && (right === "edit" || right === "delete")) say(undefined, minutes ? html`Only for ${P.duration(minutes)} after posting.` : html`At any time after posting.`);
    }
    if (right === "attach" && !a.fileMb) { yes = false; say(false, html`The groups of this member have no space for files.`); }
  }
  if (yes && right === "view" && a.nodes.get(forumId)?.private_topics) say(undefined, a.ownOnly(forumId) ? u ? html`Topics are private here: they see only their own.` : html`Topics are private here: visitors see none.` : html`Topics are private here. They see all, because they moderate this forum.`);
  if (u && yes && (right === "topic" || right === "reply")) {
    if (needsApproval(a, forumId, "")) say(undefined, u.held ? html`Posts wait for a moderator, because the address was found in a spam database at sign-up.` : html`Posts wait for a moderator: the first ${settings().approval} are reviewed, and this member has ${plural(u.post_count, "post", "posts")}.`);
    else if (linksHeld(a, forumId, "https://example.com")) say(undefined, html`Posts with links wait for a moderator until this member has ${plural(Number(settings().holdLinks), "post", "posts")}.`);
  }
  if (u && !a.group.is_admin) say(undefined, html`Level: ${tr(LEVELS[trustOf(u)])}. It decides about wiki posts and reviews, not about this permission.`);
  return { yes, why };
}
