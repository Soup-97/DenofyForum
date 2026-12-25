/**
 * Files members upload. The content lies in a folder, the rest in the database.
 * Whoever may read a post or message containing a file may open the file, nobody else.
 */
import { tr } from "./i18n.ts";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Access } from "./access.ts";
import { config } from "./config.ts";
import { db, type Row } from "./db.ts";
import { readImage, type Image } from "./images.ts";
import { settings } from "./settings.ts";
import { DAY } from "./util.ts";

export const MB = 1024 * 1024;
/** Unused files disappear after this time, deleted ones stay in the trash as long as there are backups that need them. */
const UNUSED = 7 * DAY, TRASH = 35 * DAY;
const MAX_PIXELS = 60_000_000;
/** Longest side of the small copies that browsers make for lists of pictures. */
export const SMALL = 640;

export const IMAGE_TYPES = ["jpg", "jpeg", "png", "webp", "gif"];
/** Never allowed: browsers or systems could run them. */
const NEVER = new Set(["html", "htm", "xhtml", "svg", "xml", "js", "mjs", "exe", "msi", "bat", "cmd", "com", "scr", "ps1", "vbs", "jar", "app", "dmg", "pkg", "apk", "lnk", "hta", "swf"]);
export const cleanTypes = (s: string) => [...new Set(s.toLowerCase().split(/[\s,;.]+/).filter((e) => /^[a-z0-9]{1,8}$/.test(e) && !NEVER.has(e) && !IMAGE_TYPES.includes(e)))];
export const fileTypes = () => cleanTypes(settings().fileTypes);

const path = (f: Row) => join(config.filesDir, f.key.slice(0, 2).toLowerCase(), `${f.key}.${f.ext}`);
const trash = (f: Row) => join(config.filesDir, "trash", `${f.key}.${f.ext}`);
export const href = (f: Row) => `/file/${f.key}.${f.ext}`;
export const isImage = (f: Row) => f.mime.startsWith("image/");
/** What to put into a text to show or link the file. */
export const markdown = (f: Row) => `${isImage(f) ? "!" : ""}[${f.name.replace(/[\[\]\n]/g, "")}](${href(f)})`;
export const size = (n: number) => n < MB / 10 ? `${Math.max(1, Math.round(n / 1024))} kB` : `${(n / MB).toFixed(1)} MB`;

export const byKey = (key: string) => db.get("SELECT * FROM files WHERE key = ?", key);
export const usedBy = (userId: number): number => db.value("SELECT COALESCE(SUM(size), 0) FROM files WHERE user_id = ?", userId);

/** Stores a file. Returns an error message or the new file. `unlimited` ignores the size limits, for imports. */
export function store(a: Access, rawName: string, data: Buffer, unlimited = false, big?: Row): string | Row {
  if (!unlimited && !(a.fileMb && a.fineSomewhere("attach"))) return "Your group can't upload files.";
  if (!data.length) return "The file is empty.";
  const name = basename(rawName.normalize("NFC").replaceAll("\\", "/")).replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, "").trim().slice(-120) || "file";
  let ext = /\.([a-z0-9]{1,8})$/i.exec(name)?.[1].toLowerCase() ?? "";
  let image: Image | null;
  try { image = readImage(data); } catch (e) { return (e as Error).message; }
  if (image) {
    if (image.width * image.height > MAX_PIXELS) return "This image has too many pixels.";
    ext = image.ext; data = image.data;
    if (big && !(image.width <= SMALL && image.height <= SMALL && data.length <= 300_000 && Math.abs(image.width / image.height - big.width / big.height) * big.height / big.width < 0.05)) return "This is not a small copy of the picture.";
  } else if (IMAGE_TYPES.includes(ext)) return "This is not a valid image.";
  else if (["heic", "heif", "avif", "tif", "tiff", "bmp"].includes(ext)) return "This image format isn't supported. Save it as JPEG or PNG first.";
  else if (!fileTypes().includes(ext)) return tr`Files of this type aren't allowed. Allowed are images${fileTypes().length ? `, ${fileTypes().join(", ")}` : ""}.`;
  if (!unlimited && data.length > a.fileMb * MB) return tr`The file is too large. The limit is ${a.fileMb} MB.`;
  if (!unlimited && usedBy(a.user!.id) + data.length > a.quotaMb * MB) return "Your storage is full. Delete files you no longer need under “My files”.";
  const f: Row = { key: randomBytes(16).toString("base64url"), ext };
  mkdirSync(dirname(path(f)), { recursive: true, mode: 0o700 });
  writeFileSync(path(f), data, { mode: 0o600 });
  try {
    const now = Date.now();
    const { id } = db.run("INSERT INTO files (key, ext, user_id, name, mime, size, width, height, created_at, used_at, big_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      f.key, ext, a.user!.id, name, image?.mime ?? "application/octet-stream", data.length, image?.width ?? null, image?.height ?? null, now, now, big?.id ?? null);
    return db.get("SELECT * FROM files WHERE id = ?", id)!;
  } catch (e) { rmSync(path(f), { force: true }); throw e; }
}

/** After a backup was restored, files deleted since then are still in the trash. */
export async function read(f: Row): Promise<Buffer | null> {
  for (const p of [path(f), trash(f)]) try { return await readFile(p); } catch { /* try the next place */ }
  return null;
}

/** Pages for certain groups, and those that aren't published, are only for administrators besides them. */
export const maySeePage = (a: Access, p?: Row) => !!p && (!!a.group.is_admin || a.areas.has("looks") || (!!p.live && (!p.groups || a.groups.some((g) => p.groups.split(",").includes(String(g.id))))));
/** `download` = false leaves out whether versions may be downloaded, to tell those who may not. */
export function mayOpen(a: Access, f: Row, download = true): boolean {
  if (f.big_id) return mayOpen(a, db.get("SELECT * FROM files WHERE id = ?", f.big_id)!, download);
  const mine = a.user?.id === f.user_id;
  const uses = db.all(
    `SELECT EXISTS (SELECT 1 FROM versions v JOIN attachments x ON x.post_id = v.post_id WHERE v.post_id = u.post_id AND x.file_id = u.file_id) version, u.message_id, u.page_id, p.deleted_at, p.pending, t.deleted_at topic_deleted, t.pending topic_pending, t.forum_id, t.user_id FROM file_uses u
     LEFT JOIN posts p ON p.id = u.post_id LEFT JOIN topics t ON t.id = p.topic_id WHERE u.file_id = ?`, f.id);
  if (!uses.length) return mine;
  return uses.some((u) => u.page_id ? maySeePage(a, db.get("SELECT * FROM own_pages WHERE id = ?", u.page_id)) : u.message_id
    ? !!a.user && !!db.get("SELECT 1 FROM messages m JOIN conversation_members c ON c.conversation_id = m.conversation_id WHERE m.id = ? AND c.user_id = ?", u.message_id, a.user.id)
    : a.sees(u) && (!u.version || mine || !download || a.user?.id === u.user_id || a.fine("download", u.forum_id)) && ((!u.deleted_at && !u.topic_deleted) || (mine && (u.pending || u.topic_pending)) || a.can("moderate", u.forum_id)));
}

/** Remembers which files a post or message contains. Only files the writer can open count, so guessing or passing on addresses opens nothing. */
export function bind(kind: "post_id" | "message_id" | "page_id", id: number, keys: string[], writerId: number) {
  if (kind === "post_id") keys = [...new Set([...db.all("SELECT f.key FROM attachments x JOIN files f ON f.id = x.file_id WHERE x.post_id = ?", id).map((f) => f.key as string), ...keys])];
  const before = new Set(db.all(`SELECT file_id FROM file_uses WHERE ${kind} = ?`, id).map((r) => r.file_id));
  if (!before.size && !keys.length) return;
  const a = new Access(db.get("SELECT * FROM users WHERE id = ?", writerId)!);
  const allowed = keys.slice(0, 200).map(byKey).filter((f): f is Row => !!f && (before.has(f.id) || mayOpen(a, f))).map((f) => f.id as number);
  db.run(`DELETE FROM file_uses WHERE ${kind} = ?`, id);
  for (const f of new Set(allowed)) db.run(`INSERT INTO file_uses (file_id, ${kind}) VALUES (?, ?)`, f, id);
  for (const f of new Set([...before, ...allowed])) db.run("UPDATE files SET used_at = ? WHERE id = ?", Date.now(), f);
}

/** `forGood` skips the trash, for illegal content. */
export function remove(f: Row, forGood = false) {
  for (const s of db.all("SELECT * FROM files WHERE big_id = ?", f.id)) remove(s, forGood);
  db.run("UPDATE versions SET clicks = clicks + (SELECT a.downloads FROM attachments a WHERE a.post_id = versions.post_id AND a.file_id = ?1) WHERE post_id IN (SELECT post_id FROM attachments WHERE file_id = ?1)", f.id);
  db.run("DELETE FROM files WHERE id = ?", f.id);
  if (forGood) { rmSync(path(f), { force: true }); rmSync(trash(f), { force: true }); return; }
  if (!existsSync(path(f))) return;
  mkdirSync(dirname(trash(f)), { recursive: true, mode: 0o700 });
  renameSync(path(f), trash(f));
  utimesSync(trash(f), new Date(), new Date());
}
export const ofPost = (postId: number) => db.all("SELECT f.* FROM files f JOIN file_uses u ON u.file_id = f.id WHERE u.post_id = ?", postId);

/**
 * Once at the start: puts folder and database in line again, for example after a backup was restored.
 * Files the database knows come back from the trash, files it doesn't know go there.
 */
export function reconcile() {
  if (!existsSync(config.filesDir)) return;
  const NAME = /^([\w-]{22})\.([a-z0-9]{1,8})$/;
  for (const folder of readdirSync(config.filesDir)) {
    if (!/^([a-z0-9_-]{2}|trash)$/.test(folder)) continue;
    for (const name of readdirSync(join(config.filesDir, folder))) {
      const m = NAME.exec(name);
      if (!m) continue;
      const f: Row = { key: m[1], ext: m[2] }, known = !!byKey(f.key);
      if (known !== (folder === "trash")) continue;
      const [from, to] = known ? [trash(f), path(f)] : [path(f), trash(f)];
      mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
      renameSync(from, to);
      utimesSync(to, new Date(), new Date());
    }
  }
}

const UNUSED_SQL = "SELECT f.* FROM files f WHERE f.big_id IS NULL AND NOT EXISTS (SELECT 1 FROM file_uses u WHERE u.file_id = f.id)";
export const removeUnusedOf = (userId: number) => { for (const f of db.all(`${UNUSED_SQL} AND f.user_id = ?`, userId)) remove(f); };
export function cleanUp(now = Date.now()) {
  const old = db.all(`${UNUSED_SQL} AND f.used_at < ? AND NOT EXISTS (SELECT 1 FROM drafts d WHERE instr(d.body, f.key)) AND NOT EXISTS (SELECT 1 FROM scheduled s WHERE instr(s.body, f.key) OR instr(s.extras, f.key)) LIMIT 500`, now - UNUSED);
  for (const f of old) remove(f);
  const dir = join(config.filesDir, "trash");
  if (existsSync(dir)) for (const n of readdirSync(dir)) if (statSync(join(dir, n)).mtimeMs < now - TRASH) rmSync(join(dir, n), { force: true });
}
