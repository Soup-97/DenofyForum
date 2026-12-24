import { esc } from "./html.ts";
import { highlight } from "./highlight.ts";

/**
 * A small Markdown renderer. Input is never passed through as HTML:
 * every piece of text goes through esc(), and only this code creates tags.
 * All repetitions are bounded so long input can't slow things down.
 * public/markdown.js reads the same language in the browser. Change both together.
 */
export type MentionLookup = (name: string) => { id: number; username: string } | undefined;
export interface FileInfo { name: string; size: string; image: boolean; width: number | null; height: number | null }
/** What the renderer can ask about the world. Everything is optional. */
export interface Lookups {
  file?: (key: string) => FileInfo | undefined;
  /** Title and description of a page, if they are already known. */
  card?: (url: string) => { title: string; description: string; site: string } | undefined;
  /** Title of a topic in this forum. */
  own?: (url: string) => string;
}
export interface Rendered { html: string; mentions: number[]; files: string[]; links: string[] }

interface State { lookup: MentionLookup; mentions: Set<number>; x: Lookups; files: Set<string>; links: Set<string> }
const FILE = /^\/file\/([\w-]{22})\.[a-z0-9]{1,8}$/;

const URL_PART = String.raw`(?:https?:\/\/|\/(?![\/\\]))[^\s()<>"]{0,1000}`;
const INLINE = new RegExp(
  [
    "\\\\([\\\\`*_~\\[\\]()#>@!\\-]|(?<=^\\\\)[+:|]|(?<=^\\d{1,9}\\\\)[.)])", // 1 escaped character. Some only at the start, where they would begin a list or a table
    "`([^`\\n]{1,2000})`", // 2 Code
    String.raw`(!?)\[([^\[\]\n]{0,300})\]\((${URL_PART})\)`, // 3 image? 4 text 5 target
    String.raw`\*\*(?=\S)([^\n]{1,1000}?)(?<=\S)\*\*(?!\*)`, // 6 bold
    String.raw`~~(?=\S)([^\n~]{1,1000})~~`, // 7 strikethrough
    String.raw`\*(?=[^\s*])([^*\n]{1,1000})(?<=\S)\*`, // 8 italic
    String.raw`(?<![\p{L}\p{N}_])_(?=[^\s_])([^_\n]{1,1000})(?<=\S)_(?![\p{L}\p{N}_])`, // 9 italic
    String.raw`(https?:\/\/[^\s<>"]{1,1000})`, // 10 bare link
    String.raw`(?<![\p{L}\p{N}_\/@.])@([\p{L}\p{N}_\-]{3,24})`, // 11 mention
  ].join("|"),
  "gu",
);

function link(href: string, inner: string): string {
  const external = !href.startsWith("/");
  return `<a href="${esc(href)}"${external ? ' rel="nofollow ugc noopener" target="_blank"' : ""}>${inner}</a>`;
}

/** An uploaded file: images are shown, everything else becomes a link with name and size. */
function fileLink(href: string, label: string, st: State): string {
  const key = FILE.exec(href)?.[1];
  const f = key && st.x.file?.(key);
  if (!f) return "";
  st.files.add(key);
  if (!f.image) return `<a class="file" href="${esc(href)}">${esc(label || f.name)} <small>${esc(f.size)}</small></a>`;
  return `<a class="pic" href="${esc(href)}"><img src="${esc(href)}" alt="${esc(label)}"${f.width ? ` width="${f.width}" height="${f.height}"` : ""} loading="lazy"></a>`;
}

/** Videos are only linked. The script turns the link into a player after a click, so nobody is tracked before. */
function video(url: string): string {
  const y = /^https:\/\/(?:(?:www\.|m\.)?youtube\.com\/(?:watch\?(?:[^#\s]{0,200}&)?v=|shorts\/|live\/)|youtu\.be\/)([\w-]{11})(?![\w-])/.exec(url);
  const v = /^https:\/\/(?:www\.)?vimeo\.com\/(\d{5,12})(?:[?#]|$)/.exec(url);
  return y ? `youtube:${y[1]}` : v ? `vimeo:${v[1]}` : "";
}
/** A link alone on its line. */
function card(url: string, st: State): string {
  const own = st.x.own?.(url);
  if (own) return `<p>${link(url, esc(own))}</p>\n`;
  st.links.add(url);
  const c = st.x.card?.(url);
  const host = esc(new URL(url).hostname.replace(/^www\./, ""));
  const v = video(url);
  if (v) return `<div class="card video" data-video="${v}"><a href="${esc(url)}" rel="nofollow ugc noopener" target="_blank">${esc(c?.title || "Watch the video")}</a><small>Plays from ${host}, which then learns that you are watching.</small></div>\n`;
  if (!c) return "";
  return `<div class="card">${link(url, esc(c.title))}${c.description ? `<p>${esc(c.description)}</p>` : ""}<small>${esc(c.site || host)}</small></div>\n`;
}

function inline(src: string, st: State, depth = 0): string {
  if (depth > 5) return esc(src);
  let out = "";
  let last = 0;
  for (const m of src.matchAll(INLINE)) {
    out += esc(src.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1] !== undefined) out += esc(m[1]);
    else if (m[2] !== undefined) out += `<code>${esc(m[2])}</code>`;
    else if (m[5] !== undefined) {
      const file = m[5].startsWith("/file/") ? fileLink(m[5], m[4], st) : "";
      if (file) out += file;
      else if (m[3] && m[5].startsWith("https://")) {
        out += `<img src="${esc(m[5])}" alt="${esc(m[4])}" loading="lazy" referrerpolicy="no-referrer">`;
      } else out += link(m[5], m[4] ? inlineNoLinks(m[4]) : esc(m[5]));
    } else if (m[6] !== undefined) out += `<strong>${inline(m[6], st, depth + 1)}</strong>`;
    else if (m[7] !== undefined) out += `<del>${inline(m[7], st, depth + 1)}</del>`;
    else if (m[8] !== undefined) out += `<em>${inline(m[8], st, depth + 1)}</em>`;
    else if (m[9] !== undefined) out += `<em>${inline(m[9], st, depth + 1)}</em>`;
    else if (m[10] !== undefined) {
      let url = m[10];
      const tail = /[.,;:!?)\]*_~'"]{1,20}$/.exec(url)?.[0] ?? "";
      url = url.slice(0, url.length - tail.length);
      out += link(url, esc(url.length > 70 ? url.slice(0, 67) + "…" : url)) + esc(tail);
    } else if (m[11] !== undefined) {
      const user = st.lookup(m[11]);
      if (user) {
        st.mentions.add(user.id);
        out += `<a class="mention" href="/member/${user.id}">@${esc(user.username)}</a>`;
      } else out += esc(m[0]);
    }
  }
  return out + esc(src.slice(last));
}
const inlineNoLinks = (s: string) => esc(s.replace(/[*`~]/g, ""));

const LIST = /^ {0,3}([-*+]|\d{1,9}[.)])\s+(.*)$/;
const HR = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const SPOILER = /^ {0,3}:{3,}\s*spoiler\b\s*(.{0,150})$/i;
const SPOILER_END = /^ {0,3}:{3,}\s*$/;
const TABLE = /^ {0,3}\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$/;
const cells = (l: string) => l.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).slice(0, 20).map((x) => x.replaceAll("\\|", "|").trim());
const FENCE = /^ {0,3}```\s*([\w+#.-]{0,20})\s*$/;

function blocks(lines: string[], st: State, depth: number): string {
  if (depth > 6) return `<p>${esc(lines.join("\n"))}</p>`;
  let out = "";
  let para: string[] = [];
  const flush = () => {
    const alone = para.length === 1 && !depth && /^https?:\/\/[^\s<>"]{3,1000}$/.test(para[0].trim()) && URL.canParse(para[0].trim()) ? card(para[0].trim(), st) : "";
    if (alone) out += alone;
    else if (para.length) out += `<p>${para.map((l) => inline(l.trim(), st)).join("<br>\n")}</p>\n`;
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) { flush(); continue; }

    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !/^ {0,3}```\s*$/.test(lines[i]); i++) code.push(lines[i]);
      out += `<pre><code${fence[1] ? ` data-lang="${esc(fence[1])}"` : ""}>${highlight(code.join("\n"), fence[1])}</code></pre>\n`;
      continue;
    }
    const head = /^ {0,3}(#{1,4})\s+(.+)$/.exec(line);
    if (head) {
      flush();
      const level = Math.min(head[1].length + 2, 6);
      out += `<h${level}>${inline(head[2].trim(), st)}</h${level}>\n`;
      continue;
    }
    if (HR.test(line)) { flush(); out += "<hr>\n"; continue; }

    if (/^ {0,3}>/.test(line)) {
      flush();
      const quote: string[] = [];
      for (; i < lines.length && /^ {0,3}>/.test(lines[i]); i++) quote.push(lines[i].replace(/^ {0,3}> ?/, ""));
      i--;
      out += `<blockquote>${blocks(quote, st, depth + 1)}</blockquote>\n`;
      continue;
    }

    const spoiler = SPOILER.exec(line);
    if (spoiler) {
      flush();
      const inside: string[] = [];
      for (let open = 1, i0 = ++i; i < lines.length; i++) {
        if (SPOILER.test(lines[i])) open++;
        else if (SPOILER_END.test(lines[i]) && !--open) break;
        if (i >= i0) inside.push(lines[i]);
      }
      out += `<details class="spoiler"><summary>${esc(spoiler[1].trim() || "Spoiler")}</summary>${blocks(inside, st, depth + 1)}</details>\n`;
      continue;
    }
    if (line.includes("|") && TABLE.test(lines[i + 1] ?? "") && lines[i + 1].includes("-")) {
      const head = cells(line), side = cells(lines[i + 1]).map((x) => x.endsWith(":") ? x.startsWith(":") ? ' class="mid"' : ' class="end"' : "");
      if (head.length === side.length && head.length > 1) {
        flush();
        const row = (l: string, tag: string) => { const x = cells(l); return `<tr>${side.map((s, n) => `<${tag}${s}>${inline(x[n] ?? "", st)}</${tag}>`).join("")}</tr>`; };
        out += `<div class="scroll"><table><thead>${row(line, "th")}</thead><tbody>`;
        for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes("|"); i++) out += row(lines[i], "td");
        i--;
        out += "</tbody></table></div>\n";
        continue;
      }
    }

    const first = LIST.exec(line);
    if (first) {
      flush();
      const ordered = /\d/.test(first[1]);
      const items: string[][] = [];
      for (; i < lines.length; i++) {
        const m = LIST.exec(lines[i]);
        if (m && /\d/.test(m[1]) === ordered && !/^ {2,}/.test(lines[i])) items.push([m[2]]);
        else if (/^ {2,}\S/.test(lines[i]) && items.length) items[items.length - 1].push(lines[i].replace(/^ {2,4}/, ""));
        else break;
      }
      if (!items.length) { para.push(line); continue; } // single indented item
      i--;
      const tag = ordered ? "ol" : "ul";
      const start = ordered && parseInt(first[1]) !== 1 ? ` start="${parseInt(first[1])}"` : "";
      out += `<${tag}${start}>${items.map((it) => {
        const inner = blocks(it, st, depth + 1).trim();
        return `<li>${inner.replace(/^<p>([\s\S]*?)<\/p>/, "$1")}</li>`;
      }).join("")}</${tag}>\n`;
      continue;
    }
    para.push(line);
  }
  flush();
  return out;
}

/** The text without what is hidden in spoilers, for search results. */
export const withoutSpoilers = (src: string) => src.replace(/^ {0,3}(?:> ?){0,6}:{3,}[ \t]*spoiler\b[\s\S]*?(?:^ {0,3}(?:> ?){0,6}:{3,}[ \t]*$|(?![\s\S]))/gim, "");

export function renderMarkdown(src: string, lookup: MentionLookup, x: Lookups = {}): Rendered {
  const st: State = { lookup, mentions: new Set(), x, files: new Set(), links: new Set() };
  const out = blocks(src.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n"), st, 0);
  return { html: out, mentions: [...st.mentions], files: [...st.files], links: [...st.links] };
}
