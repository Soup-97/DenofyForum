/**
 * The extension API and its loader.
 * An extension is a folder extensions/<id>/ with extension.json (who it is) and index.ts (what it does, default export of type Extension).
 * It runs with all privileges of the server. Only enable code you trust. The code of extensions that are off is never read.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { alert } from "./community.ts";
import { config } from "./config.ts";
import { db } from "./db.ts";
import { logError } from "./errors.ts";
import { addBlock, addCheck, addFilter, every, navLinks, on, put, scripts, styles, type Slots, type Undo } from "./hooks.ts";
import { learn, tr } from "./i18n.ts";
import { get, HttpError, post, type Ctx } from "./http.ts";
import type { Raw } from "./html.ts";
import { saveSettings, settings } from "./settings.ts";
import { addTheme } from "./themes.ts";
import { layout } from "./views/layout.ts";
import { adminPage } from "./views/admin.ts";
import { addAdminPage } from "./admin-menu.ts";

export { html, raw } from "./html.ts";
export { tr } from "./i18n.ts";
export { avatar, editor, field, icon, problem, select, userLink, when } from "./views/layout.ts";
export { render } from "./forum.ts";
export { HttpError } from "./http.ts";
export type { Ctx } from "./http.ts";
export type { Events, Slots } from "./hooks.ts";

/** Grows only when something is removed or works differently. New functions don't change it. */
export const API = 1;

/** One question on the settings page, which the forum builds by itself. */
export interface Setting {
  name: string; label: string; type?: "text" | "long" | "number" | "yesno" | "choice" | "forum";
  value?: string; hint?: string; choices?: [value: string, label: string][]; min?: number; max?: number;
}
export interface Api {
  /** React to events, e.g. "post.created". */
  on: typeof on;
  /** Change the text of titles, posts and messages before saving. */
  filterText: typeof addFilter;
  /** Refuse a post before saving: return the reason, which the member sees. Not asked for the team. */
  check: typeof addCheck;
  /** Show something in a place of a page. Lower `order` comes first. */
  block: <K extends keyof Slots>(slot: K, fn: (c: Ctx, data: Slots[K]) => Raw | undefined | false | "", order?: number) => Undo;
  /** Your own pages. POST requests are protected against CSRF; checking permissions is up to you (c.need(), c.needAdmin()). */
  get: typeof get;
  post: typeof post;
  /** Render content inside the forum layout. Below /admin/, the menu of the administration stands beside it. */
  page: (c: Ctx, title: string, body: Raw) => ReturnType<Ctx["html"]>;
  /** Entry in the main menu. */
  nav: (href: string, label: string) => Undo;
  /** Entry in the menu of the administration, for your own pages below /admin/. Only full administrators see it. */
  admin: (href: string, label: string) => Undo;
  /** Questions for administrators under Admin, Extensions. Read the answers with option(). */
  settings: (list: Setting[]) => void;
  option: (name: string) => string;
  /** Files from the folder public/ of the extension that every page loads. */
  style: (file: string) => Undo;
  script: (file: string) => Undo;
  /** Regular work, first after `minutes`. */
  every: (minutes: number, fn: () => void | Promise<void>) => Undo;
  /** Your own tables. Each entry runs once and in order, so only ever add new ones at the end. */
  tables: (steps: string[]) => void;
  /** Tell a member something. `text` is called in their language. */
  alert: (userId: number, text: () => string, link: string) => void;
  /** Bring a theme along, in the format of docs/THEMES.md. */
  theme: (id: string, theme: unknown) => Undo;
  /** Persistent values of this extension that are not settings. */
  load: (key: string) => string;
  save: (key: string, value: string) => void;
  db: typeof db;
  /** Runs when the extension is switched off. Everything registered above ends by itself. */
  stop: (fn: () => void) => void;
}
export interface Extension { setup: (api: Api) => void | Promise<void> }
export interface Manifest { name: string; description: string; version: string; author: string; homepage: string; denofy: number; needs: string[] }
export interface Info extends Manifest { id: string; enabled: boolean; running: boolean; error?: string; settings: boolean }

interface Running { undo: Undo[]; settings: Setting[] }
const running = new Map<string, Running>();
const errors = new Map<string, string>();
export const enabledIds = (): string[] => { try { return JSON.parse(settings().extensions); } catch { return []; } };
const dir = (id: string) => join(config.extensionsDir, id);
const prefix = (id: string) => `ext.${id}.`;
const stored = (id: string, key: string): string | undefined => db.value("SELECT value FROM settings WHERE key = ?", prefix(id) + key);

const ids = () => existsSync(config.extensionsDir)
  ? readdirSync(config.extensionsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^[a-z][a-z0-9-]*$/.test(d.name) && existsSync(join(dir(d.name), "extension.json"))).map((d) => d.name).sort()
  : [];
const known = new Set<string>();
export function manifest(id: string): Manifest {
  if (!known.has(id)) { known.add(id); learn(join(dir(id), "languages")); }
  const m = JSON.parse(readFileSync(join(dir(id), "extension.json"), "utf8")), s = (x: unknown) => typeof x === "string" ? x : "";
  return { name: s(m.name) || id, description: s(m.description), version: s(m.version), author: s(m.author), homepage: /^https:\/\//.test(s(m.homepage)) ? m.homepage : "", denofy: Number(m.denofy) || 0, needs: Array.isArray(m.needs) ? m.needs.map(String) : [] };
}

function apiFor(id: string, r: Running): Api {
  const keep = <A extends unknown[]>(fn: (...a: A) => Undo) => (...a: A) => { const u = fn(...a); r.undo.push(u); return u; };
  const file = (list: string[]) => (name: string) => {
    if (!FILE.test(name) || !existsSync(join(dir(id), "public", name))) throw new Error(`public/${name} doesn't exist.`);
    return put(list, `/ext/${id}/${name}?v=${Math.round(statSync(join(dir(id), "public", name)).mtimeMs).toString(36)}`);
  };
  const api: Api = {
    on: keep(on) as typeof on, filterText: keep(addFilter), check: keep(addCheck), block: keep(addBlock) as Api["block"], get: keep(get), post: keep(post), db,
    page: (c, title, body) => c.html(c.path.startsWith("/admin/") ? adminPage(c, title, body, false) : layout(c, { title, body })), admin: keep(addAdminPage),
    nav: keep((href, label) => put(navLinks, { href, label })),
    settings: (list) => { r.settings = list; },
    option: (name) => { const v = stored(id, name); return v ?? r.settings.find((x) => x.name === name)?.value ?? ""; },
    style: keep(file(styles)), script: keep(file(scripts)),
    every: keep((minutes, fn) => every(minutes, fn, `${id}, regular work`)),
    tables: (steps) => {
      for (let v = Number(stored(id, "tables") ?? 0); v < steps.length; v++) db.tx(() => { db.exec(steps[v]); saveSettings({ [`${prefix(id)}tables`]: String(v + 1) }); });
    },
    alert, theme: keep((name, theme) => addTheme(`${id}-${name}`, theme)),
    load: (key) => stored(id, key) ?? "", save: (key, value) => saveSettings({ [prefix(id) + key]: value }),
    stop: (fn) => void r.undo.push(fn),
  };
  return api;
}
function stop(id: string) {
  const r = running.get(id);
  running.delete(id);
  // Backwards, so that whatever came last goes first
  for (const fn of r?.undo.reverse() ?? []) try { fn(); } catch (e) { logError(`Extension ${id}, stop`, e); }
}
const inTime = <T>(work: Promise<T>) => { let timer: NodeJS.Timeout; return Promise.race([work, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("It took longer than 10 seconds to start.")), 10_000); })]).finally(() => clearTimeout(timer)); };

/** Starts an extension while the forum runs. Returns an error message or an empty string. */
async function start(id: string): Promise<string> {
  if (running.has(id)) return "";
  const r: Running = { undo: [], settings: [] };
  errors.delete(id);
  try {
    if (!ids().includes(id)) throw new Error("The folder or its extension.json is missing.");
    const m = manifest(id);
    if (m.denofy !== API) throw new Error(tr`It was made for version ${m.denofy || "?"} of the extension interface, this forum has version ${API}.`);
    const missing = m.needs.filter((x) => !running.has(x));
    if (missing.length) throw new Error(tr`It needs these extensions first: ${missing.join(", ")}.`);
    running.set(id, r);
    const code = await inTime(import(pathToFileURL(join(dir(id), "index.ts")).href));
    await inTime(Promise.resolve(code.default.setup(apiFor(id, r))));
    return "";
  } catch (e) {
    stop(id);
    const text = e instanceof Error ? e.message : String(e);
    errors.set(id, text);
    logError(`Extension ${id}, start`, e);
    return text;
  }
}

/** The id of an extension while it starts. If it is still there at the next start, that extension took the server down. */
const STARTING = "ext.starting";
export async function loadExtensions() {
  if (config.safeMode) return console.log("Safe mode: extensions, themes and own CSS are off.");
  const guilty: string = db.value("SELECT value FROM settings WHERE key = ?", STARTING) ?? "";
  if (guilty) {
    remember(guilty, false);
    errors.set(guilty, "It stopped the server while starting and was switched off.");
    logError(`Extension ${guilty}`, new Error("It stopped the server while starting and was switched off."));
  }
  // Those that need others wait until these are there.
  const open = new Set(enabledIds());
  while (open.size) {
    const ready = [...open].find((id) => { try { return !manifest(id).needs.some((x) => open.has(x)); } catch { return true; } }) ?? [...open][0];
    open.delete(ready);
    saveSettings({ [STARTING]: ready });
    await start(ready);
  }
  db.run("DELETE FROM settings WHERE key = ?", STARTING);
}
export function listExtensions(): Info[] {
  const enabled = enabledIds();
  return ids().map((id) => {
    const state = { id, enabled: enabled.includes(id), running: running.has(id), error: errors.get(id), settings: !!running.get(id)?.settings.length };
    try { return { ...manifest(id), ...state }; }
    catch (e) { return { name: id, description: "", version: "", author: "", homepage: "", denofy: 0, needs: [], ...state, error: `extension.json: ${(e as Error).message}` }; }
  });
}
export function remember(id: string, on: boolean) { saveSettings({ extensions: JSON.stringify([...enabledIds().filter((x) => x !== id), ...(on ? [id] : [])]) }); }
export const exists = (id: string) => ids().includes(id);

let queue: Promise<unknown> = Promise.resolve();
/** Switches an extension on or off at once. Returns an error message or an empty string. */
export function setEnabled(id: string, on: boolean): Promise<string> {
  const work = async () => {
    if (on) {
      if (config.safeMode) return tr("The forum runs in safe mode. Restart it without SAFE_MODE first.");
      const error = await start(id);
      if (!error) remember(id, true);
      return error;
    }
    const others = [...running.keys()].filter((x) => x !== id && manifest(x).needs.includes(id));
    if (others.length) return tr`Switch these off first, they need it: ${others.join(", ")}.`;
    stop(id); errors.delete(id); remember(id, false);
    return "";
  };
  const result = queue.then(work);
  queue = result.catch(() => {});
  return result;
}

/* ---------- Settings page ---------- */

export const settingsOf = (id: string): { list: Setting[]; value: (name: string) => string } | undefined => {
  const r = running.get(id);
  return r?.settings.length ? { list: r.settings, value: (name) => stored(id, name) ?? r.settings.find((x) => x.name === name)?.value ?? "" } : undefined;
};
/** Checks one answer. Returns what to store, or throws with a message for the administrator. */
export function cleanSetting(s: Setting, given: string): string {
  if (s.type === "yesno") return given === "1" ? "1" : "0";
  if (s.type === "choice") return s.choices?.some(([v]) => v === given) ? given : s.value ?? "";
  if (s.type === "forum") return /^\d{1,15}$/.test(given) ? given : "0";
  if (s.type === "number") {
    const n = Number(given.trim() || NaN), min = s.min ?? 0, max = s.max ?? 1_000_000;
    if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(422, tr`“${tr(s.label)}” must be a number from ${min} to ${max}.`);
    return String(n);
  }
  return given.slice(0, s.max ?? (s.type === "long" ? 20_000 : 300));
}
export const saveOptions = (id: string, values: Record<string, string>) => saveSettings(Object.fromEntries(Object.entries(values).map(([k, v]) => [prefix(id) + k, v])));

/* ---------- Files for browsers ---------- */

const TYPES: Record<string, string> = { css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", svg: "image/svg+xml", png: "image/png", webp: "image/webp", woff2: "font/woff2" };
const FILE = /^[\w-]+(?:\.[\w-]+)*\.(css|js|svg|png|webp|woff2)$/;
/** A file from the public folder of an extension that is switched on. */
export function publicFile(id: string, name: string): { type: string; path: string } | undefined {
  const m = FILE.exec(name), path = join(dir(id), "public", name);
  return m && running.has(id) && existsSync(path) ? { type: TYPES[m[1]], path } : undefined;
}
