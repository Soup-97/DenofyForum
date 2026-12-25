/** How the forum looks to other programs: for the API and for webhooks. */
import { Access } from "./access.ts";
import { itemsOf, ratingOf, starsOf, versionOf, versionsOf } from "./attached.ts";
import * as files from "./files.ts";
import { fieldsOf, optionsOf, valuesOf } from "./areas.ts";
import { db, type Row } from "./db.ts";
import { labelsOf } from "./forum.ts";
import { mayLoad } from "./posting.ts";
import { questionsOf } from "./questions.ts";
import { absolute, guest } from "./seo.ts";
import { url } from "./util.ts";
import { seesProfile } from "./who.ts";

export const iso = (t: number | null | undefined) => (t ? new Date(t).toISOString() : null);
const person = (id: number, name?: string) => ({ id, name: name ?? (db.value("SELECT username FROM users WHERE id = ?", id) as string) });
const state = (x: Row) => x.pending ? "waiting" : x.deleted_at ? "removed" : "visible";

export const forumJson = (n: Row, a?: Access) => ({
  id: n.id, type: n.type, kind: n.kind || "forum", parent_id: n.parent_id, title: n.title, description: n.description, topics: n.topic_count, posts: n.post_count, private_topics: !!n.private_topics, answer_votes: !!n.answers && !n.kind,
  ...(a && n.type === "forum" ? { may_start_topics: a.can("topic", n.id), may_reply: a.can("reply", n.id), may_attach_files: a.fileMb > 0 && a.fine("attach", n.id), may_create_polls: a.fine("poll", n.id), may_react: a.fine("react", n.id), questions: questionsOf(n).map((q) => ({ text: q.text, required: q.must, type: q.type, options: q.options, min: q.min, max: q.max })) } : {}),
  ...(n.kind === "data" ? { fields: fieldsOf(n.id).map((f) => ({ id: f.id, name: f.title, type: f.type, required: !!f.must, options: optionsOf(f) })) } : {}),
  url: absolute(url("forum", n.id, n.title)),
});
function entryFields(t: Row) {
  const v = valuesOf([t.id]).get(t.id);
  return v ? fieldsOf(t.forum_id).filter((f) => v[f.id]).map((f) => ({ id: f.id, name: f.title, value: v[f.id] })) : [];
}
const filesJson = (postId: number) => itemsOf(postId).map((f) => ({ key: f.key, name: f.name, caption: f.note, size: f.size, downloads: f.downloads, url: absolute(files.href(f)) }));
/** Only where a topic has any: pictures of an album, versions and rating of a download. The link only for those who may download. */
function shelf(t: Row, a: Access) {
  const versions = versionsOf(t.id), may = versions.length > 0 && mayLoad(a, t);
  if (!versions.length) { const pictures = t.first_post_id ? filesJson(t.first_post_id) : []; return pictures.length ? { pictures } : {}; }
  const r = ratingOf(t.id);
  return { versions: versions.map((v) => ({ name: v.name, post_id: v.post_id, created_at: iso(v.created_at), downloads: v.downloads, link: (may && v.link) || null, files: filesJson(v.post_id) })), rating: { average: Math.round(r.average * 100) / 100, count: r.count }, support_topic_id: t.support_topic_id };
}
/** Without `a`, what guests may see. */
export const topicJson = (t: Row, a = new Access(null)) => ({
  id: t.id, forum_id: t.forum_id, title: t.title, summary: t.summary, fields: entryFields(t), author: person(t.user_id, t.username), created_at: iso(t.created_at), first_post_id: t.first_post_id,
  last_post: { id: t.last_post_id, author: person(t.last_user_id, t.last_username), created_at: iso(t.last_post_at) },
  replies: t.reply_count, views: t.view_count, votes: t.vote_count, pinned: !!t.pinned, locked: !!t.locked || !!t.comments_off, solution_id: t.solution_id,
  labels: labelsOf(t.id).map((l) => ({ id: l.id, name: l.name })), state: state(t), ...shelf(t, a), url: absolute(url("topic", t.id, t.title)),
});
export function postJson(p: Row, userId = 0) {
  const reactions = db.all("SELECT type, COUNT(*) n, MAX(user_id = ?) mine FROM reactions WHERE post_id = ? GROUP BY type", userId, p.id);
  const version = versionOf(p.id), stars = starsOf(p.id), list = filesJson(p.id);
  return {
    id: p.id, topic_id: p.topic_id, author: person(p.user_id, p.username), text: p.body, html: p.html, created_at: iso(p.created_at), edited_at: iso(p.edited_at),
    reactions: Object.fromEntries(reactions.map((r) => [r.type, r.n])), my_reaction: reactions.find((r) => r.mine)?.type ?? null, votes: p.vote_count, my_vote: !!db.get("SELECT 1 FROM post_votes WHERE post_id = ? AND user_id = ?", p.id, userId), state: state(p), ...(version ? { version: version.name } : {}), ...(stars ? { stars } : {}), ...(list.length ? { files: list } : {}), url: absolute(`/post/${p.id}`),
  };
}
/** Without `a`, what guests may see. */
export const memberJson = (u: Row, a = guest(), all = seesProfile(a, u)) => ({
  id: u.id, name: u.username, title: u.title, location: all ? u.location : "", about: all ? u.bio : "", group: db.value("SELECT name FROM groups WHERE id = ?", u.group_id) as string,
  posts: u.post_count, joined_at: iso(u.created_at), avatar: u.avatar_at ? absolute(`/avatar/${u.id}?v=${u.avatar_at}`) : null, url: absolute(url("member", u.id, u.username)),
});
