/**
 * Areas that are more than a forum: articles, blogs and databases.
 * Each is a forum of another kind, so groups, rights, comments, reactions, search, moderation and export work as everywhere.
 */
import { tr } from "./i18n.ts";
import { db, type Row } from "./db.ts";
import { filterText } from "./hooks.ts";

export type Kind = "" | "articles" | "blogs" | "data" | "gallery" | "downloads";
export const KINDS: [Kind, string][] = [["", "Forum: topics and replies"], ["articles", "Articles: texts of the editors with comments"], ["blogs", "Blogs: every member writes under their own name"], ["data", "Database: entries with fields of your own"], ["gallery", "Gallery: albums with pictures"], ["downloads", "Downloads: files with versions and ratings"]];
export const isKind = (s: string): s is Kind => KINDS.some(([k]) => k === s);
/** In conditions: only real forums, where a topic waits for an answer. */
export const FORUMS_ONLY = "+t.forum_id NOT IN (SELECT id FROM nodes WHERE kind <> '')";

/** What things are called in an area of this kind. */
export function words(kind: string) {
  const forum = { fresh: tr("New topic"), none: tr("No topics yet."), first: tr("No topics yet. Start one!"), list: tr("Topics"), send: tr("Post topic"), choose: tr("Choose topics"), feed: tr("Feed of new topics") };
  if (kind === "articles") return { ...forum, fresh: tr("New article"), none: tr("No articles yet."), first: tr("No articles yet. Write the first one!"), list: tr("Articles"), send: tr("Publish"), choose: tr("Choose articles"), feed: tr("Feed of new articles") };
  if (kind === "blogs" || kind === "data") return { ...forum, fresh: tr("New entry"), none: tr("No entries yet."), first: tr("No entries yet. Write the first one!"), list: tr("Entries"), send: tr("Publish"), choose: tr("Choose entries"), feed: tr("Feed of new entries") };
  if (kind === "gallery") return { ...forum, fresh: tr("New album"), none: tr("No albums yet."), first: tr("No albums yet. Make the first one!"), list: tr("Albums"), send: tr("Publish"), choose: tr("Choose albums"), feed: tr("Feed of new albums") };
  if (kind === "downloads") return { ...forum, fresh: tr("New download"), none: tr("No downloads yet."), first: tr("No downloads yet. Offer the first one!"), list: tr("Downloads"), send: tr("Publish"), choose: tr("Choose downloads"), feed: tr("Feed of new downloads") };
  return forum;
}
/** Kinds whose entries need files, so nothing but a person can start one. */
export const needsFiles = (kind: string) => kind === "gallery" || kind === "downloads";
/** Kinds that show who wrote here, and everything by one member. */
export const byMember = (kind: string) => kind === "blogs" || needsFiles(kind);

/* ---------- Fields of a database ---------- */

export type FieldType = "text" | "long" | "number" | "date" | "choice" | "check" | "link";
export const TYPES: [FieldType, string][] = [["text", "One line"], ["long", "Several lines"], ["number", "Number"], ["date", "Date"], ["choice", "One of several answers"], ["check", "Yes or no"], ["link", "Link"]];
export const MAX_FIELDS = 20;
export interface DataField { id: number; node_id: number; title: string; type: FieldType; options: string; must: number; listed: number; position: number }
export type Values = Record<number, string>;

export const fieldsOf = (nodeId: number) => db.all("SELECT * FROM data_fields WHERE node_id = ? ORDER BY position, id", nodeId) as unknown as DataField[];
export const optionsOf = (f: DataField) => f.options.split("\n").filter(Boolean);
/** What an entry says in the fields of the area it is in now. */
export function valuesOf(topicIds: number[]): Map<number, Values> {
  const out = new Map<number, Values>();
  for (const id of topicIds) for (const v of db.all("SELECT v.field_id, v.value FROM data_values v JOIN data_fields f ON f.id = v.field_id JOIN topics t ON t.id = v.topic_id WHERE v.topic_id = ? AND f.node_id = t.forum_id", id)) {
    if (!out.has(id)) out.set(id, {});
    out.get(id)![v.field_id] = v.value;
  }
  return out;
}

/** Brings one answer into the form it is stored in. Throws nothing: an error is a text. */
function clean(f: DataField, raw: string): { value: string; error?: string } {
  const s = raw.trim();
  if (!s) return { value: "" };
  if (f.type === "number") { const n = Number(s.replace(",", ".")); return Number.isFinite(n) && Math.abs(n) < 1e15 ? { value: String(n) } : { value: s, error: tr`“${f.title}” must be a number.` }; }
  if (f.type === "date") { const d = new Date(`${s}T00:00:00Z`); return /^\d{4}-\d\d-\d\d$/.test(s) && !Number.isNaN(+d) && d.toISOString().startsWith(s) ? { value: s } : { value: s, error: tr`“${f.title}” must be a date.` }; }
  if (f.type === "check") return { value: s === "0" || s === "false" ? "" : "1" };
  if (f.type === "choice") return optionsOf(f).includes(s) ? { value: s } : { value: "", error: tr`Choose one of the answers for “${f.title}”.` };
  if (f.type === "link") return /^https?:\/\/[^\s"<>]+$/i.test(s) && URL.canParse(s) && s.length <= 500 ? { value: s } : { value: s.slice(0, 500), error: tr`“${f.title}” must be a complete address, starting with https.` };
  const max = f.type === "long" ? 3000 : 200, one = f.type === "long" ? s : s.replace(/\s+/g, " ");
  return one.length > max ? { value: one.slice(0, max), error: tr`“${f.title}” can have at most ${max} characters.` } : { value: one };
}
export function readValues(fields: DataField[], get: (f: DataField) => string): { values: Values; error: string } {
  const values: Values = {};
  let error = "";
  for (const f of fields) {
    const r = clean(f, get(f));
    if (r.value) values[f.id] = r.value;
    error ||= r.error ?? (f.must && !r.value ? tr`Fill in “${f.title}”.` : "");
  }
  return { values, error };
}
/** Everything besides title and text, for rules against spam and for the search. */
export const extraText = (summary = "", values: Values = {}) => [summary, ...Object.values(values).filter((v) => v !== "1")].filter(Boolean).join("\n");
/** With the captions of the pictures. */
export const storedText = (topicId: number): string => extraText(db.value("SELECT summary FROM topics WHERE id = ?", topicId) ?? "", valuesOf([topicId]).get(topicId)) + db.all("SELECT a.note FROM attachments a JOIN topics t ON t.first_post_id = a.post_id WHERE t.id = ? AND a.note <> '' ORDER BY a.position", topicId).map((a) => `\n${a.note}`).join("");

export const MAX_SUMMARY = 300;
/** Stores what is missing in `x` as it was. Inside a transaction of the caller. */
export function saveExtras(topicId: number, x: { summary?: string; values?: Values }) {
  if (x.summary !== undefined) db.run("UPDATE topics SET summary = ? WHERE id = ?", filterText(x.summary).slice(0, MAX_SUMMARY), topicId);
  if (!x.values) return;
  const fields = fieldsOf(db.value("SELECT forum_id FROM topics WHERE id = ?", topicId));
  for (const f of fields) {
    const v = x.values[f.id];
    if (!v) db.run("DELETE FROM data_values WHERE topic_id = ? AND field_id = ?", topicId, f.id);
    else db.run("INSERT OR REPLACE INTO data_values VALUES (?, ?, ?, ?)", topicId, f.id, f.type === "text" || f.type === "long" ? filterText(v) : v, f.type === "number" ? Number(v) : f.type === "date" ? Date.parse(v) : null);
  }
}

/* ---------- Choosing entries ---------- */

export interface Filter { q: string; by: number; is: Values; sort: string }
/** Conditions for a list of entries, with the values they need. */
export function filterSql(fields: DataField[], f: Filter): { where: string; values: (string | number)[] } {
  let where = "";
  const values: (string | number)[] = [], add = (sql: string, ...v: (string | number)[]) => { where += ` AND ${sql}`; values.push(...v); };
  if (f.by) add("t.user_id = ?", f.by);
  if (f.q) { const like = `%${f.q.replace(/[\\%_]/g, "\\$&")}%`; add("(t.title LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM data_values v JOIN data_fields d ON d.id = v.field_id WHERE v.topic_id = t.id AND d.node_id = t.forum_id AND d.type IN ('text', 'long', 'choice') AND v.value LIKE ? ESCAPE '\\'))", like, like); }
  for (const d of fields) if (f.is[d.id] && (d.type === "choice" || d.type === "check")) add("EXISTS (SELECT 1 FROM data_values v WHERE v.topic_id = t.id AND v.field_id = ? AND v.value = ?)", d.id, f.is[d.id]);
  return { where, values };
}
/** `sort` is new, title, votes, or a field: 7 upwards, -7 downwards. Entries without a value come last. */
export function orderSql(fields: DataField[], sort: string): string {
  if (sort === "title") return "t.title COLLATE NOCASE, t.id";
  if (sort === "votes") return "t.vote_count DESC, t.id DESC";
  const f = fields.find((x) => String(x.id) === sort.replace("-", "") && x.type !== "long");
  if (!f) return "t.pinned DESC, t.id DESC";
  const v = `(SELECT ${f.type === "number" || f.type === "date" ? "v.number" : "v.value"} FROM data_values v WHERE v.topic_id = t.id AND v.field_id = ${Number(f.id)})`;
  return `${v} IS NULL, ${v} COLLATE NOCASE ${sort.startsWith("-") ? "DESC" : "ASC"}, t.id DESC`;
}
/** Who writes in these blogs, those with the latest entry first. */
export const writers = (nodeId: number, limit = 12): Row[] => db.all(
  "SELECT u.id, u.username, u.avatar_at, COUNT(*) n, MAX(t.id) last FROM topics t JOIN users u ON u.id = t.user_id WHERE t.forum_id = ? AND t.deleted_at IS NULL GROUP BY u.id ORDER BY last DESC LIMIT ?", nodeId, limit);
