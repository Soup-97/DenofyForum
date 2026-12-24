/** Turns the text of other forum software into Markdown. */

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", ndash: "–", mdash: "—", copy: "©", euro: "€", auml: "ä", ouml: "ö", uuml: "ü", Auml: "Ä", Ouml: "Ö", Uuml: "Ü", szlig: "ß" };
export const entities = (s: string) => s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(\w{2,8}));/gi, (all, dec, hex, name) => {
  if (name) return NAMED[name] ?? all;
  const n = dec ? Number(dec) : parseInt(hex, 16);
  return n > 8 && n < 0x110000 && !(n >= 0xd800 && n < 0xe000) ? String.fromCodePoint(n) : "";
});

/** phpBB since 3.2 and Flarum store XML around the original text. Without its tags, the original is left. */
export const unwrap = (s: string) => /^<[rt][ >]/.test(s) ? entities(s.replace(/<[^>]*>/g, "")) : s;

/** Links, mails and smilies that older versions of phpBB stored as HTML. */
export const oldPhpbb = (s: string, uid: string) => entities((uid ? s.replaceAll(`:${uid}`, "") : s)
  .replace(/\[\/\*:m\]/g, "").replace(/\[\/list:[ou]\]/g, "[/list]")
  .replace(/<!-- s(\S{1,50}) -->[\s\S]{0,500}?<!-- s\1 -->/g, "$1")
  .replace(/<!-- ([mwl]) --><a [^>]{0,1000}?href="([^"]{0,1000})"[^>]*>[\s\S]{0,1000}?<\/a><!-- \1 -->/g, "$2")
  .replace(/<!-- e --><a [^>]*>([\s\S]{0,300}?)<\/a><!-- e -->/g, "$1")
  .replace(/<!-- ia(\d+) -->[\s\S]{0,300}?<!-- ia\1 -->/g, "")
  .replace(/<br ?\/?>/g, "\n"));

export interface Context {
  /** Markdown for an attached file, by the number in the text. */
  file: (id: string, name?: string) => string;
  /** New number of a post. */
  post: (old: string) => number | undefined;
}

export interface Node { alt?: string; tag: string; value: string; attrs: string; raw: string; children: (Node | string)[] }
const KNOWN = new Set("b i u s strike del em strong quote code php html icode url link img email list ulist olist li * size color colour font left right center centre justify align indent spoiler ispoiler hide media video youtube attach attachment user table tr td th heading h1 h2 h3 h4 h5 h6 hr sub sup highlight background bgcolor plain noparse".split(" "));
const RAW = new Set(["code", "php", "html", "icode", "plain", "noparse"]);
const TAG = /\[(\/?)([a-z][a-z0-9]{0,11}|\*)(?:=("[^"\]]{0,300}"[^\]]{0,200}|'[^'\]]{0,300}'[^\]]{0,200}|[^\]]{0,1000})|(\s[^\]]{0,300}))?\]/gi;

function parse(src: string): Node {
  const root: Node = { tag: "", value: "", attrs: "", raw: "", children: [] }, stack = [root];
  const add = (x: Node | string) => { if (x) stack[stack.length - 1].children.push(x); };
  let last = 0;
  TAG.lastIndex = 0;
  for (let m; (m = TAG.exec(src));) {
    const tag = m[2].toLowerCase();
    if (!KNOWN.has(tag)) continue;
    add(src.slice(last, m.index));
    last = TAG.lastIndex;
    if (m[1]) {
      const i = stack.findLastIndex((n) => n.tag === tag);
      if (i > 0) stack.length = i; else add(m[0]);
      continue;
    }
    const quoted = /^(["'])(.*?)\1(.*)$/s.exec(m[3] ?? "");
    const n: Node = { tag, value: quoted ? quoted[2] : m[3] ?? "", attrs: (quoted?.[3] ?? "") + (m[4] ?? ""), raw: m[0], children: [] };
    if (tag === "*") while (stack.length > 1 && stack[stack.length - 1].tag !== "list" && stack.some((x) => x.tag === "list")) stack.pop();
    add(n);
    if (tag === "hr") continue;
    if (RAW.has(tag)) {
      const end = src.toLowerCase().indexOf(`[/${tag}]`, last);
      if (end >= 0) { n.children.push(src.slice(last, end)); last = TAG.lastIndex = end + tag.length + 3; }
      continue;
    }
    if (stack.length < 40) stack.push(n);
  }
  add(src.slice(last));
  return root;
}

/** Plain text must not become formatting by accident. Addresses stay as they are. */
const escape = (s: string) => s.split(/(https?:\/\/[^\s<>"\[\]]+)/).map((x, i) => i % 2 ? x : x
  .replace(/[\\`*~]/g, "\\$&").replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, "\\_").replace(/\](?=\()/g, "\\]").replace(/^( {0,3})(#{1,4}\s|>)/gm, "$1\\$2")).join("");
const plainText = (n: Node | string): string => typeof n === "string" ? n : n.children.map(plainText).join("");
/** Bold and the like can't go over line breaks in Markdown, so every line gets its own marks. */
const wrap = (s: string, mark: string) => s.split("\n").map((l) => l.replace(/^(\s*(?:(?:>|[-*]|\d+\.) )*\s*)(.*?)(\s*)$/s, (all, a, b, c) => b && !b.includes("\n") && !b.startsWith(mark) ? a + mark + b + mark + c : all)).join("\n");
const block = (s: string) => `\n\n${s.replace(/^\n+|\n+$/g, "")}\n\n`;
const address = (s: string) => { const t = s.trim().replace(/^["']|["']$/g, ""), u = /^(https?:\/\/|\/(?!\/))/i.test(t) ? t : /^www\./i.test(t) ? `http://${t}` : ""; return u.replace(/[()\s<>"]/g, (c) => encodeURIComponent(c).replace("(", "%28").replace(")", "%29")); };
const attr = (n: Node, name: string) => new RegExp(`(?:^|[\\s,])${name}\\s*[=:]\\s*["']?([^"',\\s\\]]+)`, "i").exec(`${n.value} ${n.attrs}`)?.[1] ?? "";
const VIDEO: Record<string, (id: string) => string> = { youtube: (id) => `https://www.youtube.com/watch?v=${id}`, vimeo: (id) => `https://vimeo.com/${id}` };

export function show(n: Node | string, x: Context): string {
  if (typeof n === "string") return escape(n);
  const inner = () => n.children.map((c) => show(c, x)).join("");
  switch (n.tag) {
    case "": return inner();
    case "p": return block(inner()); // only from HTML
    case "b": case "strong": return wrap(inner(), "**");
    case "i": case "em": return wrap(inner(), "*");
    case "s": case "strike": case "del": return wrap(inner(), "~~");
    case "code": case "php": case "html": {
      const code = plainText(n).replace(/^\n+|\s+$/g, "");
      return block(`\`\`\`${n.tag === "code" ? /^[\w+#.-]{1,20}$/.exec(n.value)?.[0] ?? "" : n.tag}\n${code.replace(/^( {0,3})```/gm, "$1 ```")}\n\`\`\``);
    }
    case "icode": { const t = plainText(n); return t.includes("`") || t.includes("\n") || !t ? escape(t) : `\`${t}\``; }
    case "plain": case "noparse": return escape(plainText(n));
    case "quote": {
      const text = inner().replace(/^\s+|\s+$/g, "");
      const name = n.value.split(/, ?(?:post|member): /)[0].trim(), id = attr(n, "post_id") || attr(n, "post") || attr(n, "pid"), to = id ? x.post(id) : undefined;
      const head = name ? `**${escape(name)}** ${to ? `[wrote](/post/${to})` : "wrote"}:\n\n` : "";
      return block((head + text).split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n"));
    }
    case "url": case "link": {
      const text = plainText(n).trim(), to = address(n.value || text);
      if (!to) return inner();
      return !n.value || text === n.value.trim() ? to : n.children.some((c) => typeof c !== "string" && ["img", "attach", "attachment"].includes(c.tag)) ? `${inner()} ${to}` : `[${text.replace(/[\[\]\n]+/g, " ").slice(0, 300) || to}](${to})`;
    }
    case "img": { const to = address(plainText(n)); return to ? (to.startsWith("https://") ? `![${(n.alt ?? "").replace(/[\[\]\s]+/g, " ").trim().slice(0, 300)}](${to})` : to) : ""; }
    case "email": return escape(plainText(n));
    case "list": case "ulist": case "olist": {
      const numbers = n.tag === "olist" || (!!n.value && !/^(disc|circle|square)$/i.test(n.value)), items = n.children.filter((c): c is Node => typeof c !== "string" && (c.tag === "*" || c.tag === "li"));
      if (!items.length) return inner();
      return block(items.map((it, i) => (numbers ? `${i + 1}. ` : "- ") + it.children.map((c) => show(c, x)).join("").trim().replace(/\n{2,}/g, "\n").replace(/\n/g, "\n  ")).join("\n"));
    }
    case "*": case "li": return `\n- ${inner().trim()}`;
    case "spoiler": case "ispoiler": case "hide": return block(`::: spoiler ${n.value.replace(/[\n:]/g, " ").trim().slice(0, 100)}\n${inner().trim()}\n:::`);
    case "media": case "video": case "youtube": {
      const text = plainText(n).trim(), to = address(text) || (/^[\w-]{5,20}$/.test(text) ? VIDEO[n.tag === "youtube" ? "youtube" : n.value.toLowerCase()]?.(text) ?? "" : "");
      return to ? block(to) : escape(text);
    }
    case "attach": return x.file(plainText(n).trim());
    case "attachment": return x.file(n.value.trim() || plainText(n).trim(), plainText(n).trim());
    case "table": {
      const rows = n.children.filter((c): c is Node => typeof c !== "string" && c.tag === "tr").map((r) => r.children.filter((c): c is Node => typeof c !== "string" && (c.tag === "td" || c.tag === "th")).map((c) => c.children.map((y) => show(y, x)).join("").trim().replace(/\s*\n\s*/g, " ").replaceAll("|", "\\|")));
      const width = Math.max(0, ...rows.map((r) => r.length));
      if (width < 2) return block(rows.map((r) => r.join("")).join("\n"));
      const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? "").join(" | ")} |`;
      return block([line(rows[0]), `|${" --- |".repeat(width)}`, ...rows.slice(1).map(line)].join("\n"));
    }
    case "heading": case "h1": case "h2": case "h3": case "h4": case "h5": case "h6": return block(`${n.tag === "heading" ? "###" : "##"} ${inner().trim().replace(/\n+/g, " ")}`);
    case "hr": return block("---");
    default: return inner(); // underlined, colours, sizes and alignment have no counterpart
  }
}
export const tidy = (s: string) => s.replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
export const fromBBCode = (src: string, x: Context) => tidy(show(parse(src.replace(/\r\n?/g, "\n")), x));
export const plainOf = (src: string) => plainText(parse(src)).replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();

/** Flarum writes mentions with the number of the post or member. */
export const fromFlarum = (src: string, x: Context) => tidy(unwrap(src).replace(/@"([^"\n]{1,50})"#(p?)(\d+)/g, (_, name, p, id) => { const to = p && x.post(id); return to ? `[${name}](/post/${to})` : `@${name.replaceAll(" ", "_")}`; }));

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
/** Discourse names uploads by their SHA-1 in base 62. */
export function sha1Of(short: string): string { let n = 0n; for (const c of short) n = n * 62n + BigInt(Math.max(0, ALPHABET.indexOf(c))); return n.toString(16).padStart(40, "0"); }
export const fromDiscourse = (src: string, x: Context & { topicPost: (topic: string, number: string) => number | undefined }) => {
  let s = src.replace(/\r\n?/g, "\n")
    .replace(/!?\[([^\]\n]{0,300})\]\(upload:\/\/([0-9a-zA-Z]{20,32})(?:\.\w{1,8})?\)/g, (_, name, id) => x.file(sha1Of(id)) || name.split("|")[0])
    .replace(/^\[details(?:="?([^"\]\n]{0,150})"?)?\][ \t]*$/gm, (_, t) => `::: spoiler ${t ?? ""}`).replace(/^\[\/details\][ \t]*$/gm, ":::")
    .replace(/\[spoiler\]([\s\S]{0,5000}?)\[\/spoiler\]/g, (_, t) => `\n::: spoiler\n${t.trim()}\n:::\n`);
  // From the inside out, because quotes can be nested
  for (let i = 0, before = ""; i < 6 && s !== before; i++) {
    before = s;
    s = s.replace(/\[quote(?:="?([^"\]\n]{0,300})"?)?\]((?:(?!\[quote)[\s\S])*?)\[\/quote\]/g, (_, head = "", text) => {
      const name = head.split(",")[0].trim(), post = /post: ?(\d+)/.exec(head)?.[1], topic = /topic: ?(\d+)/.exec(head)?.[1], to = post && topic ? x.topicPost(topic, post) : undefined;
      return block(((name ? `**${name}** ${to ? `[wrote](/post/${to})` : "wrote"}:\n\n` : "") + text.trim()).split("\n").map((l: string) => (l ? `> ${l}` : ">")).join("\n"));
    });
  }
  return tidy(s);
};
