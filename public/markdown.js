/**
 * Markdown to a tree and back, for the editor that shows the finished text.
 * It understands the same as src/markdown.ts. tests/editor.test.ts compares the two.
 *
 * Blocks: {t:"p",l:[line…]} {t:"h",n,l:[line]} {t:"hr"} {t:"code",lang,s} {t:"quote",b} {t:"spoiler",title,b}
 *         {t:"list",o,from,i:[blocks…]} {t:"table",a:[side…],r:[[line…]…]}
 * A line is a list of parts: {s,b?,i?,d?,code?,a?} (bold, italic, deleted, link) or {img,alt,b?,i?,d?}
 */
const URL_PART = String.raw`(?:https?:\/\/|\/(?![\/\\]))[^\s()<>"]{0,1000}`;
const INLINE = new RegExp([
  "\\\\([\\\\`*_~\\[\\]()#>@!\\-]|(?<=^\\\\)[+:|]|(?<=^\\d{1,9}\\\\)[.)])",
  "`([^`\\n]{1,2000})`",
  String.raw`(!?)\[([^\[\]\n]{0,300})\]\((${URL_PART})\)`,
  String.raw`\*\*(?=\S)([^\n]{1,1000}?)(?<=\S)\*\*(?!\*)`,
  String.raw`~~(?=\S)([^\n~]{1,1000})~~`,
  String.raw`\*(?=[^\s*])([^*\n]{1,1000})(?<=\S)\*`,
  String.raw`(?<![\p{L}\p{N}_])_(?=[^\s_])([^_\n]{1,1000})(?<=\S)_(?![\p{L}\p{N}_])`,
  String.raw`(https?:\/\/[^\s<>"]{1,1000})`,
  String.raw`(?<![\p{L}\p{N}_\/@.])@([\p{L}\p{N}_\-]{3,24})`,
].join("|"), "gu");
const HREF = new RegExp(`^${URL_PART}$`);
export const isHref = (x) => HREF.test(x);

const LIST = /^ {0,3}([-*+]|\d{1,9}[.)])\s+(.*)$/, HR = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const SPOILER = /^ {0,3}:{3,}\s*spoiler\b\s*(.{0,150})$/i, SPOILER_END = /^ {0,3}:{3,}\s*$/;
const TABLE = /^ {0,3}\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$/, FENCE = /^ {0,3}```\s*([\w+#.-]{0,20})\s*$/;
const cells = (l) => l.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).slice(0, 20).map((x) => x.replaceAll("\\|", "|").trim());

/* ---------- Lines ---------- */

const MARKS = ["b", "d", "i"];
const same = (x, y) => !x.img && !y.img && !!x.code === !!y.code && x.a === y.a && MARKS.every((k) => !!x[k] === !!y[k]);
const join = (parts) => {
  const out = [];
  for (const p of parts) { const last = out.at(-1); if (last && same(last, p)) last.s += p.s; else if (p.img || p.s) out.push({ ...p }); }
  return out;
};

function read(src, marks = {}, depth = 0) {
  if (depth > 5) return [{ s: src, ...marks }];
  const out = [], text = (s) => { if (s) out.push({ s, ...marks }); }, inner = (s, k) => out.push(...read(s, { ...marks, [k]: true }, depth + 1));
  let last = 0;
  for (const m of src.matchAll(INLINE)) {
    text(src.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1] !== undefined) text(m[1]);
    else if (m[2] !== undefined) out.push({ s: m[2], code: true, ...marks });
    else if (m[5] !== undefined) {
      if (m[3] && /^(https:\/\/|\/file\/)/.test(m[5])) out.push({ img: m[5], alt: m[4], ...marks });
      else out.push({ s: m[4].replace(/[*`~]/g, "") || m[5], a: m[5], ...marks });
    } else if (m[6] !== undefined) inner(m[6], "b");
    else if (m[7] !== undefined) inner(m[7], "d");
    else if (m[8] !== undefined) inner(m[8], "i");
    else if (m[9] !== undefined) inner(m[9], "i");
    else text(m[0]);
  }
  text(src.slice(last));
  return out;
}

/** Spaces at the edges are never bold, italic or deleted: Markdown can't say that, and nobody can see it. */
function bare(parts, depth = 0) {
  if (depth === MARKS.length) return parts;
  const k = MARKS[depth], out = [];
  for (let i = 0; i < parts.length;) {
    const group = [], on = !!parts[i][k];
    for (; i < parts.length && !!parts[i][k] === on; i++) group.push(parts[i]);
    if (!on) { out.push(...bare(group, depth + 1)); continue; }
    const before = [], after = [], plain = (p, s) => { const q = { s }; for (const o of MARKS.slice(0, depth)) if (p[o]) q[o] = true; return q; };
    const free = (p) => !p.img && !p.code && !p.a;
    while (group.length && free(group[0]) && /^\s/.test(group[0].s)) {
      const p = group[0], s = /^\s+/.exec(p.s)[0];
      before.push(plain(p, s));
      if (s === p.s) group.shift(); else { group[0] = { ...p, s: p.s.slice(s.length) }; break; }
    }
    while (group.length && free(group.at(-1)) && /\s$/.test(group.at(-1).s)) {
      const p = group.at(-1), s = /\s+$/.exec(p.s)[0];
      after.unshift(plain(p, s));
      if (s === p.s) group.pop(); else { group[group.length - 1] = { ...p, s: p.s.slice(0, -s.length) }; break; }
    }
    out.push(...before, ...bare(group, depth + 1), ...after);
  }
  return out;
}
/** One way to write every line, so that two lines can be compared. */
export function clean(parts) {
  let x = parts.map((p) => {
    const q = p.img ? { img: p.img, alt: (p.alt ?? "").replace(/[[\]\n]/g, " ").trim().slice(0, 300) } : { s: p.s.replace(/[\n\r\t\u00a0]/g, " ") };
    if (!p.img && p.code) { q.s = q.s.replaceAll("`", "'"); q.code = true; }
    else if (!p.img && p.a) { q.s = q.s.replace(/[*`~]/g, "").replaceAll("[", "(").replaceAll("]", ")").slice(0, 300); q.a = p.a; }
    for (const k of MARKS) if (p[k]) q[k] = true;
    return q;
  });
  x = join(bare(join(x)));
  const edge = (p) => p && !p.img && !p.code && !p.a;
  if (edge(x[0])) x[0].s = x[0].s.trimStart();
  if (edge(x.at(-1))) x.at(-1).s = x.at(-1).s.trimEnd();
  return join(x);
}

const escaped = (s) => s.replace(/https?:\/\/[^\s<>"]+|(?<![\p{L}\p{N}_/@.])@[\p{L}\p{N}_-]{3,24}|[\\`*_~[\]]/gu, (x) => x.length > 1 ? x : "\\" + x);
function put(parts, em, safe, depth = 0) {
  if (depth === MARKS.length) return parts.map((p) => p.img ? `![${p.alt}](${p.img})` : p.code ? `\`${p.s}\`` : p.a ? `[${p.s}](${p.a})` : safe ? escaped(p.s) : p.s).join("");
  const k = MARKS[depth], sign = { b: "**", d: "~~", i: em }[k];
  let out = "";
  for (let i = 0; i < parts.length;) {
    const group = [], on = !!parts[i][k];
    for (; i < parts.length && !!parts[i][k] === on; i++) group.push(parts[i]);
    const s = put(group, em, safe, depth + 1);
    out += on ? sign + s + sign : s;
  }
  return out;
}
/** A line as Markdown. It is read again to be sure, and what can't be said loses its looks, never its words. */
function line(parts) {
  const x = clean(parts), simple = x.map(({ b: _b, i: _i, d: _d, ...p }) => p);
  if (!x.length) return "";
  for (const want of [x, join(x.map(({ i: _, ...p }) => p)), join(simple)]) {
    const goal = JSON.stringify(clean(want));
    for (const safe of [false, true]) for (const em of ["*", "_"]) {
      const s = put(want, em, safe);
      if (JSON.stringify(clean(read(s))) === goal) return s;
    }
  }
  return put(simple, "*", true);
}
/** Text that only looks like a heading, a list and so on. */
function guard(s) {
  const n = /^(\d{1,9})([.)]\s)/.exec(s);
  if (n) return n[1] + "\\" + s.slice(n[1].length);
  return /^(#{1,4}\s|>|[-*+]\s|```|:{3,})/.test(s) || HR.test(s) || TABLE.test(s) ? "\\" + s : s;
}

/* ---------- Blocks ---------- */

export const parse = (src) => blocks(src.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n"), 0);

function blocks(lines, depth) {
  if (depth > 6) return [{ t: "p", l: lines.filter((l) => l.trim()).map((s) => [{ s: s.trim() }]) }];
  const out = [];
  let para = [];
  const flush = () => { if (para.length) out.push({ t: "p", l: para.map((l) => clean(read(l.trim()))) }); para = []; };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim()) { flush(); continue; }
    const fence = FENCE.exec(l);
    if (fence) {
      flush();
      const code = [];
      for (i++; i < lines.length && !/^ {0,3}```\s*$/.test(lines[i]); i++) code.push(lines[i]);
      out.push({ t: "code", lang: fence[1], s: code.join("\n") });
      continue;
    }
    const head = /^ {0,3}(#{1,4})\s+(.+)$/.exec(l);
    if (head) { flush(); out.push({ t: "h", n: head[1].length, l: [clean(read(head[2].trim()))] }); continue; }
    if (HR.test(l)) { flush(); out.push({ t: "hr" }); continue; }
    if (/^ {0,3}>/.test(l)) {
      flush();
      const quote = [];
      for (; i < lines.length && /^ {0,3}>/.test(lines[i]); i++) quote.push(lines[i].replace(/^ {0,3}> ?/, ""));
      i--;
      out.push({ t: "quote", b: blocks(quote, depth + 1) });
      continue;
    }
    const spoiler = SPOILER.exec(l);
    if (spoiler) {
      flush();
      const inside = [];
      for (let open = 1, _ = ++i; i < lines.length; i++) {
        if (SPOILER.test(lines[i])) open++;
        else if (SPOILER_END.test(lines[i]) && !--open) break;
        inside.push(lines[i]);
      }
      out.push({ t: "spoiler", title: spoiler[1].trim(), b: blocks(inside, depth + 1) });
      continue;
    }
    if (l.includes("|") && TABLE.test(lines[i + 1] ?? "") && lines[i + 1].includes("-")) {
      const top = cells(l), a = cells(lines[i + 1]).map((x) => x.endsWith(":") ? x.startsWith(":") ? "mid" : "end" : "");
      if (top.length === a.length && top.length > 1) {
        flush();
        const row = (x) => a.map((_, n) => clean(read(x[n] ?? "")));
        const r = [row(top)];
        for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes("|"); i++) r.push(row(cells(lines[i])));
        i--;
        out.push({ t: "table", a, r });
        continue;
      }
    }
    const first = LIST.exec(l);
    if (first) {
      flush();
      const o = /\d/.test(first[1]), items = [];
      for (; i < lines.length; i++) {
        const m = LIST.exec(lines[i]);
        if (m && /\d/.test(m[1]) === o && !/^ {2,}/.test(lines[i])) items.push([m[2]]);
        else if (/^ {2,}\S/.test(lines[i]) && items.length) items.at(-1).push(lines[i].replace(/^ {2,4}/, ""));
        else break;
      }
      if (!items.length) { para.push(l); continue; }
      i--;
      out.push({ t: "list", o, from: o ? parseInt(first[1]) : 1, i: items.map((x) => blocks(x, depth + 1)) });
      continue;
    }
    para.push(l);
  }
  flush();
  return out;
}

const pad = (ls, x) => ls.map((l) => l ? x + l : l);
function write(b, inList) {
  switch (b.t) {
    case "p": return b.l.map((l) => {
      const s = line(l), g = guard(s);
      if (g === s || JSON.stringify(clean(read(g))) === JSON.stringify(clean(read(s)))) return g;
      return guard(put(join(clean(l).map(({ b: _b, i: _i, d: _d, ...p }) => p)), "*", true)); // a bold * alone would be a dividing line
    }).filter(Boolean);
    case "h": { const s = line(b.l[0] ?? []); return s ? ["#".repeat(b.n) + " " + s] : []; }
    case "hr": return ["---"];
    case "code": return ["```" + (b.lang ?? ""), ...b.s.replace(/\t/g, "    ").split("\n").map((l) => /^ {0,3}```\s*$/.test(l) ? "    ```" : l).filter((l) => !inList || l.trim()), "```"];
    case "quote": return writeAll(b.b).map((l) => l ? "> " + l : ">");
    case "spoiler": return [("::: spoiler " + b.title.replace(/\s+/g, " ").trim().slice(0, 150)).trim(), ...writeAll(b.b, inList), ":::"];
    case "list": return b.i.flatMap((x, n) => {
      const sign = b.o ? `${b.from + n}. ` : "- ", ls = writeAll(x, true).filter((l) => l.trim());
      return [sign + (ls[0] ?? ""), ...pad(ls.slice(1), "    ")];
    });
    case "table": {
      const row = (r) => "| " + b.a.map((_, n) => line(r[n] ?? []).replaceAll("|", "\\|")).join(" | ") + " |";
      return [row(b.r[0]), "| " + b.a.map((s) => s === "mid" ? ":---:" : s === "end" ? "---:" : "---").join(" | ") + " |", ...b.r.slice(1).map(row)];
    }
  }
}
function writeAll(list, inList = false) {
  const out = [];
  for (const b of list) {
    const ls = write(b, inList);
    if (!ls.length) continue;
    if (out.length && !inList) out.push("");
    out.push(...ls);
  }
  return out;
}
export const serialize = (tree) => writeAll(tree).join("\n");

/** Whether the editor can show this text without changing what it says. */
export function lossless(src) {
  const tree = parse(src);
  return JSON.stringify(parse(serialize(tree))) === JSON.stringify(tree);
}
