/**
 * The extension API and its loader.
 * An extension is a file extensions/<id>/index.ts with a default export of type Extension.
 * It runs with all privileges of the server. Only enable code you trust.
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { config } from "./config.ts";
import { db } from "./db.ts";
import { logError } from "./errors.ts";
import { addFilter, navLinks, on } from "./hooks.ts";
import { learn } from "./i18n.ts";
import { get, post, type Ctx } from "./http.ts";
import type { Raw } from "./html.ts";
import { saveSettings, settings } from "./settings.ts";
import { layout } from "./views/layout.ts";

export { html, raw } from "./html.ts";
export { tr } from "./i18n.ts";
export { editor, field, problem, select } from "./views/layout.ts";
export type { Ctx } from "./http.ts";

export interface Api {
  /** React to events, e.g. "post.created". */
  on: typeof on;
  /** Change the text of titles, posts and messages before saving. */
  filterText: typeof addFilter;
  /** Your own pages. POST requests are protected against CSRF; checking permissions is up to you (c.need(), c.needAdmin()). */
  get: typeof get;
  post: typeof post;
  /** Render content inside the forum layout. */
  page: (c: Ctx, title: string, body: Raw) => ReturnType<Ctx["html"]>;
  /** Entry in the main menu. */
  nav: (href: string, label: string) => void;
  /** Persistent settings of this extension. */
  load: (key: string) => string;
  save: (key: string, value: string) => void;
  db: typeof db;
}
export interface Extension { name: string; description: string; settingsPath?: string; setup: (api: Api) => void | Promise<void> }
export interface Info { id: string; name: string; description: string; settingsPath?: string; enabled: boolean; running: boolean; error?: string }

const running = new Set<string>();
const errors = new Map<string, string>();
export const enabledIds = (): string[] => JSON.parse(settings().extensions);

const ids = () => existsSync(config.extensionsDir)
  ? readdirSync(config.extensionsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^[\w-]+$/.test(d.name) && existsSync(join(config.extensionsDir, d.name, "index.ts"))).map((d) => d.name).sort()
  : [];
const known = new Set<string>();
const read = async (id: string): Promise<Extension> => {
  if (!known.has(id)) { known.add(id); learn(join(config.extensionsDir, id, "languages")); }
  return (await import(pathToFileURL(join(config.extensionsDir, id, "index.ts")).href)).default;
};

export async function loadExtensions() {
  for (const id of enabledIds()) {
    try {
      if (!ids().includes(id)) throw new Error("Folder is missing.");
      const prefix = `ext.${id}.`;
      await (await read(id)).setup({
        on, filterText: addFilter, get, post, db,
        page: (c, title, body) => c.html(layout(c, { title, body })),
        nav: (href, label) => void navLinks.push({ href, label }),
        load: (key) => db.value("SELECT value FROM settings WHERE key = ?", prefix + key) ?? "",
        save: (key, value) => saveSettings({ [prefix + key]: value }),
      });
      running.add(id);
    } catch (e) {
      errors.set(id, e instanceof Error ? e.message : String(e));
      logError(`Extension ${id}, start`, e);
    }
  }
}
export async function listExtensions(): Promise<Info[]> {
  const enabled = enabledIds();
  return Promise.all(ids().map(async (id) => {
    const state = { id, enabled: enabled.includes(id), running: running.has(id), error: errors.get(id) };
    try {
      const { name, description, settingsPath } = await read(id);
      return { ...state, name, description, settingsPath };
    } catch (e) { return { ...state, name: id, description: "", error: e instanceof Error ? e.message : String(e) }; }
  }));
}
export function setEnabled(id: string, on: boolean): boolean {
  if (!ids().includes(id)) return false;
  saveSettings({ extensions: JSON.stringify([...enabledIds().filter((x) => x !== id), ...(on ? [id] : [])]) });
  return true;
}
