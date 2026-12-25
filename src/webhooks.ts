/** Tells other servers what happens in the forum. */
import { inLanguage, tr } from "./i18n.ts";
import { createHmac } from "node:crypto";
import { Access } from "./access.ts";
import { db, type Row } from "./db.ts";
import { send } from "./fetch.ts";
import { on } from "./hooks.ts";
import { forumJson, iso, memberJson, postJson, topicJson } from "./json.ts";
import { settings } from "./settings.ts";
import { plain, shorten } from "./seo.ts";
import { DAY, HOUR, MIN } from "./util.ts";

export const EVENTS: Record<string, string> = {
  "topic.created": "A new topic can be read", "post.created": "A new reply can be read", "post.edited": "A post was changed",
  "topic.solved": "A reply was marked as the solution", "member.joined": "Somebody signed up", "report.created": "A post was reported",
};
export const FORMATS: Record<string, string> = { json: "JSON, for your own programs", discord: "Discord", slack: "Slack or Mattermost" };
/** After the last of these waits, a delivery counts as failed. */
const WAITS = [MIN, 5 * MIN, 30 * MIN, 2 * HOUR, 12 * HOUR];

interface News { event: string; forum?: number; text: string; url: string; data: Record<string, unknown> }
/** One line for a chat. Names and titles must not be able to call everybody there. */
const chat = (n: News, format: string) => {
  const text = format === "slack" ? n.text.replace(/[&<>]/g, (x) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[x]!) : n.text.replace(/[\\*_~`|<>@#\[\]()]/g, (x) => (x === "@" ? "@\u200b" : "\\" + x));
  return format === "slack" ? { text: `${text} <${n.url}>` } : { content: `${text} ${n.url}`, allowed_mentions: { parse: [] } };
};
export function queue(n: News) {
  const open = n.forum === undefined || new Access(null).seesAll(n.forum), now = Date.now();
  for (const w of db.all("SELECT * FROM webhooks WHERE active = 1")) {
    if (!w.events.split(" ").includes(n.event) || (w.reach === "public" && !open)) continue;
    const body = w.format === "json" ? { event: n.event, forum: settings().name, created_at: iso(now), ...n.data } : chat(n, w.format);
    db.run("INSERT INTO deliveries (webhook_id, event, body, created_at, next_at) VALUES (?, ?, ?, ?, ?)", w.id, n.event, JSON.stringify(body), now, now);
  }
}
const wanted = () => !!db.get("SELECT 1 FROM webhooks WHERE active = 1");
const TOPIC = "SELECT t.*, u.username, lu.username last_username FROM topics t JOIN users u ON u.id = t.user_id JOIN users lu ON lu.id = t.last_user_id WHERE t.id = ?";
function aboutPost(event: string, postId: number, text: (name: string, title: string) => string) {
  if (!wanted()) return;
  const p = db.get("SELECT p.*, u.username FROM posts p JOIN users u ON u.id = p.user_id WHERE p.id = ?", postId), t = p && db.get(TOPIC, p.topic_id);
  if (!p || !t) return;
  const post = postJson(p), words = event === "report.created" ? "" : shorten(plain(p.html), 200);
  queue({ event, forum: t.forum_id, text: inLanguage(settings().language, () => text(p.username, t.title)) + (words && `: ${words}`), url: post.url,
    data: { forum_node: forumJson(db.get("SELECT * FROM nodes WHERE id = ?", t.forum_id)!), topic: topicJson(t), post } });
}
on("topic.published", (e) => aboutPost("topic.created", e.postId, (n, t) => tr`${n} started “${t}”`));
on("post.published", (e) => aboutPost("post.created", e.postId, (n, t) => tr`${n} replied in “${t}”`));
on("post.edited", (e) => aboutPost("post.edited", e.postId, (n, t) => tr`The post by ${n} in “${t}” was changed`));
on("topic.solved", (e) => aboutPost("topic.solved", e.postId, (n, t) => tr`${n} solved “${t}”`));
on("report.created", (e) => aboutPost("report.created", e.postId, (n, t) => tr`The post by ${n} in “${t}” was reported`));
on("user.registered", (e) => {
  const u = wanted() && db.get("SELECT * FROM users WHERE id = ?", e.userId);
  if (u) { const member = memberJson(u); queue({ event: "member.joined", text: inLanguage(settings().language, () => tr`${u.username} joined`), url: member.url, data: { member } }); }
});
export const test = (w: Row) => db.run("INSERT INTO deliveries (webhook_id, event, body, created_at, next_at) VALUES (?1, 'test', ?2, ?3, ?3)", w.id,
  JSON.stringify(w.format === "json" ? { event: "test", forum: settings().name, created_at: iso(Date.now()) } : chat({ event: "test", text: tr`Test from ${settings().name}`, url: "", data: {} }, w.format)), Date.now());

/** Receivers check this to know that a message really comes from this forum and is not an old one sent again. */
export const signature = (secret: string, time: number, body: string) => `t=${time},v1=${createHmac("sha256", secret).update(`${time}.${body}`).digest("hex")}`;

let busy = false;
export async function deliver(now = Date.now()) {
  if (busy) return;
  busy = true;
  try {
    const due = db.all("SELECT d.*, w.url, w.secret, w.format FROM deliveries d JOIN webhooks w ON w.id = d.webhook_id WHERE d.next_at <= ? AND w.active = 1 ORDER BY d.next_at LIMIT 10", now);
    await Promise.all(due.map(async (d) => {
      let status = 0, error = "";
      try {
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (d.format === "json") Object.assign(headers, { "Denofy-Event": d.event, "Denofy-Delivery": String(d.id), "Denofy-Signature": signature(d.secret, Math.floor(now / 1000), d.body) });
        const r = await send(d.url, { method: "POST", headers, body: d.body });
        status = r.status;
        if (status < 200 || status > 299) error = `Answer ${status}: ${r.body.slice(0, 200)}`;
      } catch (e) { error = e instanceof Error ? e.message : String(e); }
      const wait = WAITS[d.tries];
      db.run("UPDATE deliveries SET tries = tries + 1, status = ?, error = ?, next_at = ? WHERE id = ?", status, error, error && wait ? now + wait : null, d.id);
    }));
  } finally { busy = false; }
}
export const cleanUp = (now = Date.now()) => db.run("DELETE FROM deliveries WHERE next_at IS NULL AND created_at < ?", now - 14 * DAY);
