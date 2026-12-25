/** Data export and account deletion (GDPR Art. 15, 17 and 20). */
import { randomBytes } from "node:crypto";
import { Access } from "./access.ts";
import { itemsOf } from "./attached.ts";
import { db, type Row } from "./db.ts";
import * as files from "./files.ts";
import { forgetVotes } from "./forum.ts";
import { hashPassword } from "./util.ts";

const iso = (t: number | null) => (t ? new Date(t).toISOString() : null);

export function exportUser(u: Row) {
  // Titles of private topics belong to those who started them
  const access = new Access(u), titled = (rows: Row[]) => rows.map(({ forum_id, author_id, ...r }) => access.nodes.get(forum_id)?.private_topics && !access.sees({ forum_id, user_id: author_id }) ? { ...r, ...("topic" in r ? { topic: "" } : { title: "" }) } : r);
  const dated = (rows: Row[]) => rows.map((r) => ({ ...r, created_at: iso(r.created_at) }));
  return {
    exported_at: iso(Date.now()),
    account: { id: u.id, name: u.username, email: u.email, email_confirmed_at: iso(u.email_verified_at), email_notifications: { mentions: !!u.mail_mentions, replies: !!u.mail_replies, messages: !!u.mail_messages, topics: !!u.mail_topics, weekly: !!u.mail_weekly, solutions: !!u.mail_solutions, reactions: !!u.mail_reactions, reminders: !!u.mail_reminders, badges: !!u.mail_badges, groups: !!u.mail_groups },
      not_shown_on_the_site: u.here_off.split(" ").filter(Boolean), no_browser_messages: u.push_off.split(" ").filter(Boolean), who_sees_profile: u.see_profile, who_sees_online: u.see_online, who_may_write: u.may_write, invited_by: u.invited_by, title: u.title, location: u.location, bio: u.bio, language: u.language, theme: u.skin, registered_at: iso(u.created_at), last_seen_at: iso(u.last_seen_at), agreed_to_rules_at: iso(u.rules_at) },
    earlier_names: db.all("SELECT name, changed_at, by_id FROM old_names WHERE user_id = ? ORDER BY id", u.id).map((o) => ({ name: o.name, until: iso(o.changed_at), changed_by: o.by_id ? "administrators" : "me" })),
    posts: dated(titled(db.all("SELECT p.id, t.title topic, p.body, p.created_at, t.forum_id, t.user_id author_id FROM posts p JOIN topics t ON t.id = p.topic_id WHERE p.user_id = ? ORDER BY p.id", u.id))),
    entries: db.all("SELECT id, title, summary FROM topics t WHERE user_id = ? AND (summary <> '' OR EXISTS (SELECT 1 FROM data_values v WHERE v.topic_id = t.id)) ORDER BY id", u.id).map((t) => ({ title: t.title, summary: t.summary, fields: db.all("SELECT f.title name, v.value FROM data_values v JOIN data_fields f ON f.id = v.field_id WHERE v.topic_id = ? ORDER BY f.position, f.id", t.id) })),
    albums_and_versions: db.all("SELECT p.id, v.name, v.link, r.stars FROM posts p LEFT JOIN versions v ON v.post_id = p.id LEFT JOIN ratings r ON r.post_id = p.id WHERE p.user_id = ? AND (v.post_id OR r.post_id OR EXISTS (SELECT 1 FROM attachments a WHERE a.post_id = p.id)) ORDER BY p.id", u.id)
      .map((p) => ({ post_id: p.id, ...(p.name ? { version: p.name, link: p.link } : {}), ...(p.stars ? { stars: p.stars } : {}), files: itemsOf(p.id).map((f) => ({ name: f.name, caption: f.note })) })),
    messages: dated(db.all("SELECT c.title subject, m.html, m.created_at FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.user_id = ? ORDER BY m.id", u.id)),
    drafts: db.all("SELECT key, title, body, updated_at FROM drafts WHERE user_id = ?", u.id).map((d) => ({ ...d, updated_at: iso(d.updated_at) })),
    scheduled_topics: db.all("SELECT title, body, publish_at FROM scheduled WHERE user_id = ?", u.id).map((d) => ({ ...d, publish_at: iso(d.publish_at) })),
    files: dated(db.all("SELECT * FROM files WHERE user_id = ? AND big_id IS NULL ORDER BY id", u.id).map((f) => ({ name: f.name, size: f.size, address: files.href(f), created_at: f.created_at }))),
    reactions: dated(db.all("SELECT post_id, type, created_at FROM reactions WHERE user_id = ?", u.id)),
    votes: db.all("SELECT p.question, o.text answer FROM poll_votes v JOIN poll_options o ON o.id = v.option_id JOIN polls p ON p.topic_id = o.topic_id WHERE v.user_id = ?", u.id),
    followed_topics: titled(db.all("SELECT t.id, t.title, t.forum_id, t.user_id author_id FROM follows f JOIN topics t ON t.id = f.topic_id WHERE f.user_id = ?", u.id)),
    groups: dated(db.all("SELECT g.name, x.created_at FROM user_groups x JOIN groups g ON g.id = x.group_id WHERE x.user_id = ?", u.id)),
    group_requests: dated(db.all("SELECT g.name, r.text, r.created_at FROM group_requests r JOIN groups g ON g.id = r.group_id WHERE r.user_id = ?", u.id)),
    profile_fields: db.all("SELECT f.title, v.value FROM profile_values v JOIN profile_fields f ON f.id = v.field_id WHERE v.user_id = ?", u.id),
    badges: dated(db.all("SELECT b.title, x.reason, x.created_at FROM user_badges x JOIN badges b ON b.id = x.badge_id WHERE x.user_id = ?", u.id)),
    following_and_muting: db.all("SELECT kind, ref id, level FROM watches WHERE user_id = ?", u.id).map((w) => ({ kind: w.kind, id: w.id, state: w.level > 0 ? "following" : "muted" })),
    bookmarks: dated(db.all("SELECT post_id, note, remind_at, created_at FROM bookmarks WHERE user_id = ?", u.id)).map((b: Row) => ({ ...b, remind_at: iso(b.remind_at) })),
    topic_votes: dated(db.all("SELECT topic_id, created_at FROM topic_votes WHERE user_id = ?", u.id)),
    answer_votes: dated(db.all("SELECT post_id, created_at FROM post_votes WHERE user_id = ?", u.id)),
    reading_positions: db.all("SELECT topic_id, last_post_id, position_id FROM topic_reads WHERE user_id = ?", u.id),
    invitations: dated(db.all("SELECT note, uses, max_uses, created_at FROM invites WHERE user_id = ?", u.id)),
    news: dated(db.all("SELECT text, created_at FROM alerts WHERE user_id = ?", u.id)),
    browsers_with_messages: dated(db.all("SELECT device, created_at FROM push_devices WHERE user_id = ?", u.id)),
    two_factor_login: !!u.totp_at,
    passkeys: dated(db.all("SELECT name, created_at FROM passkeys WHERE user_id = ?", u.id)),
    news_by_email_since: iso(u.news_at),
    messages_to_many: db.all("SELECT m.title, m.way, p.sent_at FROM mailing_people p JOIN mailings m ON m.id = p.mailing_id WHERE p.user_id = ? AND p.state = 1", u.id).map((m) => ({ title: m.title, way: m.way, sent_at: iso(m.sent_at) })),
    api_keys: dated(db.all("SELECT name, scopes, created_at FROM api_keys WHERE user_id = ?", u.id)),
    logins_with_other_accounts: dated(db.all("SELECT s.name service, i.subject, i.created_at FROM identities i JOIN login_services s ON s.id = i.service_id WHERE i.user_id = ?", u.id)),
    sites_with_access: dated(db.all("SELECT c.name, g.scope, g.created_at FROM client_grants g JOIN clients c ON c.id = g.client_id WHERE g.user_id = ?", u.id)),
    devices: db.all("SELECT device, created_at, used_at, admin_at FROM sessions WHERE user_id = ?", u.id).map((s) => ({ device: s.device, logged_in_at: iso(s.created_at), last_used_at: iso(s.used_at), ...(s.admin_at ? { administration_used_at: iso(s.admin_at) } : {}) })),
    blocked_members: db.all("SELECT u.id, u.username name FROM blocks b JOIN users u ON u.id = b.blocked_id WHERE b.user_id = ?", u.id),
    decisions: dated(db.all("SELECT kind, reason, post_id, topic_id, points, ends_at, created_at, objection, answer, withdrawn_at FROM decisions WHERE user_id = ?", u.id)).map((d: Row) => ({ ...d, ends_at: iso(d.ends_at), withdrawn_at: iso(d.withdrawn_at) })),
    team_notes: dated(db.all("SELECT text, created_at FROM member_notes WHERE user_id = ?", u.id)),
    reports: dated(db.all("SELECT post_id, reason, created_at FROM reports WHERE user_id = ?", u.id)),
    contact: dated(db.all("SELECT kind, name, email, category, target, text, created_at, outcome, answer FROM cases WHERE user_id = ?", u.id)),
  };
}

/** The last full administrator who can log in. Limited ones don't count. */
export const isLastAdmin = (u: Row) =>
  !!db.get("SELECT 1 FROM groups WHERE id = ? AND is_admin = 1", u.group_id) &&
  !db.get("SELECT 1 FROM users u JOIN groups g ON g.id = u.group_id WHERE g.is_admin = 1 AND u.deleted_at IS NULL AND (u.banned_at IS NULL OR u.banned_until < ?) AND u.id <> ?", Date.now(), u.id);

/** Removes everything personal. Posts stay without a name, or are emptied on request. */
export async function deleteUser(u: Row, withPosts: boolean) {
  const hash = await hashPassword(randomBytes(32).toString("hex"));
  const name = `Deleted member ${u.id}`; // contains spaces, so nobody can register it
  db.tx(() => {
    const names = [u.username, ...db.all("SELECT name FROM old_names WHERE user_id = ?", u.id).map((o) => o.name)];
    db.run(
      `UPDATE users SET username = ?, username_key = ?, email = ?, pass_hash = ?, group_id = 2, title = '', location = '', bio = '', skin = '',
         avatar_at = NULL, cover_at = NULL, invited_by = NULL, mail_weekly = 0, news_at = NULL, email_verified_at = NULL, mail_token = NULL, totp_secret = NULL, totp_at = NULL, ban_id = NULL, ban_reason = '', trust_fixed = NULL, held = 0, here_off = '', push_off = 'decision', see_profile = 'all', see_online = 'all', may_write = 'members', last_seen_at = 0, deleted_at = ? WHERE id = ?`, name, name.toLowerCase(), `deleted-${u.id}`, hash, Date.now(), u.id);
    for (const table of ["avatars", "sessions", "password_resets", "follows", "topic_reads", "notifications", "email_tokens", "mail_queue", "recovery_codes", "login_challenges", "known_devices", "blocks", "decisions", "drafts", "scheduled", "member_notes", "announcements_seen", "user_groups", "group_requests", "covers", "profile_values", "user_badges", "watches", "bookmarks", "alerts", "push_devices", "invites", "api_keys", "passkeys", "identities", "client_codes", "client_tokens", "client_grants", "old_names", "topic_stops", "mailing_people"]) db.run(`DELETE FROM ${table} WHERE user_id = ?`, u.id);
    forgetVotes(u.id);
    // Open reports of illegal content still have to be looked at, but no longer say who sent them.
    db.run("DELETE FROM cases WHERE user_id = ? AND kind = 'contact'", u.id);
    db.run("UPDATE cases SET user_id = NULL, name = '', email = '' WHERE user_id = ?", u.id);
    db.run("DELETE FROM blocks WHERE blocked_id = ?", u.id);
    db.run("DELETE FROM watches WHERE kind = 'member' AND ref = ?", u.id);
    for (const n of names) db.run("DELETE FROM alerts WHERE link = ?1 OR substr(text, 1, length(?2)) = ?2", `/member/${u.id}`, `${n} `);
    db.run("UPDATE mod_log SET target = ?, link = ? WHERE link LIKE ?", name, `/member/${u.id}`, `/member/${u.id}-%`);
    files.removeUnusedOf(u.id);
    db.run("DELETE FROM old_ids WHERE kind IN ('member', 'name') AND new_id = ?", u.id);
    if (!withPosts) return;
    for (const f of db.all("SELECT f.* FROM files f WHERE f.user_id = ? AND f.big_id IS NULL AND NOT EXISTS (SELECT 1 FROM file_uses x WHERE x.file_id = f.id AND (x.message_id IS NOT NULL OR x.page_id IS NOT NULL))", u.id)) files.remove(f);
    const mine = "(SELECT id FROM posts WHERE user_id = ?)";
    db.run("DELETE FROM data_values WHERE topic_id IN (SELECT id FROM topics WHERE user_id = ?)", u.id);
    db.run("UPDATE topics SET summary = '' WHERE user_id = ?", u.id);
    for (const t of ["versions", "ratings", "attachments", "file_uses"]) db.run(`DELETE FROM ${t} WHERE post_id IN ${mine}`, u.id);
    db.run(`DELETE FROM revisions WHERE post_id IN ${mine}`, u.id);
    db.run(`UPDATE posts_fts SET body = '' WHERE rowid IN ${mine}`, u.id);
    db.run("UPDATE posts SET body = '*Removed at the request of the author.*', html = '<p><em>Removed at the request of the author.</em></p>' WHERE user_id = ?", u.id);
  });
}
