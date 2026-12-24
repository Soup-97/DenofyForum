/** Where the other forum software keeps what we need. Every function only reads. */
import type { Row } from "../db.ts";
import { readable, wrapOld } from "../old-passwords.ts";
import type { Dump } from "./sql.ts";
import { entities, fromBBCode, fromDiscourse, fromFlarum, oldPhpbb, plainOf, unwrap, type Context } from "./text.ts";

export interface User { id: number; name: string; email: string; pass: string; created: number; seen: number; verified: boolean; bannedUntil?: number | null; banned?: boolean; reason?: string; location?: string; title?: string; bio?: string }
/** `position` only has to sort. A `label` isn't a place but a mark on topics. */
export interface Place { id: number; parent: number; kind: "category" | "forum" | "label"; title: string; description: string; position: number; slug?: string }
export interface Topic { id: number; forum: number; labels?: number[]; user: number; guest?: string; title: string; created: number; pinned: boolean; locked: boolean; views: number; solution?: number }
export interface Post { id: number; topic: number; user: number; guest?: string; created: number; edited: number; text: (x: Context & { topicPost: (t: string, n: string) => number | undefined }) => string; number?: number }
/** `paths` are possible places below the folder with the uploads. */
export interface Upload { id: string; post: number; user: number; name: string; paths: string[] }
export interface Source {
  title: string; core: string[]; tables: Record<string, string>;
  /** Which folder --files expects. */
  folder: string;
  /** Speeds up reading. */
  indexes: [table: string, column: string][];
  users(d: Dump): Iterable<User>; places(d: Dump): Iterable<Place>; topics(d: Dump): Iterable<Topic>;
  /** Oldest first. */
  posts(d: Dump): Iterable<Post>;
  likes?(d: Dump): Iterable<{ post: number; user: number; at: number }>;
  uploads?(d: Dump): Iterable<Upload>;
}

const at = (seconds: unknown) => Number(seconds ?? 0) * 1000;
const time = (s: unknown) => s ? Date.parse(String(s).trim().replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00").replace(/(T[\d:.]+)$/, "$1Z")) || 0 : 0;
const hash = (kind: string, h: string) => readable(h ?? "") ? wrapOld(kind, h) : "";
/** A dump may lack a table that only an extension creates. The reader makes an empty one then. */
function* map<T>(rows: Iterable<Row>, fn: (r: Row) => T): Generator<T> { for (const r of rows) yield fn(r); }

const phpbb: Source = {
  title: "phpBB", core: ["users", "forums", "topics", "posts"], folder: "files", indexes: [["profile_fields_data", "user_id"], ["banlist", "ban_userid"]],
  tables: {
    users: "user_id# user_type# username user_password user_email user_regdate# user_lastvisit# user_from",
    profile_fields_data: "user_id# pf_phpbb_location", banlist: "ban_userid# ban_end# ban_give_reason ban_exclude#",
    forums: "forum_id# parent_id# left_id# forum_type# forum_name forum_desc forum_desc_uid",
    topics: "topic_id# forum_id# topic_title topic_poster# topic_first_poster_name topic_time# topic_views# topic_type# topic_status# topic_visibility# topic_approved#",
    posts: "post_id# topic_id# poster_id# post_time# post_username post_text bbcode_uid post_edit_time# post_visibility# post_approved#",
    attachments: "attach_id# post_msg_id# in_message# poster_id# physical_filename real_filename",
  },
  users: (d) => map(d.each(`SELECT u.*, COALESCE(p.pf_phpbb_location, u.user_from) place, b.ban_userid banned, b.ban_end, b.ban_give_reason FROM {users} u LEFT JOIN {profile_fields_data} p ON p.user_id = u.user_id
      LEFT JOIN {banlist} b ON b.ban_userid = u.user_id AND COALESCE(b.ban_exclude, 0) = 0 WHERE u.user_type <> 2 GROUP BY u.user_id ORDER BY u.user_id`), (u) => ({
    id: u.user_id, name: entities(u.username), email: entities(u.user_email ?? ""), pass: hash("phpbb", u.user_password), created: at(u.user_regdate), seen: at(u.user_lastvisit), verified: u.user_type !== 1,
    banned: !!u.banned, bannedUntil: at(u.ban_end) || null, reason: entities(u.ban_give_reason ?? ""), location: entities(u.place ?? "") })),
  places: (d) => map(d.each("SELECT * FROM {forums} WHERE forum_type < 2"), (f) => ({ id: f.forum_id, parent: f.parent_id, kind: f.forum_type ? "forum" : "category", title: entities(f.forum_name), description: plainOf(oldPhpbb(unwrap(f.forum_desc ?? ""), f.forum_desc_uid ?? "")), position: f.left_id })),
  topics: (d) => map(d.each("SELECT * FROM {topics} WHERE topic_status <> 2 AND COALESCE(topic_visibility, topic_approved, 1) = 1 ORDER BY topic_time, topic_id"), (t) => ({
    id: t.topic_id, forum: t.forum_id, user: t.topic_poster, guest: entities(t.topic_first_poster_name ?? ""), title: entities(t.topic_title), created: at(t.topic_time), pinned: t.topic_type > 0, locked: t.topic_status === 1, views: t.topic_views })),
  posts: (d) => map(d.each("SELECT * FROM {posts} WHERE COALESCE(post_visibility, post_approved, 1) = 1 ORDER BY post_time, post_id"), (p) => ({
    id: p.post_id, topic: p.topic_id, user: p.poster_id, guest: entities(p.post_username ?? ""), created: at(p.post_time), edited: at(p.post_edit_time),
    text: (x) => fromBBCode(/^<[rt][ >]/.test(p.post_text ?? "") ? unwrap(p.post_text) : oldPhpbb(p.post_text ?? "", p.bbcode_uid ?? ""), x) })),
  // The newest attachment has the number 0 in the text.
  *uploads(d) {
    let post = 0, n = 0;
    for (const a of d.each("SELECT * FROM {attachments} WHERE COALESCE(in_message, 0) = 0 ORDER BY post_msg_id, attach_id DESC")) {
      if (a.post_msg_id !== post) { post = a.post_msg_id; n = 0; }
      yield { id: String(n++), post, user: a.poster_id, name: entities(a.real_filename ?? ""), paths: [a.physical_filename] };
    }
  },
};

const mybb: Source = {
  title: "MyBB", core: ["users", "forums", "threads", "posts"], folder: "uploads", indexes: [["banned", "uid"]],
  tables: {
    users: "uid# username password salt email regdate# lastactive# usergroup# usertitle", banned: "uid# lifted# reason",
    forums: "fid# name description linkto type pid# disporder#",
    threads: "tid# fid# subject uid# username dateline# views# sticky# closed visible#",
    posts: "pid# tid# uid# username dateline# message edittime# visible#",
    attachments: "aid# pid# uid# filename attachname visible#",
  },
  users: (d) => map(d.each("SELECT u.*, b.uid banned, b.lifted, b.reason FROM {users} u LEFT JOIN {banned} b ON b.uid = u.uid GROUP BY u.uid ORDER BY u.uid"), (u) => ({
    id: u.uid, name: entities(u.username), email: u.email ?? "", pass: /^[0-9a-f]{32}$/i.test(u.password ?? "") && u.salt ? wrapOld("mybb", u.password, u.salt) : hash("hash", u.password), created: at(u.regdate), seen: at(u.lastactive), verified: u.usergroup !== 5,
    banned: !!u.banned, bannedUntil: at(u.lifted) || null, reason: u.reason ?? "", title: u.usertitle ?? "" })),
  places: (d) => map(d.each("SELECT * FROM {forums} WHERE COALESCE(linkto, '') = ''"), (f) => ({ id: f.fid, parent: f.pid, kind: f.type === "c" ? "category" : "forum", title: entities(f.name), description: plainOf(entities(f.description ?? "")), position: f.disporder })),
  topics: (d) => map(d.each("SELECT * FROM {threads} WHERE visible = 1 AND COALESCE(closed, '') NOT LIKE 'moved|%' ORDER BY dateline, tid"), (t) => ({
    id: t.tid, forum: t.fid, user: t.uid, guest: t.username, title: t.subject, created: at(t.dateline), pinned: !!t.sticky, locked: t.closed === "1", views: t.views })),
  posts: (d) => map(d.each("SELECT * FROM {posts} WHERE visible = 1 ORDER BY dateline, pid"), (p) => ({ id: p.pid, topic: p.tid, user: p.uid, guest: p.username, created: at(p.dateline), edited: at(p.edittime), text: (x) => fromBBCode(p.message ?? "", x) })),
  uploads: (d) => map(d.each("SELECT * FROM {attachments} WHERE pid > 0 AND visible = 1 ORDER BY pid, aid"), (a) => ({ id: String(a.aid), post: a.pid, user: a.uid, name: a.filename ?? "", paths: [a.attachname] })),
};

const flarum: Source = {
  title: "Flarum", core: ["users", "discussions", "posts"], folder: "", indexes: [["discussion_tag", "discussion_id"]],
  tables: {
    users: "id# username email is_email_confirmed# password bio joined_at last_seen_at suspended_until suspend_reason",
    tags: "id# name slug description parent_id# position#", discussion_tag: "discussion_id# tag_id#",
    discussions: "id# title created_at user_id# is_sticky# is_locked# hidden_at view_count# best_answer_post_id# is_private# is_approved#",
    posts: "id# discussion_id# created_at user_id# type content edited_at hidden_at is_private# is_approved#",
    post_likes: "post_id# user_id# created_at",
  },
  users: (d) => map(d.each("SELECT * FROM {users} ORDER BY id"), (u) => ({ id: u.id, name: u.username, email: u.email ?? "", pass: hash("hash", u.password), created: time(u.joined_at), seen: time(u.last_seen_at), verified: !!u.is_email_confirmed,
    banned: time(u.suspended_until) > Date.now(), bannedUntil: time(u.suspended_until), reason: u.suspend_reason ?? "", bio: u.bio ?? "" })),
  *places(d) {
    yield { id: 0, parent: 0, kind: "forum", title: "General", description: "Topics without a tag", position: 1e6 };
    yield* map(d.each("SELECT * FROM {tags}"), (t): Place => ({ id: t.id, parent: t.parent_id ?? 0, kind: t.position === null ? "label" : "forum", title: t.name, description: t.description ?? "", position: t.position ?? 0, slug: t.slug }));
  },
  *topics(d) {
    const tags = d.all("SELECT * FROM {tags}"), byId = new Map(tags.map((t) => [t.id, t]));
    for (const t of d.each("SELECT * FROM {discussions} WHERE hidden_at IS NULL AND COALESCE(is_private, 0) = 0 AND COALESCE(is_approved, 1) = 1 ORDER BY created_at, id")) {
      const mine = d.all("SELECT tag_id FROM {discussion_tag} WHERE discussion_id = ?", t.id).map((x) => byId.get(x.tag_id)).filter((x): x is Row => !!x);
      // A child tag says more than the tag above it.
      const place = mine.find((x) => x.position !== null && x.parent_id) ?? mine.find((x) => x.position !== null);
      yield { id: t.id, forum: place?.id ?? 0, labels: mine.filter((x) => x.position === null).map((x) => x.id), user: t.user_id ?? 0, title: t.title, created: time(t.created_at), pinned: !!t.is_sticky, locked: !!t.is_locked, views: t.view_count ?? 0, solution: t.best_answer_post_id ?? 0 };
    }
  },
  posts: (d) => map(d.each("SELECT * FROM {posts} WHERE type = 'comment' AND hidden_at IS NULL AND COALESCE(is_private, 0) = 0 AND COALESCE(is_approved, 1) = 1 ORDER BY created_at, id"), (p) => ({ id: p.id, topic: p.discussion_id, user: p.user_id ?? 0, created: time(p.created_at), edited: time(p.edited_at), text: (x) => fromFlarum(p.content ?? "", x) })),
  likes: (d) => map(d.each("SELECT * FROM {post_likes}"), (l) => ({ post: l.post_id, user: l.user_id, at: time(l.created_at) })),
};

const discourse: Source = {
  title: "Discourse", core: ["users", "categories", "topics", "posts"], folder: "public", indexes: [["user_emails", "user_id"], ["user_passwords", "user_id"], ["user_profiles", "user_id"], ["discourse_solved_solved_topics", "topic_id"], ["topic_custom_fields", "topic_id"], ["uploads", "id"]],
  tables: {
    users: "id# username created_at last_seen_at active# staged# suspended_till title password_hash salt password_algorithm", user_passwords: "user_id# password_hash password_salt password_algorithm",
    user_emails: "user_id# email primary#", user_profiles: "user_id# bio_raw location",
    categories: "id# name slug description parent_category_id# position# topic_id#",
    topics: "id# title created_at user_id# category_id# archetype pinned_at closed# archived# deleted_at visible# views#",
    posts: "id# topic_id# user_id# raw created_at last_version_at version# post_type# deleted_at hidden# post_number#",
    post_actions: "post_id# user_id# post_action_type_id# deleted_at created_at", discourse_solved_solved_topics: "topic_id# answer_post_id#", topic_custom_fields: "topic_id# name value",
    uploads: "id# sha1 url original_filename user_id#", post_uploads: "post_id# upload_id#", upload_references: "upload_id# target_id# target_type",
  },
  users: (d) => map(d.each(`SELECT u.*, e.email, w.password_hash new_hash, w.password_salt new_salt, w.password_algorithm new_kind, p.bio_raw, p.location FROM {users} u LEFT JOIN {user_emails} e ON e.user_id = u.id AND e."primary" = 1
      LEFT JOIN {user_passwords} w ON w.user_id = u.id LEFT JOIN {user_profiles} p ON p.user_id = u.id WHERE u.id > 0 GROUP BY u.id ORDER BY u.id`), (u) => {
    const h = u.new_hash ?? u.password_hash ?? "", salt = u.new_salt ?? u.salt ?? "", rounds = /^\$pbkdf2-sha256\$i=(\d+),l=32\$$/.exec(u.new_kind ?? u.password_algorithm ?? "$pbkdf2-sha256$i=64000,l=32$")?.[1];
    return { id: u.id, name: u.username, email: u.email ?? "", pass: /^[0-9a-f]{64}$/.test(h) && salt && Number(rounds) > 0 && Number(rounds) <= 2_000_000 ? wrapOld("pbkdf2", h, salt, rounds!) : "", created: time(u.created_at), seen: time(u.last_seen_at), verified: !!u.active,
      banned: time(u.suspended_till) > Date.now(), bannedUntil: time(u.suspended_till), location: u.location ?? "", bio: u.bio_raw ?? "", title: u.title ?? "" };
  }),
  places: (d) => map(d.each("SELECT * FROM {categories}"), (c) => ({ id: c.id, parent: c.parent_category_id ?? 0, kind: "forum", title: c.name, description: entities((c.description ?? "").replace(/<[^>]*>/g, "")), position: c.position ?? 0, slug: c.slug })),
  topics: (d) => map(d.each(`SELECT t.*, COALESCE(s.answer_post_id, CAST(f.value AS INTEGER), 0) solution FROM {topics} t LEFT JOIN {discourse_solved_solved_topics} s ON s.topic_id = t.id LEFT JOIN {topic_custom_fields} f ON f.topic_id = t.id AND f.name = 'accepted_answer_post_id'
      WHERE t.archetype <> 'private_message' AND t.deleted_at IS NULL AND COALESCE(t.visible, 1) = 1 AND t.id NOT IN (SELECT topic_id FROM {categories} WHERE topic_id IS NOT NULL) GROUP BY t.id ORDER BY t.created_at, t.id`), (t) => ({
    id: t.id, forum: t.category_id ?? 0, user: t.user_id, title: t.title, created: time(t.created_at), pinned: !!t.pinned_at, locked: !!(t.closed || t.archived), views: t.views ?? 0, solution: t.solution })),
  posts: (d) => map(d.each("SELECT * FROM {posts} WHERE post_type IN (1, 2) AND deleted_at IS NULL AND COALESCE(hidden, 0) = 0 AND raw <> '' ORDER BY created_at, id"), (p) => ({
    id: p.id, topic: p.topic_id, number: p.post_number, user: p.user_id ?? 0, created: time(p.created_at), edited: p.version > 1 ? time(p.last_version_at) : 0, text: (x) => fromDiscourse(p.raw, x) })),
  likes: (d) => map(d.each("SELECT * FROM {post_actions} WHERE post_action_type_id = 2 AND deleted_at IS NULL"), (l) => ({ post: l.post_id, user: l.user_id, at: time(l.created_at) })),
  uploads: (d) => map(d.each("SELECT DISTINCT x.post_id, u.* FROM (SELECT post_id, upload_id FROM {post_uploads} UNION SELECT target_id, upload_id FROM {upload_references} WHERE target_type = 'Post') x JOIN {uploads} u ON u.id = x.upload_id ORDER BY 1, u.id"), (u) => ({
    id: u.sha1 ?? "", post: u.post_id, user: u.user_id, name: u.original_filename ?? "", paths: [(u.url ?? "").replace(/^\//, ""), (u.url ?? "").replace(/^\/?uploads\//, "")] })),
};

const xenforo: Source = {
  title: "XenForo", core: ["user", "node", "thread", "post"], folder: "internal_data/attachments", indexes: [["user_authenticate", "user_id"], ["user_ban", "user_id"], ["user_profile", "user_id"], ["thread_question", "thread_id"], ["attachment_data", "data_id"]],
  tables: {
    user: "user_id# username email user_state is_banned# register_date# last_activity# custom_title", user_authenticate: "user_id# data", user_ban: "user_id# end_date# user_reason", user_profile: "user_id# location about",
    node: "node_id# title description node_type_id parent_node_id# lft#",
    thread: "thread_id# node_id# title user_id# username post_date# sticky# discussion_state discussion_open# discussion_type view_count#", thread_question: "thread_id# solution_post_id#",
    post: "post_id# thread_id# user_id# username post_date# message message_state last_edit_date#",
    attachment: "attachment_id# data_id# content_type content_id#", attachment_data: "data_id# user_id# filename file_key file_hash",
    reaction_content: "content_type content_id# reaction_user_id# reaction_date#", liked_content: "content_type content_id# like_user_id# like_date#",
  },
  users: (d) => map(d.each(`SELECT u.*, a.data, b.end_date, b.user_reason, p.location, p.about FROM {user} u LEFT JOIN {user_authenticate} a ON a.user_id = u.user_id LEFT JOIN {user_ban} b ON b.user_id = u.user_id
      LEFT JOIN {user_profile} p ON p.user_id = u.user_id GROUP BY u.user_id ORDER BY u.user_id`), (u) => ({
    id: u.user_id, name: u.username, email: u.email ?? "", pass: hash("hash", /\$(?:2[abxy]\$\d\d\$[./0-9A-Za-z]{53}|[PH]\$[./0-9A-Za-z]{31})/.exec((u.data ?? "").replaceAll("\\/", "/"))?.[0] ?? ""), created: at(u.register_date), seen: at(u.last_activity), verified: u.user_state === "valid",
    banned: !!u.is_banned, bannedUntil: at(u.end_date) || null, reason: u.user_reason ?? "", location: u.location ?? "", bio: plainOf(u.about ?? ""), title: plainOf(u.custom_title ?? "") })),
  places: (d) => map(d.each("SELECT * FROM {node} WHERE node_type_id IN ('Category', 'Forum')"), (n) => ({ id: n.node_id, parent: n.parent_node_id ?? 0, kind: n.node_type_id === "Category" ? "category" : "forum", title: n.title, description: plainOf(n.description ?? ""), position: n.lft })),
  topics: (d) => map(d.each("SELECT t.*, q.solution_post_id FROM {thread} t LEFT JOIN {thread_question} q ON q.thread_id = t.thread_id WHERE t.discussion_state = 'visible' AND COALESCE(t.discussion_type, '') <> 'redirect' ORDER BY t.post_date, t.thread_id"), (t) => ({
    id: t.thread_id, forum: t.node_id, user: t.user_id, guest: t.username, title: t.title, created: at(t.post_date), pinned: !!t.sticky, locked: t.discussion_open === 0, views: t.view_count, solution: t.solution_post_id ?? 0 })),
  posts: (d) => map(d.each("SELECT * FROM {post} WHERE message_state = 'visible' ORDER BY post_date, post_id"), (p) => ({ id: p.post_id, topic: p.thread_id, user: p.user_id, guest: p.username, created: at(p.post_date), edited: at(p.last_edit_date), text: (x) => fromBBCode(p.message ?? "", x) })),
  likes: (d) => map(d.each("SELECT content_id, reaction_user_id who, reaction_date day FROM {reaction_content} WHERE content_type = 'post' UNION SELECT content_id, like_user_id, like_date FROM {liked_content} WHERE content_type = 'post'"), (l) => ({ post: l.content_id, user: l.who, at: at(l.day) })),
  uploads: (d) => map(d.each("SELECT a.attachment_id, a.content_id, x.* FROM {attachment} a JOIN {attachment_data} x ON x.data_id = a.data_id WHERE a.content_type = 'post' ORDER BY a.content_id, a.attachment_id"), (a) => ({
    id: String(a.attachment_id), post: a.content_id, user: a.user_id, name: a.filename ?? "", paths: [a.file_key, a.file_hash].filter(Boolean).map((k) => `${Math.floor(a.data_id / 1000)}/${a.data_id}-${k}.data`) })),
};

export const sources: Record<string, Source> = { phpbb, mybb, flarum, discourse, xenforo };
