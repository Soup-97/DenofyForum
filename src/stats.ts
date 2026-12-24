/**
 * Numbers for administrators, without tracking people: page views and active members are only counted per day.
 * No name, address, browser or page is stored with them. Everything else is counted from what is in the forum anyway.
 */
import { db } from "./db.ts";
import { DAY } from "./util.ts";

type Kind = "active" | "views" | "guest_views";
let waiting = new Map<string, Record<Kind, number>>();

/** 2026-12-24 in the time zone of the server */
export const dayKey = (t: number): string => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
export const midnight = (t: number): number => new Date(t).setHours(0, 0, 0, 0);

export function count(kind: Kind, now = Date.now()) {
  const key = dayKey(now), row = waiting.get(key) ?? { active: 0, views: 0, guest_views: 0 };
  row[kind]++;
  waiting.set(key, row);
}
/** Writes what was counted since the last time. */
export function flush() {
  if (!waiting.size) return;
  const list = waiting;
  waiting = new Map();
  db.tx(() => { for (const [day, r] of list) db.run("INSERT INTO stats_days VALUES (?1, ?2, ?3, ?4) ON CONFLICT (day) DO UPDATE SET active = active + ?2, views = views + ?3, guest_views = guest_views + ?4", day, r.active, r.views, r.guest_views); });
}

const PROGRAM = /bot|crawl|spider|slurp|preview|monitor|curl|wget|python|java\/|go-http|headless|^$/i;
export function countView(member: boolean, agent: string) {
  if (member) count("views"); else if (!PROGRAM.test(agent)) count("guest_views");
}

/** Edges between the bars, oldest first. The last bar is not over yet. */
export function edges(range: string, now = Date.now()): number[] {
  const d = new Date(midnight(now)), at = (back: number) => range === "365" ? new Date(d.getFullYear(), d.getMonth() + 1 - back, 1).getTime()
    : new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1 - back * (range === "90" ? 7 : 1)).getTime();
  const n = range === "365" ? 12 : range === "90" ? 13 : 30;
  return Array.from({ length: n + 1 }, (_, i) => at(n - i));
}

export interface Stats {
  edges: number[]; posts: number[]; topics: number[]; members: number[]; reactions: number[]; active: number[]; views: number[]; guestViews: number[];
  /** The same time before, for comparison */
  before: { posts: number; topics: number; members: number };
  /** Topics that are at least a day old, how many of them got a reply from someone else within a day, and the median until then in ms */
  asked: number; answered: number; wait: number | null;
  /** New members, how many of them wrote something; those at least a week old, and how many were seen after that week */
  joined: number; wrote: number; week: number; stayed: number;
  forums: { id: number; title: string; topics: number; posts: number }[];
  /** First day with counted views, or empty */
  since: string;
}

export function read(range: string, now = Date.now()): Stats {
  flush();
  const e = edges(range, now), from = e[0], to = e.at(-1)!, start = from - (now - from); // as long as the time that has passed, so a month that just began compares fairly
  const each = (sql: string) => e.slice(1).map((end, i) => db.value(sql, e[i], end) as number);
  const spread = (times: number[]) => { const out = Array(e.length - 1).fill(0) as number[]; for (const t of times) { const i = e.findIndex((x) => t < x); if (i > 0) out[i - 1]++; } return out; };
  const days = db.all("SELECT * FROM stats_days WHERE day >= ? AND day < ? ORDER BY day", dayKey(from), dayKey(to));
  const sum = (k: Kind) => e.slice(1).map((end, i) => days.filter((d) => d.day >= dayKey(e[i]) && d.day < dayKey(end)).reduce((n, d) => n + d[k], 0));
  // A member active on five days of a week counts five times in a sum, so longer bars show the average of a day
  const active = e.slice(1).map((end, i) => { const list = days.filter((d) => d.day >= dayKey(e[i]) && d.day < dayKey(end)); return list.length ? Math.round(list.reduce((n, d) => n + d.active, 0) / list.length) : 0; });
  const topics = db.all(`SELECT t.created_at, (SELECT p.created_at FROM posts p WHERE p.topic_id = t.id AND p.id > t.first_post_id AND p.user_id <> t.user_id AND p.deleted_at IS NULL ORDER BY p.id LIMIT 1) reply, n.kind
    FROM topics t JOIN nodes n ON n.id = t.forum_id WHERE t.deleted_at IS NULL AND t.created_at >= ? AND t.created_at < ?`, from, to);
  const users = db.all("SELECT created_at, last_seen_at, post_count FROM users WHERE deleted_at IS NULL AND created_at >= ? AND created_at < ?", from, to);
  const asked = topics.filter((t) => !t.kind), old = asked.filter((t) => t.created_at <= now - DAY), waits = asked.filter((t) => t.reply !== null && t.reply >= t.created_at).map((t) => t.reply - t.created_at).sort((a, b) => a - b), week = users.filter((u) => u.created_at <= now - 7 * DAY);
  const total = (table: string) => db.value(`SELECT COUNT(*) FROM ${table} WHERE deleted_at IS NULL AND created_at >= ? AND created_at < ?`, start, from) as number;
  return {
    edges: e, posts: each("SELECT COUNT(*) FROM posts WHERE deleted_at IS NULL AND created_at >= ? AND created_at < ?"), topics: spread(topics.map((t) => t.created_at)), members: spread(users.map((u) => u.created_at)),
    reactions: each("SELECT COUNT(*) FROM reactions WHERE created_at >= ? AND created_at < ?"), active, views: sum("views"), guestViews: sum("guest_views"),
    before: { posts: total("posts"), topics: total("topics"), members: total("users") },
    asked: old.length, answered: old.filter((t) => t.reply !== null && t.reply - t.created_at <= DAY).length, wait: waits.length ? waits[Math.floor((waits.length - 1) / 2)] : null,
    joined: users.length, wrote: users.filter((u) => u.post_count > 0).length, week: week.length, stayed: week.filter((u) => u.last_seen_at > u.created_at + 7 * DAY).length,
    forums: db.all(`SELECT n.id, n.title, COUNT(*) posts, SUM(p.id = t.first_post_id) topics FROM posts p INDEXED BY posts_created JOIN topics t ON t.id = p.topic_id JOIN nodes n ON n.id = t.forum_id
      WHERE p.deleted_at IS NULL AND t.deleted_at IS NULL AND p.created_at >= ? AND p.created_at < ? GROUP BY n.id ORDER BY posts DESC, n.title LIMIT 30`, from, to) as Stats["forums"],
    since: db.value("SELECT MIN(day) FROM stats_days") ?? "",
  };
}
