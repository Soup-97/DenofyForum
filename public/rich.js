/**
 * The editor that shows the finished text. The text field below it stays the truth: it always holds the Markdown,
 * so sending, drafts and the server know nothing of this. Loaded when somebody opens a page with an editor.
 */
import { parse, serialize, lossless, isHref } from "./markdown.js";

const BLOCK = /^(P|DIV|H[1-6]|UL|OL|LI|BLOCKQUOTE|PRE|TABLE|HR|SECTION|ARTICLE|DL|DT|DD|FIGURE|FIGCAPTION|HEADER|FOOTER|MAIN|DETAILS|SUMMARY|CENTER)$/;
const NONE = "\u200b"; // lets the caret stand beside bold text, code and links. Never saved.
const el = (tag, props = {}, ...kids) => { const x = Object.assign(document.createElement(tag), props); x.append(...kids); return x; };
const empty = () => el("p", {}, el("br"));

/* ---------- Tree to page ---------- */

/** Pictures from other sites come the way the forum wants it: through this server, or directly. */
const shown = (src) => src.startsWith("https:") ? `/picture?url=${encodeURIComponent(src)}` : src;
/** And back to the address that belongs into the text, also for pictures copied from a post. */
function original(src) {
  const from = /^\/picture\?url=([^&]+)/.exec(src), signed = /^\/picture\/[\w-]+\/([\w-]+)$/.exec(src);
  try { return from ? decodeURIComponent(from[1]) : signed ? new TextDecoder().decode(Uint8Array.from(atob(signed[1].replaceAll("-", "+").replaceAll("_", "/")), (x) => x.charCodeAt(0))) : src; } catch { return ""; }
}

function showLine(parts) {
  return parts.map((p) => {
    let x = p.img ? el("img", { src: shown(p.img), alt: p.alt }) : p.code ? el("code", { textContent: p.s }) : p.s.replace(/ (?= )/g, "\u00a0");
    if (p.img) x.referrerPolicy = "no-referrer";
    if (p.a) { x = el("a", {}, x); x.setAttribute("href", p.a); }
    for (const [k, tag] of [["i", "em"], ["d", "del"], ["b", "strong"]]) if (p[k]) x = el(tag, {}, x);
    return x;
  });
}
const showLines = (ls) => ls.flatMap((l, n) => n ? [el("br"), ...showLine(l)] : showLine(l));
const orBreak = (x) => { if (!x.textContent && !x.querySelector("img")) x.replaceChildren(el("br")); return x; };
function show(b) {
  switch (b.t) {
    case "p": return orBreak(el("p", {}, ...showLines(b.l)));
    case "h": return orBreak(el(`h${b.n + 2}`, {}, ...showLines(b.l)));
    case "hr": return el("hr");
    case "code": { const x = el("pre", { textContent: b.s + "\n" }); x.dataset.lang = b.lang ?? ""; return x; }
    case "quote": return el("blockquote", {}, ...body(b.b));
    case "spoiler": return el("div", { className: "ed-spoiler" }, orBreak(el("div", { className: "ed-title" }, b.title)), ...body(b.b));
    case "list": {
      const x = el(b.o ? "ol" : "ul");
      if (b.o && b.from !== 1) x.start = b.from;
      x.append(...b.i.map((i) => { const li = el("li"); for (const y of i) y.t === "p" ? li.append(...showLines(y.l)) : li.append(show(y)); return li.childNodes.length ? li : orBreak(li); }));
      return x;
    }
    case "table": return el("div", { className: "scroll" }, el("table", {}, ...b.r.map((r, n) => el("tr", {}, ...r.map((c, i) => {
      const x = orBreak(el(n ? "td" : "th", {}, ...showLine(c)));
      if (b.a[i]) x.className = b.a[i];
      return x;
    })))));
  }
}
const body = (list) => list.length ? list.map(show) : [empty()];

/* ---------- Page to tree ---------- */

function address(a) {
  let h = (a.getAttribute("href") ?? "").trim();
  if (h.startsWith(location.origin + "/")) h = h.slice(location.origin.length);
  h = h.replace(/[()<>"\s]/g, (c) => "%" + c.charCodeAt(0).toString(16).padStart(2, "0"));
  return isHref(h) ? h : "";
}
/** `paste`: text from elsewhere, where looks can hide in styles and headings start at 1. */
function tree(root, paste = false) {
  const out = [];
  let lines = [[]];
  const flush = () => {
    let l = [];
    const done = () => { if (l.length) out.push({ t: "p", l }); l = []; };
    for (const x of lines) x.some((p) => p.img || p.s.trim()) ? l.push(x) : done();
    done();
    lines = [[]];
  };
  const walk = (n, m) => {
    if (n.nodeType === 3) {
      const s = n.data.replaceAll(NONE, "").replace(/[\n\t]/g, " ");
      if (s) lines.at(-1).push({ s: paste ? s.replace(/ +/g, " ") : s, ...m });
      return;
    }
    if (n.nodeType !== 1 || /^(STYLE|SCRIPT|TEMPLATE|HEAD|META|TITLE|NOSCRIPT|IFRAME|OBJECT|SVG|BUTTON|SELECT|TEXTAREA|INPUT)$/i.test(n.tagName)) return;
    const tag = n.tagName, x = { ...m };
    if (tag === "BR") { lines.push([]); return; }
    if (tag === "IMG") {
      const src = original(address({ getAttribute: () => n.getAttribute("src") }));
      if (/^(https:|\/file\/)/.test(src)) { const { a: _a, code: _c, ...looks } = m; lines.at(-1).push({ img: src, alt: n.alt, ...looks }); }
      return;
    }
    if (BLOCK.test(tag)) {
      flush();
      const b = block(n, tag);
      if (b) out.push(...b); else { for (const k of n.childNodes) walk(k, {}); flush(); }
      return;
    }
    if (/^(B|STRONG)$/.test(tag)) x.b = true;
    if (/^(I|EM|CITE)$/.test(tag)) x.i = true;
    if (/^(S|DEL|STRIKE)$/.test(tag)) x.d = true;
    if (/^(CODE|KBD|SAMP|TT)$/.test(tag)) x.code = true;
    if (paste && n.style) {
      const w = n.style.fontWeight;
      if (w) x.b = w === "bold" || w >= 600;
      if (n.style.fontStyle) x.i = n.style.fontStyle === "italic";
      if (/line-through/.test(n.style.textDecoration + n.style.textDecorationLine)) x.d = true;
    }
    if (tag === "A" && !n.classList.contains("mention")) { const h = address(n); if (h) x.a = h; }
    for (const k of n.childNodes) walk(k, x);
  };
  const oneLine = (n) => tree(n, paste).flatMap((b) => b.l ?? []).flatMap((l, i) => i ? [{ s: " " }, ...l] : l);
  const block = (n, tag) => {
    if (tag === "HR") return [{ t: "hr" }];
    if (tag === "PRE") {
      let s = "";
      const read = (k) => { if (k.nodeType === 3) s += k.data; else if (k.tagName === "BR") s += "\n"; else k.childNodes.forEach(read); };
      read(n);
      return [{ t: "code", lang: /^[\w+#.-]{0,20}$/.test(n.dataset.lang ?? "") ? n.dataset.lang : "", s: s.replaceAll(NONE, "").replaceAll("\u00a0", " ").replace(/\n$/, "") }];
    }
    if (/^H\d$/.test(tag)) {
      const level = Number(tag[1]), l = oneLine(n);
      return l.length ? [{ t: "h", n: Math.min(4, Math.max(1, paste ? level : level - 2)), l: [l] }] : [];
    }
    if (tag === "BLOCKQUOTE") { const b = tree(n, paste); return b.length ? [{ t: "quote", b }] : []; }
    if (n.classList.contains("ed-spoiler") || (tag === "DETAILS" && n.classList.contains("spoiler"))) {
      const title = n.querySelector(":scope > .ed-title, :scope > summary"), rest = n.cloneNode(true);
      rest.querySelector(":scope > .ed-title, :scope > summary")?.remove();
      return [{ t: "spoiler", title: (title?.textContent ?? "").replaceAll(NONE, "").trim(), b: tree(el("div", {}, ...rest.childNodes), paste) }];
    }
    if (tag === "UL" || tag === "OL") {
      const i = [];
      for (const k of n.children) {
        const inside = tree(k.tagName === "LI" ? k : el("li", {}, k.cloneNode(true)), paste);
        // Markdown knows no empty line in an entry, so paragraphs there become lines
        const b = [];
        for (const x of inside) x.t === "p" && b.at(-1)?.t === "p" ? b.at(-1).l.push(...x.l) : b.push(x);
        k.tagName === "LI" || !i.length ? i.push(b) : i.at(-1).push(...b);
      }
      return i.length ? [{ t: "list", o: tag === "OL", from: tag === "OL" ? Math.max(0, n.start || 1) : 1, i }] : [];
    }
    if (tag === "TABLE") {
      const r = [...n.rows].map((x) => [...x.cells].slice(0, 20).map(oneLine)).filter((x) => x.length), w = Math.max(0, ...r.map((x) => x.length));
      if (w < 2) return r.flatMap((x) => x.filter((c) => c.length).map((c) => ({ t: "p", l: [c] })));
      return [{ t: "table", a: Array.from({ length: w }, (_, i) => ["mid", "end"].find((c) => n.rows[0].cells[i]?.classList.contains(c)) ?? ""), r: r.map((x) => Array.from({ length: w }, (_, i) => x[i] ?? [])) }];
    }
  };
  for (const k of root.childNodes) walk(k, {});
  flush();
  return out;
}

/* ---------- The editor ---------- */

export function rich(ed, area, tr) {
  const root = el("div", { className: "rich prose", contentEditable: "true", spellcheck: true, hidden: true });
  root.setAttribute("role", "textbox"); root.setAttribute("aria-multiline", "true");
  root.setAttribute("aria-label", ed.querySelector("label").textContent);
  const bar = el("div", { className: "ctx", hidden: true });
  bar.setAttribute("role", "group");
  area.before(root); area.after(bar);
  const required = area.required, buttons = new Map([...ed.querySelectorAll("[data-md]")].map((b) => [b.dataset.md, b]));
  let on = false, saved = null, timer, stack = [], at = -1, typing = 0, picture = null, lastBar = "";

  /* ----- Text field and page ----- */
  const sync = () => {
    clearTimeout(timer); timer = 0;
    const s = serialize(tree(root));
    if (s === area.value) return;
    area.value = s;
    area.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const flush = () => { if (on && timer) sync(); };
  const load = () => { root.replaceChildren(...body(parse(area.value))); tidy(); stack = []; at = -1; keep(true); hint(); };
  const hint = () => root.classList.toggle("blank", root.children.length === 1 && root.firstChild.tagName === "P" && !root.textContent.replaceAll(NONE, "") && !root.querySelector("img"));
  const changed = (group = false) => { tidy(); keep(!group); hint(); clearTimeout(timer); timer = setTimeout(sync, 150); state(); };

  /** Everything lies in a block, and the last one is always a paragraph, so nobody gets stuck in a table. */
  function tidy() {
    for (const n of [...root.childNodes]) {
      if (n.nodeType === 1 && BLOCK.test(n.tagName) && n.tagName !== "DIV" || n.className === "ed-spoiler" || n.className === "scroll") continue;
      if (n.nodeType !== 1 && !n.data?.replaceAll(NONE, "").trim() && !holds(n)) { n.remove(); continue; }
      const s = mark(), p = el("p");
      n.replaceWith(p);
      n.tagName === "DIV" ? p.append(...n.childNodes) : p.append(n);
      if (!p.childNodes.length) p.append(el("br"));
      back(s, n, p);
    }
    if (root.lastElementChild?.tagName !== "P") root.append(empty());
  }
  const holds = (n) => { const s = getSelection(); return s.rangeCount && (s.anchorNode === n || n.contains?.(s.anchorNode)); };

  /* ----- Selection ----- */
  const range = () => { const s = getSelection(); return s.rangeCount && root.contains(s.getRangeAt(0).commonAncestorContainer) ? s.getRangeAt(0) : null; };
  const select = (n, o = 0, n2 = n, o2 = o) => { const r = document.createRange(); r.setStart(n, o); r.setEnd(n2, o2); const s = getSelection(); s.removeAllRanges(); s.addRange(r); saved = r.cloneRange(); };
  const caretEnd = (n) => { const r = document.createRange(); r.selectNodeContents(n); r.collapse(false); if (n.lastChild?.tagName === "BR") r.setStartBefore(n.lastChild), r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); saved = r.cloneRange(); };
  const mark = () => { const r = range(); return r && [r.startContainer, r.startOffset, r.endContainer, r.endOffset]; };
  /** After moving nodes: the text nodes are still the same, only `from` may have become `to`. */
  const back = (s, from, to) => {
    if (!s) return;
    let [a, x, b, y] = s;
    if (a === from) a = to; if (b === from) b = to;
    if (!root.contains(a) || !root.contains(b)) return;
    const max = (n, o) => Math.min(o, n.nodeType === 3 ? n.length : n.childNodes.length);
    select(a, max(a, x), b, max(b, y));
  };
  const focus = () => { if (range()) return; root.focus(); if (saved && root.contains(saved.startContainer)) { const s = getSelection(); s.removeAllRanges(); s.addRange(saved); } else caretEnd(root.lastElementChild); };
  const near = (sel) => { const r = range() ?? saved; if (!r) return null; const n = r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement; const x = n?.closest(sel); return x && root.contains(x) && x !== root ? x : null; };
  /** Is the caret at the very start (or end) of this element? */
  const edge = (n, end = false) => { const r = range(); if (!r?.collapsed) return false; const x = document.createRange(); x.selectNodeContents(n); end ? x.setStart(r.endContainer, r.endOffset) : x.setEnd(r.startContainer, r.startOffset); const c = x.cloneContents(); return !c.textContent.replaceAll(NONE, "").replace(/\n$/, end ? "" : "\n") && !c.querySelector("img, hr, table"); };
  const blank = (n) => !n.textContent.replaceAll(NONE, "").trim() && !n.querySelector("img, hr, table");
  /** The neighbouring blocks the selection touches, all in the same parent. */
  function units() {
    const r = range(); if (!r) return [];
    let box = r.commonAncestorContainer; if (box.nodeType !== 1) box = box.parentElement;
    box = box.closest("blockquote, .ed-spoiler, .rich");
    return [...box.children].filter((x) => !x.classList.contains("ed-title") && r.intersectsNode(x));
  }

  /* ----- Undo: the browser's own history doesn't survive changes by scripts ----- */
  const path = (n) => { const p = []; for (; n !== root; n = n.parentNode) p.unshift([...n.parentNode.childNodes].indexOf(n)); return p; };
  const find = (p) => p.reduce((n, i) => n?.childNodes[i], root);
  function keep(own) {
    const html = root.innerHTML; // our own nodes, written above
    if (stack[at]?.html === html) return;
    const r = range(), sel = r && [path(r.startContainer), r.startOffset, path(r.endContainer), r.endOffset], now = Date.now();
    const same = !own && typing && now - typing < 900 && at > 0 && at === stack.length - 1;
    typing = own ? 0 : now;
    if (same) stack[at] = { html, sel }; else { stack = stack.slice(0, at + 1); stack.push({ html, sel }); if (stack.length > 200) stack.shift(); at = stack.length - 1; }
  }
  function step(by) {
    const x = stack[at + by]; if (!x) return;
    at += by; typing = 0;
    root.innerHTML = x.html;
    if (x.sel) { const a = find(x.sel[0]), b = find(x.sel[2]); if (a && b) try { select(a, x.sel[1], b, x.sel[3]); } catch { /* the caret then goes to the start */ } }
    hint(); clearTimeout(timer); timer = setTimeout(sync, 150); state();
  }

  /* ----- Changes ----- */
  const rename = (n, tag) => { const s = mark(), x = el(tag); x.append(...n.childNodes); if (!x.childNodes.length) x.append(el("br")); n.replaceWith(x); back(s, n, x); return x; };
  const unwrap = (box) => { const s = mark(); box.querySelector(":scope > .ed-title")?.remove(); const first = box.firstChild; box.replaceWith(...box.childNodes); back(s, box, first); };
  function heading() {
    const h = near("h3, h4, h5, h6"), next = { H3: "h4", H4: "p" }[h?.tagName] ?? (h ? "p" : "h3");
    for (const u of units()) if (/^(P|H\d)$/.test(u.tagName)) rename(u, next);
  }
  function list(tag) {
    const inside = near("li"), s = mark();
    if (inside) {
      const box = inside.parentElement;
      if (box.tagName !== tag.toUpperCase()) { const x = el(tag); x.append(...box.childNodes); box.replaceWith(x); return back(s, box, x); }
      const r = range();
      for (const li of [...box.children].filter((x) => r.intersectsNode(x))) out(li);
      return back(s);
    }
    const us = units().filter((u) => /^(P|H\d)$/.test(u.tagName)); if (!us.length) return;
    const box = el(tag); us[0].before(box);
    for (const u of us) { const li = el("li"); li.append(...u.childNodes); if (!li.childNodes.length) li.append(el("br")); box.append(li); u.remove(); if (s?.[0] === u) s[0] = li; if (s?.[2] === u) s[2] = li; }
    back(s);
  }
  /** Takes an entry one level out. At the top it becomes a paragraph. */
  function out(li) {
    const s = mark(), box = li.parentElement, outer = box.parentElement.closest("li"), after = [...box.children].slice([...box.children].indexOf(li) + 1);
    if (outer && root.contains(outer)) {
      if (after.length) { const rest = el(box.tagName.toLowerCase()); rest.append(...after); li.append(rest); }
      outer.after(li);
    } else {
      const p = el("p"), blocks = [];
      for (const n of [...li.childNodes]) n.nodeType === 1 && BLOCK.test(n.tagName) ? blocks.push(n) : blocks.length ? null : p.append(n);
      if (!p.childNodes.length) p.append(el("br"));
      box.after(p, ...blocks);
      if (after.length) { const rest = el(box.tagName.toLowerCase()); rest.append(...after); (blocks.at(-1) ?? p).after(rest); }
      li.remove();
      if (!box.children.length) box.remove();
      return back(s, li, p);
    }
    if (!box.children.length) box.remove();
    back(s);
  }
  function deeper(li) {
    const before = li.previousElementSibling; if (!before) return;
    const s = mark(), box = li.parentElement.tagName.toLowerCase();
    let sub = before.lastElementChild; if (sub?.tagName.toLowerCase() !== box) before.append(sub = el(box));
    sub.append(li); back(s);
  }
  function wrapIn(sel, make) {
    const box = near(sel); if (box) return unwrap(box);
    const us = units(), s = mark(); if (!us.length) return;
    const x = make(); us[0].before(x); x.append(...us); back(s);
  }
  function code() {
    const pre = near("pre"), r = range(); if (!r) return;
    if (pre) { const ps = pre.textContent.replace(/\n$/, "").split("\n").map((l) => el("p", {}, l || el("br"))); pre.replaceWith(...ps); return caretEnd(ps.at(-1)); }
    const c = near("code"); if (c) { const s = mark(), first = c.firstChild; c.replaceWith(...c.childNodes); return back(s, c, first); }
    const us = units(), text = r.toString().replaceAll(NONE, "");
    if (!near("li, td, th") && (us.length > 1 || (us.length === 1 && blank(us[0])))) {
      const x = el("pre", { textContent: us.map((u) => u.innerText.replace(/\n$/, "")).join("\n") + "\n" }); x.dataset.lang = "";
      us[0].before(x); us.forEach((u) => u.remove());
      return select(x.firstChild, x.firstChild.length - 1);
    }
    const x = el("code", { textContent: text || tr("Code") });
    r.deleteContents(); r.insertNode(x);
    text ? beside(x) : select(x.firstChild, 0, x.firstChild, x.firstChild.length);
  }
  /** The caret goes behind an element, not into it. */
  function beside(x) { const t = document.createTextNode(NONE); x.after(t); select(t, 1); }
  function table() {
    const row = (tag, a, b) => el("tr", {}, el(tag, {}, a || el("br")), el(tag, {}, b || el("br")));
    const x = el("div", { className: "scroll" }, el("table", {}, row("th", tr("Name"), tr("Value")), row("td"), row("td")));
    place([x]);
    const th = x.querySelector("th"); select(th.firstChild, 0, th.firstChild, th.firstChild.length);
  }
  /** Puts blocks behind the one with the caret, or in place of an empty paragraph. */
  function place(nodes) {
    let u = units().at(-1) ?? root.lastElementChild;
    if (near(".ed-title")) u = near(".ed-title");
    const gone = u.tagName === "P" && blank(u); // the last paragraph comes back in tidy()
    u.after(...nodes); if (gone) u.remove();
    if (!nodes.at(-1).nextElementSibling || nodes.at(-1).nextElementSibling.tagName !== "P") nodes.at(-1).after(empty());
  }
  /** Adds Markdown where the caret was, or at the end. `own`: in a paragraph of its own. */
  function add(text, end = false, own = false) {
    if (end) caretEnd(root.lastElementChild); else focus();
    const list = parse(text), r = range();
    if (near("pre") && !end) { r.deleteContents(); const t = document.createTextNode(text); r.insertNode(t); select(t, t.length); }
    else if (list.length === 1 && list[0].t === "p" && !(own && !near("li, td, th")) && !(end && !blank(root.lastElementChild))) {
      r.deleteContents();
      const nodes = showLines(list[0].l); if (/^\s/.test(text)) nodes.unshift(" ");
      const x = document.createDocumentFragment(); x.append(...nodes); const last = x.lastChild;
      const p = near("p, li, td, th, h3, h4, h5, h6"); if (p?.childNodes.length === 1 && p.firstChild.tagName === "BR") { p.replaceChildren(); select(p, 0); }
      range().insertNode(x);
      last.nodeType === 3 ? select(last, last.length) : beside(last);
    } else {
      const nodes = list.map(show); if (!nodes.length) return;
      place(nodes); caretEnd(nodes.at(-1).nextElementSibling);
    }
    changed();
  }

  /* ----- Typing Markdown formats at once. Ctrl+Z gives the signs back. ----- */
  const INLINE = [
    [/(?<![\p{L}\p{N}*\\])\*\*(?=\S)([^*]+)(?<=\S)\*\*$/u, "strong"], [/(?<![\p{L}\p{N}_\\])__(?=\S)([^_]+)(?<=\S)__$/u, "strong"], [/(?<![~\\])~~(?=\S)([^~]+)(?<=\S)~~$/, "del"],
    [/(?<![\p{L}\p{N}*\\])\*(?=[^\s*])([^*]+)(?<=\S)\*$/u, "em"], [/(?<![\p{L}\p{N}_\\])_(?=[^\s_])([^_]+)(?<=\S)_$/u, "em"], [/(?<![`\\])`([^`]+)`$/, "code"],
  ];
  function shortcuts(data) {
    const r = range(); if (!r?.collapsed || r.startContainer.nodeType !== 3 || near("pre, code, .ed-title")) return;
    const t = r.startContainer, before = t.data.slice(0, r.startOffset);
    const p = near("p, div");
    if (/^\s$/.test(data) && p && !near("li, table") && !t.previousSibling && t.parentElement === p) {
      const m = /^(?:(#{1,4})|([-*+])|(\d{1,9})[.)]|(>))\s$/.exec(before.replaceAll(NONE, ""));
      if (m) {
        keep(true);
        t.deleteData(0, before.length); if (!p.textContent) p.replaceChildren(el("br")); select(p, 0);
        if (m[1]) rename(p, `h${m[1].length + 2}`); else if (m[4]) wrapIn("nothing", () => el("blockquote")); else { list(m[3] ? "ol" : "ul"); if (m[3] > 1) near("ol").start = Number(m[3]); }
        return changed();
      }
    }
    if (!/[*_~`)]$/.test(data ?? "")) return;
    const link = /(?<!!)\[([^[\]]+)\]\(([^\s()]+)\)$/.exec(before);
    const hit = link && isHref(link[2]) ? [link, "a"] : INLINE.map(([re, tag]) => [re.exec(before), tag]).find(([m]) => m);
    if (!hit) return;
    keep(true);
    const [m, tag] = hit, x = el(tag, { textContent: m[1] }), end = t.splitText(m.index);
    if (tag === "a") x.setAttribute("href", m[2]);
    end.deleteData(0, m[0].length); end.before(x); if (!end.data) end.remove();
    beside(x); changed();
  }

  /* ----- Enter and Backspace ----- */
  function enter() {
    const r = range(); if (!r) return false;
    const pre = near("pre"), title = near(".ed-title"), cell = near("td, th"), p = near("p"), h = near("h3, h4, h5, h6"), li = near("li");
    if (title) { const x = title.nextElementSibling ?? title.parentElement.appendChild(empty()); select(x, 0); return true; }
    if (cell) return true;
    if (pre) {
      if (!r.collapsed) r.deleteContents();
      if (edge(pre, true) && /\n\n$/.test(pre.textContent)) { pre.textContent = pre.textContent.replace(/\n\n$/, "\n"); const x = pre.nextElementSibling?.tagName === "P" ? pre.nextElementSibling : empty(); pre.after(x); select(x, 0); changed(); return true; }
      const last = edge(pre, true) && !pre.textContent.endsWith("\n"), t = document.createTextNode(last ? "\n\n" : "\n");
      range().insertNode(t); select(t, 1); changed(); return true;
    }
    if (h && r.collapsed && edge(h, true)) { const x = empty(); h.after(x); select(x, 0); changed(); return true; }
    if (li && blank(li) && r.collapsed) { out(li); changed(); return true; }
    if (p && r.collapsed) {
      const text = p.textContent.replaceAll(NONE, ""), fence = /^```([\w+#.-]{0,20})$/.exec(text), box = p.parentElement;
      if (fence) { const x = el("pre", { textContent: "\n" }); x.dataset.lang = fence[1]; p.replaceWith(x); select(x.firstChild, 0); changed(); return true; }
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(text) && !p.querySelector("br, img")) { const x = empty(); p.replaceWith(el("hr"), x); select(x, 0); changed(); return true; }
      if (blank(p) && box !== root && !p.nextElementSibling && p.previousElementSibling && !p.previousElementSibling.classList.contains("ed-title")) { box.after(p); select(p, 0); changed(); return true; }
    }
    return false;
  }
  function backspace() {
    const r = range(); if (!r?.collapsed) return false;
    const n = near("p, li, h3, h4, h5, h6, pre, .ed-title, td, th"); if (!n || !edge(n)) return false;
    if (/^T[DH]$/.test(n.tagName)) return true;
    if (n.className === "ed-title") { if (blank(n)) { const x = n.nextElementSibling; unwrap(n.parentElement); if (x) select(x, 0); changed(); } return true; }
    if (/^H\d$/.test(n.tagName)) { rename(n, "p"); changed(); return true; }
    if (n.tagName === "LI") { out(n); changed(); return true; }
    if (n.tagName === "PRE") { if (blank(n)) { const x = empty(); n.replaceWith(x); select(x, 0); changed(); } return true; }
    const before = n.previousElementSibling, box = n.parentElement;
    if (!before) { if (box.tagName !== "BLOCKQUOTE") return true; box.before(n); if (!box.children.length) box.remove(); select(n, 0); changed(); return true; }
    if (before.tagName === "HR") { before.remove(); changed(); return true; }
    if (before.className === "ed-title") return true;
    if (/^(PRE|DIV|BLOCKQUOTE|UL|OL)$/.test(before.tagName)) {
      const to = before.tagName === "PRE" ? before : [...before.querySelectorAll("p, li, td, th, pre, h3, h4, h5, h6")].at(-1);
      if (blank(n)) n.remove(); else if (/^(UL|OL)$/.test(before.tagName) || before.tagName === "BLOCKQUOTE") { const s = mark(); if (to.lastChild?.tagName === "BR") to.lastChild.remove(); to.append(...n.childNodes); n.remove(); back(s); changed(); return true; }
      if (to) to.tagName === "PRE" ? select(to.lastChild, Math.max(0, to.lastChild.length - 1)) : caretEnd(to);
      changed(); return true;
    }
    return false;
  }

  /* ----- The bar below the text: link, picture, table, language of code ----- */
  const small = (text, act, name = text) => { const b = el("button", { type: "button", className: "btn quiet small", textContent: text }); b.setAttribute("aria-label", name); b.addEventListener("click", act); return b; };
  const input = (label, value, save, hold = "") => { const i = el("input", { type: "text", value, placeholder: hold }); i.addEventListener("input", () => save(i.value)); i.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); focus(); } }); return el("label", {}, el("span", { textContent: label }), i); };
  const later = () => { hint(); clearTimeout(timer); timer = setTimeout(sync, 150); };
  function state() {
    if (!on) return;
    const h = near("h3, h4, h5, h6"), li = near("li"), is = { bold: !h && !near("th") && !!near("strong, b"), italic: !!near("em, i"), strike: !!near("del, s, strike"), code: !!near("code, pre"), quote: !!near("blockquote"), spoiler: !!near(".ed-spoiler"), list: li?.parentElement.tagName === "UL", numbers: li?.parentElement.tagName === "OL", heading: !!h, link: !!near("a"), table: !!near("table") };
    if (range()) try { if (!h && !near("th")) is.bold = document.queryCommandState("bold"); is.italic = document.queryCommandState("italic"); } catch { /* old browser */ }
    for (const [k, b] of buttons) b.setAttribute("aria-pressed", String(!!is[k]));
    if (bar.contains(document.activeElement)) return;
    if (picture && !root.contains(picture)) picture = null;
    const a = near("a"), pre = near("pre"), cell = near("td, th"), key = picture ? "img" + path(picture) : a ? "a" + path(a) : pre ? "pre" + path(pre) : cell ? "table" : "";
    if (key === lastBar && key !== "table") return;
    lastBar = key; bar.hidden = !key;
    if (picture) { const x = picture; bar.replaceChildren(input(tr("Description for people who can't see it"), x.alt, (v) => { x.alt = v; later(); }), small(tr("Remove picture"), () => { const p = x.parentElement; x.remove(); if (!p.childNodes.length) p.append(el("br")); picture = null; caretEnd(p); changed(); })); }
    else if (a) linkBar(a);
    else if (pre) bar.replaceChildren(input(tr("Language"), pre.dataset.lang, (v) => { if (/^[\w+#.-]{0,20}$/.test(v.trim())) { pre.dataset.lang = v.trim(); later(); } }, "js, python, sql …"));
    else if (cell) bar.replaceChildren(small(tr("Add row"), () => cells("row")), small(tr("Add column"), () => cells("col")), small(tr("Delete row"), () => cells("norow")), small(tr("Delete column"), () => cells("nocol")), small(tr("Delete table"), () => cells("none")));
  }
  function linkBar(a) {
    bar.hidden = false;
    bar.replaceChildren(input(tr("Address"), a.getAttribute("href") === "https://" ? "" : a.getAttribute("href"), (v) => {
      v = v.trim(); if (v && !/^(https?:\/\/|\/)/.test(v)) v = "https://" + v;
      if (isHref(v)) { a.setAttribute("href", v); later(); }
    }, "https://"), small(tr("Remove link"), () => { const first = a.firstChild; a.replaceWith(...a.childNodes); if (first?.nodeType === 3) select(first, first.length); lastBar = ""; changed(); }));
  }
  function link() {
    const a = near("a"), r = range();
    if (!a) {
      if (!r || near("pre, code")) return;
      const text = r.toString().replaceAll(NONE, "").trim(), x = el("a", { textContent: text || tr("Link") });
      x.setAttribute("href", isHref(text) ? text : "https://"); r.deleteContents(); r.insertNode(x); select(x.firstChild, x.firstChild.length); changed();
    }
    state(); bar.querySelector("input")?.focus();
  }
  function cells(what) {
    focus();
    const cell = near("td, th"); if (!cell) return;
    const row = cell.parentElement, t = cell.closest("table"), i = cell.cellIndex, make = (tag) => el(tag, {}, el("br"));
    let to = cell;
    if (what === "row") { const x = el("tr", {}, ...[...row.cells].map(() => make("td"))); row.after(x); to = x.cells[i]; }
    if (what === "col") { if (row.cells.length > 19) return; for (const r of t.rows) r.cells[i].after(make(r.cells[i].tagName.toLowerCase())); to = row.cells[i + 1]; }
    if (what === "norow") { if (t.rows.length < 2) what = "none"; else { to = (row.nextElementSibling ?? row.previousElementSibling).cells[i]; const top = row.rowIndex === 0; row.remove(); if (top) { for (const c of [...t.rows[0].cells]) { const x = rename(c, "th"); if (c === to) to = x; } } } }
    if (what === "nocol") { if (row.cells.length < 3) what = "none"; else { to = row.cells[i ? i - 1 : 1]; for (const r of [...t.rows]) r.cells[i].remove(); } }
    if (what === "none") { const box = t.closest(".scroll") ?? t; to = box.nextElementSibling ?? empty(); box.after(to); box.remove(); }
    select(to, 0); changed();
  }

  const act = {
    bold: () => { if (!near("h3, h4, h5, h6, th, pre")) document.execCommand("bold"); }, italic: () => { if (!near("pre")) document.execCommand("italic"); }, strike: () => { if (!near("pre")) document.execCommand("strikeThrough"); },
    heading, code, table, link, list: () => list("ul"), numbers: () => list("ol"),
    quote: () => wrapIn("blockquote", () => el("blockquote")), spoiler: () => wrapIn(".ed-spoiler", () => el("div", { className: "ed-spoiler" }, el("div", { className: "ed-title" }, tr("Spoiler")))),
  };
  const run = (name) => {
    focus();
    if (near(".ed-title") || (near("pre") && !/^(code)$/.test(name)) || (near("table") && /^(table|heading|list|numbers|quote|spoiler)$/.test(name))) return;
    keep(true);
    try { document.execCommand("styleWithCSS", false, false); } catch { /* the usual anyway */ }
    act[name]?.();
    if (name !== "link") changed();
  };

  /* ----- Events ----- */
  root.addEventListener("beforeinput", (e) => {
    if (e.isComposing) return;
    const t = e.inputType;
    if (t === "historyUndo" || t === "historyRedo") { e.preventDefault(); return step(t === "historyUndo" ? -1 : 1); }
    if (t === "insertParagraph" ? enter() : t === "deleteContentBackward" ? backspace() : false) e.preventDefault();
    else if (t === "insertLineBreak" && near("pre, .ed-title, td, th")) { e.preventDefault(); if (near("pre")) enter(); }
    else if (/^format/.test(t) && !/^format(Bold|Italic|StrikeThrough)$/.test(t)) e.preventDefault();
  });
  root.addEventListener("input", (e) => { changed(true); if (!e.isComposing && e.inputType === "insertText") shortcuts(e.data ?? ""); });
  root.addEventListener("compositionend", (e) => shortcuts(e.data.slice(-1)));
  root.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.isComposing) return;
    const k = e.key.toLowerCase();
    if ((e.metaKey || e.ctrlKey) && !e.altKey) {
      const name = { b: "bold", i: "italic", k: "link" }[k];
      if (name) { e.preventDefault(); run(name); }
      if (k === "z" || k === "y") { e.preventDefault(); step(k === "y" || e.shiftKey ? 1 : -1); }
      if (e.key === "Enter") { e.preventDefault(); flush(); area.form.requestSubmit(); }
      return;
    }
    if (e.key !== "Tab") return;
    // Tab only does something where it helps. Everywhere else it leaves the text, as people without a mouse need it.
    const li = near("li"), cell = near("td, th");
    if (li && edge(li)) { if (e.shiftKey ? li.parentElement.parentElement.closest("li") : li.previousElementSibling) { e.preventDefault(); e.shiftKey ? out(li) : deeper(li); changed(); } }
    else if (cell) { const all = [...cell.closest("table").querySelectorAll("td, th")], to = all[all.indexOf(cell) + (e.shiftKey ? -1 : 1)]; if (to) { e.preventDefault(); select(to, 0, to, blank(to) ? 0 : to.childNodes.length); state(); } }
  });
  root.addEventListener("paste", (e) => {
    const d = e.clipboardData, html = d.getData("text/html"), text = d.getData("text/plain").replace(/\r\n?/g, "\n");
    if (d.files.length && !text) return; // the uploader takes files
    e.preventDefault(); e.stopPropagation();
    const r = range(); if (!r) return;
    keep(true);
    if (near("pre, code, .ed-title, td, th")) { document.execCommand("insertText", false, near("pre") ? text : text.replace(/\s*\n\s*/g, " ").trim()); return changed(); }
    if (!r.collapsed && isHref(text.trim()) && !near("a") && units().length === 1) { const x = el("a"); x.setAttribute("href", text.trim()); x.append(r.extractContents()); r.insertNode(x); beside(x); return changed(); }
    let md = text.trim() === "" ? "" : text;
    if (html) { // Read in a separate document, where nothing runs or loads. Only words and their looks come over.
      const list = tree(new DOMParser().parseFromString(html, "text/html").body, true);
      const looks = list.length && !(list.every((b) => b.t === "p") && /<(meta|span|div)/.test(html) && list.every((b) => b.l.every((l) => l.every((p) => !p.b && !p.i && !p.d && !p.a && !p.img && !p.code))));
      if (looks) md = serialize(list);
      else if (list.length) return plain(text);
    }
    if (!md) return;
    if (!lossless(md)) return plain(text);
    if (!r.collapsed) document.execCommand("delete");
    add(md);
  });
  /** Words without looks: signs in them stay signs. */
  function plain(text) {
    const ps = text.replace(/^\n+|\n+$/g, "").split(/\n{2,}/).map((p) => ({ t: "p", l: p.split("\n").map((s) => [{ s }]) }));
    if (ps.length === 1 && ps[0].l.length === 1) { document.execCommand("insertText", false, text.replace(/^\n+|\n+$/g, "")); return changed(); }
    if (!range().collapsed) document.execCommand("delete");
    add(serialize(ps));
  }
  root.addEventListener("copy", (e) => cut(e)); root.addEventListener("cut", (e) => { if (cut(e)) { document.execCommand("delete"); changed(); } });
  function cut(e) {
    const r = range(); if (!r || r.collapsed) return false;
    const box = el("div", {}, r.cloneContents());
    e.clipboardData.setData("text/html", box.innerHTML.replaceAll(NONE, "")); e.clipboardData.setData("text/plain", r.toString().replaceAll(NONE, ""));
    e.preventDefault(); return true;
  }
  root.addEventListener("drop", (e) => { if (!e.dataTransfer.files.length) e.preventDefault(); });
  root.addEventListener("dragstart", (e) => e.preventDefault());
  root.addEventListener("click", (e) => {
    if (e.target.closest("a")) e.preventDefault();
    picture = e.target.tagName === "IMG" ? e.target : null;
    if (picture) { const r = document.createRange(); r.selectNode(picture); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
    for (const x of root.querySelectorAll("img.on")) x.classList.remove("on");
    state();
  });
  document.addEventListener("selectionchange", () => { const r = on && range(); if (r) { saved = r.cloneRange(); if (picture && r.collapsed) picture = null; state(); } });
  for (const n of [root, bar]) n.addEventListener("focusout", () => setTimeout(() => { if (on && !ed.contains(document.activeElement)) { flush(); bar.hidden = true; lastBar = ""; } }));
  area.addEventListener("filled", () => { if (on) lossless(area.value) ? load() : turn(false); });
  area.form.addEventListener("submit", (e) => {
    if (!on) return;
    flush();
    if (required && !area.value.trim()) { e.preventDefault(); e.stopImmediatePropagation(); ed.querySelector("[data-status]").textContent = tr("Write something first."); root.focus(); }
  }, true);

  /** Shows the finished text or the Markdown. Says no if this text can't be shown without changing it. */
  function turn(to) {
    if (to && !lossless(area.value)) return false;
    flush(); on = to;
    root.hidden = !to; area.hidden = to; area.required = required && !to; bar.hidden = true; lastBar = "";
    ed.classList.toggle("is-rich", to);
    if (to) { try { document.execCommand("defaultParagraphSeparator", false, "p"); } catch { /* the usual anyway */ } load(); }
    else for (const b of buttons.values()) b.removeAttribute("aria-pressed");
    return true;
  }
  return { get on() { return on; }, end: () => { root.focus(); caretEnd(root.lastElementChild); }, turn, run, add, flush, focus, range, changed, el: root };
}
