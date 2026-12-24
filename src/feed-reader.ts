/**
 * Reads RSS and Atom, also when it isn't quite correct, and turns the HTML in it into Markdown.
 * Entities that a document defines itself are ignored, so nothing can blow up. Every step goes over the text once.
 */
import { createHash } from "node:crypto";
import { entities, show, tidy, type Node as Bit } from "./import/text.ts";

/* ---------- Tags and text ---------- */

type Token = { kind: "text"; text: string; literal: boolean } | { kind: "open" | "close"; name: string; attrs: string; empty: boolean; from: number; to: number };
const NAME = /<(\/?)([A-Za-z_][\w.-]{0,60}(?::[\w.-]{1,60})?)/y;
function* scan(s: string): Generator<Token> {
  for (let i = 0, from = 0;;) {
    const at = s.indexOf("<", i);
    if (at < 0) { if (from < s.length) yield { kind: "text", text: s.slice(from), literal: false }; return; }
    NAME.lastIndex = at;
    const m = NAME.exec(s);
    if (!m && !/[!?]/.test(s[at + 1] ?? "")) { i = at + 1; continue; } // a stray <
    if (at > from) yield { kind: "text", text: s.slice(from, at), literal: false };
    let end: number;
    if (!m) {
      const mark = s.startsWith("<!--", at) ? "-->" : s.startsWith("<![CDATA[", at) ? "]]>" : ">";
      let start = at + 2;
      // The part in brackets of a DOCTYPE may contain further tags
      if (mark === ">" && /^<!doctype[^>[]{0,500}\[/i.test(s.slice(at, at + 520))) { start = s.indexOf("]", at); if (start < 0) return; }
      end = s.indexOf(mark, start);
      if (end < 0) return;
      if (mark === "]]>") yield { kind: "text", text: s.slice(at + 9, end), literal: true };
      end += mark.length;
    } else {
      for (end = NAME.lastIndex; end < s.length && s[end] !== ">"; end++) if (s[end] === '"' || s[end] === "'") { end = s.indexOf(s[end], end + 1); if (end < 0) return; }
      if (end >= s.length) return;
      yield { kind: m[1] ? "close" : "open", name: m[2].toLowerCase(), attrs: s.slice(NAME.lastIndex, end), empty: s[end - 1] === "/", from: at, to: ++end };
    }
    i = from = end;
  }
}
function attribute(attrs: string, name: string): string {
  for (const m of attrs.slice(0, 20_000).matchAll(/([\w:.-]{1,60})\s{0,20}=\s{0,20}(?:"([^"]*)"|'([^']*)'|([^\s"'>]{1,2000}))/g)) if (m[1].toLowerCase() === name) return entities(m[2] ?? m[3] ?? m[4]).trim();
  return "";
}

/* ---------- HTML to Markdown ---------- */

const TAGS: Record<string, string> = { b: "b", strong: "b", i: "i", em: "i", cite: "i", s: "s", strike: "s", del: "s", pre: "code", code: "icode", kbd: "icode", tt: "icode", blockquote: "quote", a: "url", ul: "ulist", ol: "olist", li: "li",
  table: "table", tr: "tr", td: "td", th: "th", h1: "heading", h2: "heading", h3: "heading", h4: "heading", h5: "heading", h6: "heading" };
const BLOCKS = new Set("p div section article header footer main aside figure figcaption address dl dt dd".split(" ")), SKIP = new Set("script style noscript svg math form button select textarea template head title object nav".split(" ")), EMPTY = new Set("br hr img source input meta link wbr embed track col area base".split(" "));
const absolute = (to: string, base: string) => { try { const u = new URL(to, base || undefined); return /^https?:$/.test(u.protocol) && !u.username ? u.href : ""; } catch { return ""; } };
export function toMarkdown(html: string, base = ""): string {
  const root: Bit = { tag: "", value: "", attrs: "", raw: "", children: [] }, stack: { name: string; bit: Bit }[] = [{ name: "", bit: root }];
  const add = (x: Bit | string) => { stack[stack.length - 1].bit.children.push(x); };
  let skip = "", pre = 0, breaks = 0;
  for (const t of scan(html.slice(0, 100_000).replace(/\r\n?/g, "\n").replace(/[ \t\u00a0]{100,}/g, " ").replace(/\n{10,}/g, "\n\n"))) {
    if (skip) { if (t.kind === "close" && t.name === skip) skip = ""; continue; }
    if (t.kind === "text") {
      // “@name” must not call members of this forum, and ::: must not hide what follows
      const text = entities(t.text).replace(/[\u202A-\u202E\u2066-\u2069]|[^\P{Cc}\n\t]/gu, "").replace(/:{3,}/g, "::"), s = pre ? text : text.replace(/\s+/g, " ");
      const last = stack[stack.length - 1].bit.children.at(-1);
      if (s === " " && (last === undefined || (typeof last !== "string" && ["p", "code", "quote", "ulist", "olist", "li", "table", "tr", "td", "th", "heading", "hr"].includes(last.tag)))) continue;
      if (s.trim()) breaks = 0;
      add(s);
      continue;
    }
    if (t.kind === "close") {
      const i = stack.findLastIndex((x) => x.name === t.name);
      if (i > 0) { for (const x of stack.splice(i)) if (x.name === "pre") pre--; }
      continue;
    }
    if (SKIP.has(t.name)) { if (!t.empty) skip = t.name; continue; }
    const bit = (tag: string, value = "", children: (Bit | string)[] = []): Bit => ({ tag, value, attrs: "", raw: "", children });
    if (t.name === "br") { if (++breaks < 3) add("\n"); continue; }
    if (t.name === "hr") { add(bit("hr")); continue; }
    if (t.name === "img") {
      const to = absolute(attribute(t.attrs, "src"), base), tiny = [attribute(t.attrs, "width"), attribute(t.attrs, "height")].some((x) => x === "0" || x === "1");
      if (to && !tiny) { add({ ...bit("img", "", [to]), alt: attribute(t.attrs, "alt") }); breaks = 0; }
      continue;
    }
    if (["iframe", "video", "audio", "source"].includes(t.name)) {
      const from = absolute(attribute(t.attrs, "src"), base), video = /^https:\/\/(?:www\.)?youtube(?:-nocookie)?\.com\/embed\/([\w-]{11})/.exec(from)?.[1], to = video ? `https://www.youtube.com/watch?v=${video}` : from;
      if (to) add(bit("p", "", [bit("url", to, [to])]));
      if (t.name === "iframe" && !t.empty) skip = "iframe";
      continue;
    }
    if (EMPTY.has(t.name) || t.empty) continue;
    // A new paragraph, list entry or cell ends the one before it
    const ends = t.name === "p" || t.name === "li" ? [t.name] : t.name === "td" || t.name === "th" ? ["td", "th"] : [];
    const open = stack.findLastIndex((x) => ends.includes(x.name)), border = stack.findLastIndex((x) => ["ul", "ol", "table", "blockquote"].includes(x.name));
    if (open > border && open > 0) for (const x of stack.splice(open)) if (x.name === "pre") pre--;
    const tag = t.name === "a" ? "url" : pre && t.name === "code" ? "" : TAGS[t.name] ?? (BLOCKS.has(t.name) ? "p" : "");
    const to = t.name === "a" ? absolute(attribute(t.attrs, "href"), base) : "", x = bit(t.name === "a" && !to ? "" : tag, to);
    if (stack.length > 30) continue;
    add(x);
    stack.push({ name: t.name, bit: x });
    if (t.name === "pre") pre++;
  }
  return tidy(show(root, { file: () => "", post: () => undefined })).replace(/\\[^]|```[^]*?(?:```|$)|`[^`\n]{1,2000}`|https?:\/\/[^\s<>"]{0,1000}|(?<![\p{L}\p{N}_/@.])@/gu, (x) => x === "@" ? "\\@" : x);
}
export const plainText = (html: string): string => {
  let out = "", skip = "";
  for (const t of scan(html.slice(0, 100_000))) {
    if (t.kind === "text") { if (!skip) out += entities(t.text); } else if (t.kind === "open" && SKIP.has(t.name) && t.name !== "title" && !t.empty) skip ||= t.name; else if (t.name === skip) skip = ""; else out += " ";
  }
  return out.replace(/[\p{Cc}\s\u202A-\u202E\u2066-\u2069]+/gu, " ").trim().toWellFormed();
};

/* ---------- Feeds ---------- */

export interface Entry { keys: string[]; title: string; link: string; html: string; at: number }
export interface Feed { title: string; link: string; entries: Entry[] }
interface Part { name: string; attrs: string; text: string; parts: Part[]; from: number; to: number }

export function decodeBytes(b: Buffer, type: string): string {
  const head = b.toString("latin1", 0, 300), charset = b[0] === 0xff && b[1] === 0xfe ? "utf-16le" : b[0] === 0xfe && b[1] === 0xff ? "utf-16be" : /charset=["']?([\w-]+)/i.exec(type)?.[1] ?? /^[^<]{0,5}<\?xml[^>]{0,200}encoding=["']([\w-]+)/i.exec(head)?.[1] ?? "utf-8";
  try { return new TextDecoder(charset).decode(b); } catch { return b.toString("utf8"); }
}
/** Address of a feed that a web page points to. */
export function feedOfPage(page: string, base: string): string {
  let n = 0;
  for (const t of scan(page.slice(0, 500_000))) {
    if (t.kind !== "open" || t.name !== "link") { if (++n > 5000) break; continue; }
    if (/^application\/(rss|atom)\+xml/i.test(attribute(t.attrs, "type")) && /\balternate\b/i.test(attribute(t.attrs, "rel"))) return absolute(attribute(t.attrs, "href"), base);
  }
  return "";
}

const MAX_ENTRIES = 200, MAX_PARTS = 50_000;
export function readFeed(source: string, address: string): Feed {
  const part = (name: string, attrs: string, from: number): Part => ({ name, attrs, text: "", parts: [], from, to: from });
  const root = part("", "", 0), stack = [root];
  let n = 0;
  for (const t of scan(source)) {
    const top = stack[stack.length - 1];
    if (t.kind === "text") top.text += t.literal ? t.text : entities(t.text);
    else if (t.kind === "open") {
      if (++n > MAX_PARTS) break;
      const p = part(t.name.replace(/^(?:atom|rss|rdf):/, ""), t.attrs, t.to);
      top.parts.push(p);
      if (!t.empty && stack.length < 50) stack.push(p);
    } else {
      const name = t.name.replace(/^(?:atom|rss|rdf):/, ""), i = stack.findLastIndex((x) => x.name === name);
      if (i > 0) for (const p of stack.splice(i)) p.to = t.from;
    }
  }
  const main = root.parts.find((p) => ["rss", "rdf", "feed", "channel"].includes(p.name));
  if (!main) throw new Error("This is not an RSS or Atom feed.");
  const channel = main.name === "rss" || main.name === "rdf" ? main.parts.find((p) => p.name === "channel") ?? main : main;
  const get = (p: Part, ...names: string[]) => { for (const x of names) { const f = p.parts.find((y) => y.name === x && (y.text.trim() || y.parts.length)); if (f) return f; } };
  const simple = (p: Part, ...names: string[]) => get(p, ...names)?.text.trim() ?? "";
  /** HTML of a part, however it is wrapped. */
  const inside = (p?: Part) => !p ? "" : attribute(p.attrs, "type") === "text" ? p.text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>") : p.parts.length && p.to > p.from ? source.slice(p.from, p.to) : p.text;
  const linkOf = (p: Part, base: string) => {
    const links = p.parts.filter((x) => x.name === "link"), atom = links.find((x) => /^(alternate)?$/.test(attribute(x.attrs, "rel")) && attribute(x.attrs, "href")), id = get(p, "guid");
    return absolute(links.map((x) => x.text.trim()).find(Boolean) || (atom ? attribute(atom.attrs, "href") : "") || (id && attribute(id.attrs, "ispermalink") !== "false" && /^https?:/.test(id.text.trim()) ? id.text.trim() : ""), base);
  };
  const home = linkOf(channel, address) || address;
  const entries = [...channel.parts, ...(main === channel ? [] : main.parts)].filter((p) => p.name === "item" || p.name === "entry").slice(0, MAX_ENTRIES).map((p): Entry => {
    const link = linkOf(p, home), html = inside(get(p, "content:encoded", "content", "xhtml:body", "description", "summary")), title = plainText(plainText(inside(get(p, "title")))) || plainText(html).slice(0, 80), id = simple(p, "guid", "id") || attribute(p.attrs, "rdf:about");
    const hash = (...x: string[]) => createHash("sha256").update(x.join("\n")).digest("base64url").slice(0, 27);
    // Some feeds change their numbers now and then. Same address and same title is the same entry as well.
    return { keys: [...(id ? [hash("id", id)] : []), hash("entry", link, title)], title, link, html, at: Date.parse(simple(p, "pubdate", "published", "dc:date", "updated", "issued")) || 0 };
  }).filter((e) => e.title || e.html);
  // Newest first. Without dates, the order of the feed counts.
  if (entries.every((e) => e.at)) entries.sort((a, b) => b.at - a.at);
  return { title: plainText(inside(get(channel, "title"))).slice(0, 200), link: home, entries };
}
