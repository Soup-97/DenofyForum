/** Pages that administrators put together from blocks. */
import type { Access } from "./access.ts";
import { db, type Row } from "./db.ts";
import * as files from "./files.ts";
import { render } from "./forum.ts";
import { settings } from "./settings.ts";
import { slug } from "./util.ts";

export type BlockType = "text" | "banner" | "topics" | "links" | "forums" | "numbers" | "online";
export const BLOCKS: [BlockType, string][] = [["text", "Text with pictures"], ["banner", "Banner with heading and button"], ["topics", "Latest from a forum or area"], ["links", "Buttons with links"], ["forums", "All forums"], ["numbers", "Numbers about the forum"], ["online", "Who is online"]];
export const WIDTHS: [string, string][] = [["full", "Whole width"], ["two", "Two thirds"], ["half", "Half"], ["third", "One third"]];
export const LOOKS: [string, string][] = [["cards", "Cards with pictures"], ["tiles", "Tiles, the first one large"], ["list", "Short list"]];
export const ORDERS: [string, string][] = [["new", "Newest first"], ["active", "Latest activity first"], ["votes", "Most votes"]];
export const MAX_BLOCKS = 30;
/** Texts are Markdown. `lines` has one link per line: name | address | symbol. `forum` 0 means all. */
export interface PageBlock { type: BlockType; width: string; title: string; text: string; image: string; button: string; href: string; lines: string; forum: number; count: number; look: string; order: string }

const one = (all: [string, string][], v: unknown, other: string) => all.some(([k]) => k === v) ? String(v) : other;
const str = (v: unknown, max: number) => typeof v === "string" ? v.trim().slice(0, max) : "";
/** Makes a complete block out of anything. */
export const block = (x: Record<string, unknown>): PageBlock => ({
  type: one(BLOCKS, x.type, "text") as BlockType, width: one(WIDTHS, x.width, "full"), title: str(x.title, 120), text: str(x.text, 20_000), image: /^\/file\/[\w-]{22}\.[a-z0-9]{1,8}$/.test(String(x.image)) ? String(x.image) : "",
  button: str(x.button, 60), href: goodLink(str(x.href, 500)) ? str(x.href, 500) : "", lines: str(x.lines, 3000), forum: Math.max(0, Math.trunc(Number(x.forum)) || 0), count: Math.min(Math.max(1, Math.trunc(Number(x.count)) || 5), 20), look: one(LOOKS, x.look, "cards"), order: one(ORDERS, x.order, "new"),
});
export const goodLink = (s: string) => /^(https?:\/\/[^\s"<>]+|\/(?!\/)[^\s"<>\\]*)$/.test(s);
export const blocksOf = (p: Row): PageBlock[] => (JSON.parse(p.blocks) as Record<string, unknown>[]).map(block);

export const all = () => db.all("SELECT * FROM own_pages ORDER BY position, title");
export const bySlug = (s: string) => db.get("SELECT * FROM own_pages WHERE slug = ?", s);
export const byId = (id: number) => db.get("SELECT * FROM own_pages WHERE id = ?", id);
export const href = (p: Row) => `/page/${p.slug}`;
/** The page this visitor sees first, if there is one for them. */
export function front(a: Access): Row | undefined {
  const id = Number(settings().frontPage), p = id ? byId(id) : undefined;
  return p?.live && files.maySeePage(a, p) ? p : undefined;
}
export const inMenu = (a: Access) => db.all("SELECT * FROM own_pages WHERE menu = 1 AND live = 1 ORDER BY position, title").filter((p) => files.maySeePage(a, p));

export interface PageInput { id?: number; slug: string; title: string; description: string; blocks: PageBlock[]; groups: number[]; live: boolean; menu: boolean; icon: string; position: number }
export function pageProblem(p: PageInput): string {
  if (!p.title) return "Enter a title.";
  if (!p.slug) return "Enter an address with letters or numbers.";
  if (db.get("SELECT 1 FROM own_pages WHERE slug = ? AND id <> ?", p.slug, p.id ?? 0)) return "Another page already has this address.";
  if (p.blocks.length > MAX_BLOCKS) return "These are too many blocks for one page.";
  return "";
}
export const cleanSlug = (s: string, title: string) => slug(s || title);
export function save(p: PageInput, byUser: number): number {
  return db.tx(() => {
    const v = [p.slug, p.title, p.description, JSON.stringify(p.blocks), p.groups.join(","), p.live ? 1 : 0, p.menu ? 1 : 0, p.icon, p.position, Date.now()];
    if (p.id) db.run("UPDATE own_pages SET slug = ?, title = ?, description = ?, blocks = ?, groups = ?, live = ?, menu = ?, icon = ?, position = ?, updated_at = ? WHERE id = ?", ...v, p.id);
    const id = p.id ?? db.run("INSERT INTO own_pages (slug, title, description, blocks, groups, live, menu, icon, position, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", ...v).id;
    files.bind("page_id", id, [...p.blocks.flatMap((b) => b.text ? render(b.text).files : []), ...p.blocks.flatMap((b) => b.image ? [b.image.slice(6, 28)] : [])], byUser);
    return id;
  });
}
