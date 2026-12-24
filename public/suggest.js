/** Suggestions while typing: members after @, emoji after : and two letters. For the text field and the finished text alike. */
const WORD = /(?:^|[^\p{L}\p{N}_/@.:])([@:])([\p{L}\p{N}_-]{1,24})$/u;
let emoji;

/** Where the caret is on the screen. A text field doesn't tell, so an invisible copy of it does. */
function place(area) {
  const copy = document.createElement("div"), css = getComputedStyle(area), mark = document.createElement("span"), box = area.getBoundingClientRect();
  for (const k of ["font", "letterSpacing", "lineHeight", "padding", "border", "boxSizing", "tabSize"]) copy.style[k] = css[k];
  Object.assign(copy.style, { position: "absolute", visibility: "hidden", whiteSpace: "pre-wrap", overflowWrap: "break-word", top: "0", left: "0", width: `${box.width}px` });
  copy.textContent = area.value.slice(0, area.selectionStart);
  mark.textContent = "x"; copy.append(mark); document.body.append(copy);
  const a = copy.getBoundingClientRect(), b = mark.getBoundingClientRect();
  copy.remove();
  return { left: box.left + b.left - a.left, top: box.top + b.top - a.top - area.scrollTop, bottom: box.top + b.bottom - a.top - area.scrollTop };
}

export function suggest(ed, area, rich, tr, members) {
  const list = Object.assign(document.createElement("ul"), { className: "suggest panel", hidden: true, id: `s-${area.id}` });
  list.setAttribute("role", "listbox"); list.setAttribute("aria-label", tr("Suggestions"));
  ed.append(list);
  let found = null, items = [], at = 0, turn = 0, timer, closed = "";
  const field = () => rich()?.on ? rich().el : area;
  const close = () => { turn++; clearTimeout(timer); if (list.hidden) return; list.hidden = true; for (const f of [area, rich()?.el]) { f?.removeAttribute("aria-activedescendant"); f?.removeAttribute("aria-controls"); } };

  /** The word before the caret, if it asks for something. */
  function look() {
    if (rich()?.on) {
      const r = rich().range(), n = r?.startContainer;
      if (!r?.collapsed || n.nodeType !== 3 || n.parentElement.closest("pre, code")) return null;
      const m = WORD.exec(n.data.slice(0, r.startOffset).replaceAll("\u00a0", " "));
      return m && { sign: m[1], word: m[2], node: n, end: r.startOffset, start: r.startOffset - m[2].length - 1 };
    }
    if (area.selectionStart !== area.selectionEnd) return null;
    const end = area.selectionStart, m = WORD.exec(area.value.slice(Math.max(0, end - 40), end));
    return m && { sign: m[1], word: m[2], end, start: end - m[2].length - 1 };
  }
  async function search({ sign, word }) {
    if (sign === "@") {
      const r = await fetch(`/api/members?q=${encodeURIComponent(word)}${document.body.dataset.topic ? `&topic=${document.body.dataset.topic}` : ""}`, { headers: { Accept: "application/json" } });
      return r.ok ? (await r.json()).map((u) => ({ text: `@${u.name}`, sign: u.picture, name: u.name })) : [];
    }
    emoji ??= (await import("/static/emoji.js")).default;
    const w = word.toLowerCase(), hit = emoji.filter(([, name]) => name.split(" ").some((x) => x.startsWith(w)));
    return hit.slice(0, 8).map(([s, name]) => ({ text: s, sign: s, name }));
  }
  function choose(n) {
    at = (n + items.length) % items.length;
    [...list.children].forEach((x, i) => x.setAttribute("aria-selected", String(i === at)));
    list.children[at].scrollIntoView({ block: "nearest" });
    field().setAttribute("aria-activedescendant", list.children[at].id);
  }
  function take() {
    const text = items[at].text + " ", now = look();
    close();
    if (!now) return;
    if (now.node) {
      const s = getSelection(), r = document.createRange(); r.setStart(now.node, now.start); r.setEnd(now.node, now.end); s.removeAllRanges(); s.addRange(r);
    } else area.setSelectionRange(now.start, now.end);
    if (!document.execCommand("insertText", false, text) && !now.node) { area.setRangeText(text, now.start, now.end, "end"); area.dispatchEvent(new Event("input", { bubbles: true })); }
  }
  function open() {
    list.replaceChildren(...items.map((x, i) => {
      const li = Object.assign(document.createElement("li"), { id: `${list.id}-${i}` });
      li.setAttribute("role", "option");
      const pic = x.sign.startsWith("/") ? Object.assign(document.createElement("img"), { src: x.sign, alt: "" }) : Object.assign(document.createElement("span"), { textContent: x.sign });
      li.append(pic, x.name);
      li.addEventListener("pointerdown", (e) => { e.preventDefault(); at = i; take(); }); // the caret stays where it is
      return li;
    }));
    list.hidden = false;
    field().setAttribute("aria-controls", list.id);
    choose(0);
    const c = rich()?.on ? rich().range().getBoundingClientRect() : place(area), box = ed.getBoundingClientRect();
    const h = list.offsetHeight, w = list.offsetWidth, up = c.bottom + h + 8 > innerHeight && c.top - h - 8 > 0;
    list.style.left = `${Math.max(0, Math.min(c.left - box.left, box.width - w))}px`;
    list.style.top = `${(up ? c.top - h - 4 : c.bottom + 4) - box.top}px`;
  }
  function check() {
    const f = look(); found = f;
    if (!f || (f.sign === "@" ? !members : f.word.length < 2) || closed === f.sign + f.word) return close();
    closed = "";
    const mine = ++turn; clearTimeout(timer);
    timer = setTimeout(async () => {
      let x = [];
      try { x = await search(f); } catch { /* offline: then without */ }
      if (mine !== turn) return;
      items = x;
      const same = f.sign === "@" && x.length === 1 && x[0].name.toLowerCase() === f.word.toLowerCase();
      x.length && !same ? open() : close();
    }, f.sign === "@" ? 140 : 0);
  }
  ed.addEventListener("input", (e) => { if (e.target === area ? !rich()?.on : e.target === rich()?.el) check(); });
  ed.addEventListener("keydown", (e) => {
    if (list.hidden || e.target !== field()) return;
    if (e.key === "ArrowDown") choose(at + 1); else if (e.key === "ArrowUp") choose(at - 1);
    else if ((e.key === "Enter" && !e.ctrlKey && !e.metaKey) || (e.key === "Tab" && !e.shiftKey)) take();
    else if (e.key === "Escape") { closed = found ? found.sign + found.word : ""; close(); }
    else { if (/^(ArrowLeft|ArrowRight|Home|End)$/.test(e.key)) close(); return; }
    e.preventDefault(); e.stopPropagation();
  }, true);
  ed.addEventListener("focusout", () => setTimeout(() => { if (!ed.contains(document.activeElement)) close(); }));
  ed.addEventListener("click", close);
}
