// A card with the most important facts when somebody points at a member or reaches the name with the keyboard.
// Loaded by app.js at the first such moment. Touch never opens it: a tap leads to the profile, as without this script.
const SHOW = 450, FOCUS = 700, HIDE = 250, KEEP = 60_000;
const known = new Map();
let tr, card, live, target, timer, asked = 0, quiet = null;

const wide = () => innerWidth >= 480;
/** The link or picture a member can be recognised by, and their number. */
export function memberOf(el) {
  const x = el.closest?.('a[href^="/member/"], [data-m]');
  if (!x || x.closest(".hover-card, .menu, .top, .dock, .side, .profile")) return null;
  const id = x.dataset.m ?? /^\/member\/(\d+)(?:-[^/?]*)?$/.exec(x.getAttribute("href"))?.[1];
  return id ? { x, id } : null;
}
async function load(id) {
  const old = known.get(id);
  if (old && Date.now() - old.at < KEEP) return old.html;
  const r = await fetch(`/member/${id}/card`, { headers: { Accept: "text/html" } });
  if (!r.ok || r.redirected) return "";
  const html = await r.text();
  known.set(id, { html, at: Date.now() });
  return html;
}
function place() {
  const at = target.x.getBoundingClientRect(), w = card.offsetWidth, h = card.offsetHeight, edge = 8;
  const below = at.bottom + 6 + h <= innerHeight || at.top - 6 - h < 0;
  card.style.left = `${scrollX + Math.max(edge, Math.min(at.left, document.documentElement.clientWidth - w - edge))}px`;
  card.style.top = `${scrollY + (below ? at.bottom + 6 : at.top - 6 - h)}px`;
}
function hide(back = false) {
  clearTimeout(timer); asked++;
  if (!target) return;
  const { x } = target;
  if (x.matches("a")) { x.removeAttribute("aria-expanded"); x.removeAttribute("aria-controls"); }
  if (back && card.contains(document.activeElement)) { quiet = x; x.focus(); }
  target = null; card.hidden = true; live.textContent = "";
}
async function show(m, keyboard) {
  const turn = ++asked;
  let html = "";
  try { html = await load(m.id); } catch { return; }
  if (!html || turn !== asked || !m.x.isConnected) return;
  if (target) { hide(); asked = turn; }
  target = m;
  card.innerHTML = html; // made by the forum, with everything escaped
  card.setAttribute("aria-label", card.querySelector(".name b").textContent);
  card.hidden = false;
  if (m.x.matches("a")) { m.x.setAttribute("aria-expanded", "true"); m.x.setAttribute("aria-controls", card.id); }
  if (keyboard) live.textContent = tr("More about {0} is open. Tab leads there, Escape closes it.", card.getAttribute("aria-label"));
  place();
}
const later = (m, wait, keyboard) => { clearTimeout(timer); timer = setTimeout(() => show(m, keyboard), wait); };
const leave = () => { clearTimeout(timer); asked++; timer = setTimeout(() => { if (!card.contains(document.activeElement)) hide(); }, HIDE); };
const buttons = () => [...card.querySelectorAll("a, button")];

function over(e) {
  if (e.pointerType !== "mouse" || !wide()) return;
  if (card.contains(e.target)) return clearTimeout(timer);
  const m = memberOf(e.target);
  if (m && target?.x === m.x) return clearTimeout(timer);
  if (m) later(m, SHOW); else if (target) leave(); else { clearTimeout(timer); asked++; }
}
function focus(e) {
  if (card.contains(e.target)) return clearTimeout(timer);
  const m = e.target.matches?.("a") && e.target.matches(":focus-visible") ? memberOf(e.target) : null;
  if (e.target === quiet) { quiet = null; return; } // came back from the card with Escape
  if (m && target?.x !== m.x) { hide(); later(m, FOCUS, true); } else if (!m) hide();
}
function key(e) {
  if (e.key === "Escape") { if (target) { e.stopPropagation(); hide(true); } else { clearTimeout(timer); asked++; } return; }
  if (e.key !== "Tab" || !target) return;
  const all = buttons(), now = document.activeElement;
  // The card stands at the end of the page, but the keyboard finds it right after the name.
  if (now === target.x && !e.shiftKey) { e.preventDefault(); all[0]?.focus(); }
  else if (now === all[0] && e.shiftKey) { e.preventDefault(); quiet = target.x; target.x.focus(); }
  else if (now === all.at(-1) && !e.shiftKey) { quiet = target.x; target.x.focus(); hide(); } // and the browser goes on from there
}
/** Following works without leaving the page. */
async function submit(e) {
  if (!card.contains(e.target)) return;
  e.preventDefault();
  const m = target, body = new URLSearchParams(new FormData(e.target, e.submitter));
  try { if (!(await fetch(e.target.action, { method: "POST", body })).ok) throw 0; } catch { e.target.append(` ${tr("That didn't work.")}`); return; }
  known.delete(m.id);
  const html = await load(m.id).catch(() => "");
  if (target !== m || !html) return;
  card.innerHTML = html;
  const b = card.querySelector("form button");
  b?.focus(); live.textContent = b?.textContent ?? "";
}

export function start(words, first) {
  tr = words;
  card = Object.assign(document.createElement("div"), { className: "hover-card panel", id: "member-card", hidden: true });
  card.setAttribute("role", "dialog");
  live = Object.assign(document.createElement("p"), { className: "sr" });
  live.setAttribute("role", "status");
  document.body.append(card, live);
  document.addEventListener("pointerover", over);
  document.documentElement.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse" && target) leave(); });
  document.addEventListener("pointerdown", (e) => { if (!card.contains(e.target)) hide(); });
  document.addEventListener("focusin", focus);
  document.addEventListener("keydown", key, true);
  document.addEventListener("submit", submit);
  addEventListener("resize", () => hide());
  if (first.type === "focusin") focus(first); else over(first);
}
