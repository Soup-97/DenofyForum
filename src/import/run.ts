/** Brings the members, forums, topics, posts and files of another forum here. All or nothing. */
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { Access } from "../access.ts";
import { nameKey } from "../auth.ts";
import { db, type Row } from "../db.ts";
import * as files from "../files.ts";
import { render } from "../forum.ts";
import { withoutSpoilers } from "../markdown.ts";
import { DAY, fmt } from "../util.ts";
import { sources, type Place, type Upload } from "./sources.ts";
import { Dump } from "./sql.ts";

export interface Options {
  kind: string; file: string; folder?: string;
  /** Show everything to everybody at once. Otherwise only the team sees the imported forums. */
  open?: boolean;
  /** Old address. Links to it are kept relative, so they lead to the new place. */
  url?: string;
  log?: (line: string) => void;
}
export interface Report { members: number; matched: number; renamed: [from: string, to: string][]; noPassword: number; noEmail: number; forums: number; topics: number; posts: number; files: number; filesMissing: number; filesRefused: number; likes: number; failed: number }

const EMAIL = /^[\w.!#$%&'*+/=?^`{|}~-]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}$/i;
const cut = (s: string, n: number) => [...s.replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]+/gu, " ").trim()].slice(0, n).join("");

function freeName(wanted: string): string {
  let base = wanted.normalize("NFC").replace(/[^\p{L}\p{N}_-]+/gu, "_").replace(/^[_-]+|_+$/g, "");
  base = [...base].slice(0, 24).join("").slice(0, 24);
  if (base.length < 3) base = `${base || "member"}_${base ? "x" : ""}`.padEnd(3, "x");
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base.slice(0, 23 - String(n).length)}_${n}`;
    if (!db.get("SELECT 1 FROM users WHERE username_key = ?", nameKey(name))) return name;
  }
}

export async function importForum(o: Options): Promise<Report> {
  const source = Object.hasOwn(sources, o.kind) ? sources[o.kind] : undefined, log = o.log ?? (() => {});
  if (!source) throw new Error(`Can't import from “${o.kind}”. Possible are ${Object.keys(sources).join(", ")}.`);
  if (db.get("SELECT 1 FROM old_ids WHERE source = ? LIMIT 1", o.kind)) throw new Error(`A forum from ${source.title} was already imported. Restore the backup from before to start over.`);
  const folder = o.folder ? realpathSync(o.folder) : "", temp = mkdtempSync(join(tmpdir(), "denofy-import-"));
  try {
    const d = new Dump(join(temp, "old.db"), source.tables);
    log(`Reading ${o.file} …`);
    await d.load(o.file, source.core, (n) => log(`  ${fmt(n)} rows`));
    for (const [table, column] of source.indexes) d.index(table, column);
    const report = db.tx(() => transfer(o.kind, d, folder, o, log));
    d.db.close();
    return report;
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

function transfer(kind: string, d: Dump, folder: string, o: Options, log: (s: string) => void): Report {
  const source = sources[kind], now = Date.now();
  const r: Report = { members: 0, matched: 0, renamed: [], noPassword: 0, noEmail: 0, forums: 0, topics: 0, posts: 0, files: 0, filesMissing: 0, filesRefused: 0, likes: 0, failed: 0 };
  const remember = (what: string, old: string | number, id: number) => db.run("INSERT OR IGNORE INTO old_ids VALUES (?, ?, ?, ?)", kind, what, String(old), id);
  const past = (t: number) => t > 0 && t < now ? Math.trunc(t) : now;

  // Members. Nobody gets team rights from the old forum.
  const users = new Map<number, number>();
  for (const u of source.users(d)) {
    const email = u.email.trim().toLowerCase(), good = EMAIL.test(email) && email.length <= 200;
    const same = good ? db.get("SELECT id FROM users WHERE email = ?", email) : undefined;
    let id: number = same?.id;
    if (same) r.matched++;
    else {
      const name = freeName(u.name), created = past(u.created);
      if (name !== u.name) r.renamed.push([u.name, name]);
      if (!u.pass) r.noPassword++;
      if (!good) r.noEmail++;
      // Seen three days ago at the latest: whoever counts as active gets badges, and an email about them.
      // Without a hash we understand, no password fits until a new one is chosen.
      id = db.run(`INSERT INTO users (username, username_key, email, pass_hash, created_at, last_seen_at, email_verified_at, location, title, bio, banned_at, banned_until, ban_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        name, nameKey(name), good ? email : `no-address-${kind}-${u.id}`, u.pass || "none", created, Math.min(u.seen > 0 ? u.seen : created, now - 3 * DAY), good && u.verified ? created : null, cut(u.location ?? "", 60), cut(u.title ?? "", 40), (u.bio ?? "").trim().slice(0, 1000),
        u.banned ? now : null, u.banned ? u.bannedUntil || null : null, u.banned ? cut(u.reason ?? "", 500) : "").id;
      r.members++;
    }
    users.set(u.id, id);
    remember("member", u.id, id);
    remember("name", u.name.toLowerCase(), id);
  }
  log(`${fmt(r.members)} members`);
  let guest = 0;
  /** Stands for everybody who has no account any more, like a deleted member. */
  const former = () => guest ||= db.run("INSERT INTO users (username, username_key, email, pass_hash, created_at, last_seen_at, deleted_at) VALUES (?1, ?2, ?2, 'none', ?3, 0, ?3)", "Former member", `former member ${kind}`, now).id;

  // Forums. We have categories, forums in them and one level below. Whatever is deeper moves up.
  const old = new Map<number, Place>(), places = new Map<number, { id: number; kind: string; depth: number }>(), labels = new Map<number, number>();
  for (const p of source.places(d)) old.set(p.id, p);
  const addForum = (title: string, description: string, type: string, parent: number | null, position: number) => {
    const id = db.run("INSERT INTO nodes (type, title, description, parent_id, position) VALUES (?, ?, ?, ?, ?)", type, cut(title, 80) || "Untitled", cut(description, 200), parent, position).id;
    if (type === "forum") {
      r.forums++;
      if (!o.open) for (const g of db.all("SELECT id FROM groups WHERE is_staff = 0")) db.run("INSERT INTO permissions VALUES (?, ?, 0, 0, 0, 0)", id, g.id);
    }
    return id;
  };
  const place = (oldId: number, seen: number[] = []): { id: number; kind: string; depth: number } | undefined => {
    const p = old.get(oldId), done = places.get(oldId);
    if (done || !p || p.kind === "label" || seen.includes(oldId)) return done;
    let up = p.parent ? place(p.parent, [...seen, oldId]) : undefined;
    const kind = p.kind === "category" && !up ? "category" : "forum";
    let above = p.parent;
    // 0: category, 1: forum, 2: forum in a forum
    while (up && up.depth >= 2) { above = old.get(above)?.parent ?? 0; up = places.get(above); }
    const made = { id: addForum(p.title, p.description, kind, up?.id ?? null, p.position), kind, depth: kind === "category" ? 0 : up?.kind === "forum" ? 2 : 1 };
    places.set(oldId, made);
    remember("forum", oldId, made.id);
    if (p.slug) remember("slug", p.slug, made.id);
    return made;
  };
  const used = new Set<number>();
  for (const t of source.topics(d)) used.add(t.forum);
  for (const p of [...old.values()].sort((a, b) => a.position - b.position)) {
    if (p.kind === "label") labels.set(p.id, db.value("SELECT id FROM labels WHERE name = ? COLLATE NOCASE", cut(p.title, 30)) ?? db.run("INSERT INTO labels (name, color) VALUES (?, ?)", cut(p.title, 30), p.id % 6).id);
    else if (p.id !== 0 || used.has(0)) place(p.id);
  }
  let spare = 0;
  /** For topics whose forum is gone, or which were in a category. */
  const other = () => spare ||= addForum("Other topics", "Topics whose forum no longer existed", "forum", null, 1_000_000);

  const topics = new Map<number, number>(), solutions = new Map<number, number>();
  for (const t of source.topics(d)) {
    const p = places.get(t.forum), title = cut(t.title, 120).padEnd(3, "."), created = past(t.created);
    const id = db.run("INSERT INTO topics (forum_id, user_id, title, created_at, last_post_at, pinned, locked, view_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      p?.kind === "forum" ? p.id : other(), users.get(t.user) ?? former(), title, created, created, t.pinned ? 1 : 0, t.locked ? 1 : 0, Math.max(0, Math.trunc(t.views) || 0)).id;
    topics.set(t.id, id);
    if (t.solution) solutions.set(t.solution, id);
    for (const l of (t.labels ?? []).slice(0, 3)) if (labels.has(l)) db.run("INSERT OR IGNORE INTO topic_labels VALUES (?, ?)", id, labels.get(l)!);
    remember("topic", t.id, id);
  }
  log(`${fmt(r.forums)} forums, ${fmt(topics.size)} topics`);

  const uploads = new Map<number, Upload[]>();
  if (folder && source.uploads) for (const f of source.uploads(d)) { const l = uploads.get(f.post); if (l) l.push(f); else uploads.set(f.post, [f]); }
  const store = (f: Upload, owner: number): Row | undefined => {
    for (const p of f.paths) {
      let data: Buffer;
      try {
        const real = realpathSync(join(folder, p)); // the dump must not lead to other files on this computer
        if (!real.startsWith(folder + sep) || !statSync(real).isFile()) continue;
        data = readFileSync(real);
      } catch { continue; }
      const made = files.store(new Access(db.get("SELECT * FROM users WHERE id = ?", owner)!), f.name || "file", data, true);
      if (typeof made === "string") { r.filesRefused++; return undefined; }
      r.files++;
      return made;
    }
    r.filesMissing++;
    return undefined;
  };

  const posts = new Map<number, number>(), numbers = new Map<string, number>(), first = new Set<number>(), titles = new Map<number, string>(db.all("SELECT id, title FROM topics").map((t) => [t.id, t.title]));
  const base = o.url?.replace(/\/+$/, "");
  for (const p of source.posts(d)) {
    const topic = topics.get(p.topic);
    if (!topic) continue;
    const owner = users.get(p.user) ?? former(), mine = uploads.get(p.id) ?? [], stored = new Map<Upload, Row | undefined>();
    const markdown = (f: Upload) => { if (!stored.has(f)) stored.set(f, store(f, owner)); const s = stored.get(f); return s ? files.markdown(s) : f.name ? `(${f.name.replace(/[\[\]()\n]/g, "")})` : ""; };
    let body: string;
    try {
      body = p.text({ post: (x) => posts.get(Number(x)), topicPost: (t, n) => numbers.get(`${t}:${n}`), file: (x, name) => { const f = mine.find((f) => f.id === x && (!name || f.name === name)) ?? mine.find((f) => !!name && f.name === name) ?? mine.find((f) => f.id === x); return f ? markdown(f) : ""; } });
    } catch { r.failed++; body = ""; }
    const rest = mine.filter((f) => !stored.has(f)).map((f) => markdown(f)).filter((m) => m.includes("](/file/"));
    if (rest.length) body += `\n\n${rest.join("\n\n")}`;
    if (base) body = body.replaceAll(`](${base}/`, "](/");
    if (!users.has(p.user) && p.guest) body = `*Written by ${cut(p.guest, 50).replace(/[*_`\[\]\\]/g, "")}*\n\n${body}`;
    body ||= "(empty)";
    const html = render(body), created = past(p.created);
    const id = db.run("INSERT INTO posts (topic_id, user_id, body, html, created_at, edited_at, edited_by) VALUES (?, ?, ?, ?, ?, ?, ?)", topic, owner, body, html.html, created, p.edited > created ? past(p.edited) : null, p.edited > created ? owner : null).id;
    db.run("INSERT INTO posts_fts (rowid, title, body) VALUES (?, ?, ?)", id, first.has(topic) ? "" : titles.get(topic)!, withoutSpoilers(body));
    first.add(topic);
    for (const f of new Set([...stored.values()].filter((x): x is Row => !!x))) db.run("INSERT INTO file_uses (file_id, post_id) VALUES (?, ?)", f.id, id);
    posts.set(p.id, id);
    if (p.number) numbers.set(`${p.topic}:${p.number}`, id);
    remember("post", p.id, id);
    if (solutions.has(p.id) && solutions.get(p.id) === topic) db.run("UPDATE topics SET solution_id = ? WHERE id = ?", id, topic);
    if (++r.posts % 10_000 === 0) log(`  ${fmt(r.posts)} posts`);
  }
  log(`${fmt(r.posts)} posts, ${fmt(r.files)} files`);

  for (const id of topics.values()) if (!first.has(id)) {
    db.run("DELETE FROM topics WHERE id = ?", id);
    db.run("DELETE FROM old_ids WHERE source = ? AND kind = 'topic' AND new_id = ?", kind, id);
  }
  r.topics = first.size;
  if (source.likes) for (const l of source.likes(d)) {
    const post = posts.get(l.post), user = users.get(l.user);
    if (post && user && db.value("SELECT user_id FROM posts WHERE id = ?", post) !== user) r.likes += db.run("INSERT OR IGNORE INTO reactions VALUES (?, ?, 'thanks', ?)", post, user, past(l.at)).changes;
  }
  recount();
  // Everything old counts as read, or thousands of topics would be new for everybody.
  db.run("UPDATE users SET read_all_id = (SELECT COALESCE(MAX(id), 0) FROM posts)");
  return r;
}

/** Calculates everything that is only stored to be faster. */
export function recount() {
  db.tx(() => {
    db.run("UPDATE topics SET first_post_id = COALESCE((SELECT MIN(id) FROM posts WHERE topic_id = topics.id AND deleted_at IS NULL), first_post_id)");
    db.run(`UPDATE topics SET last_post_id = (SELECT MAX(p.id) FROM posts p WHERE p.topic_id = topics.id AND (p.deleted_at IS NULL OR p.id = topics.first_post_id)),
      reply_count = (SELECT COUNT(*) FROM posts p WHERE p.topic_id = topics.id AND p.deleted_at IS NULL AND p.id <> topics.first_post_id)`);
    db.run("UPDATE topics SET last_post_at = COALESCE((SELECT created_at FROM posts WHERE id = last_post_id), last_post_at), last_user_id = (SELECT user_id FROM posts WHERE id = last_post_id)");
    db.run(`UPDATE nodes SET topic_count = (SELECT COUNT(*) FROM topics WHERE forum_id = nodes.id AND deleted_at IS NULL), post_count = (SELECT COALESCE(SUM(reply_count + 1), 0) FROM topics WHERE forum_id = nodes.id AND deleted_at IS NULL),
      last_topic_id = (SELECT id FROM topics WHERE forum_id = nodes.id AND deleted_at IS NULL ORDER BY last_post_id DESC LIMIT 1)`);
    db.run(`UPDATE users SET post_count = COALESCE((SELECT COUNT(*) FROM posts p JOIN topics t ON t.id = p.topic_id WHERE p.user_id = users.id AND p.deleted_at IS NULL AND t.deleted_at IS NULL), 0)`);
    db.run("UPDATE topics SET vote_count = (SELECT COUNT(*) FROM topic_votes WHERE topic_id = topics.id)");
  });
}
