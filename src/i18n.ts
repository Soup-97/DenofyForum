/**
 * Languages. The English text in the code is the key, and languages/<code>.json has the translations.
 * Everything written inside html`…` is found and translated by itself. Other texts go through tr("…") or tr`… ${x}`.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { config } from "./config.ts";

/** Several forms, for words that depend on a number: {"one": …, "few": …, "other": …}. */
type Entry = string | Record<string, string>;
export interface Language { code: string; name: string; words: Record<string, Entry> }

export const languageFolder = fileURLToPath(new URL("../languages/", import.meta.url));
export const languages = new Map<string, Language>([["en", { code: "en", name: "English", words: {} }]]);
/** Own translations, see own-folder.ts. They come before those of Denofy, text by text. */
export const ownLanguages = `${config.ownDir}/languages/`;
for (const folder of [languageFolder, ownLanguages]) for (const f of (existsSync(folder) ? readdirSync(folder) : []).filter((f) => /^[a-z]{2,3}(-[A-Za-z]{2,4})?\.json$/.test(f)).sort()) {
  const code = f.slice(0, -5), { name, words } = JSON.parse(readFileSync(folder + f, "utf8")), filled: Record<string, Entry> = Object.fromEntries(Object.entries(words as Record<string, Entry>).filter(([, t]) => typeof t === "string" ? t : Object.values(t).some(Boolean)));
  languages.set(code, { code, name, words: { ...languages.get(code)?.words, ...filled } });
}

/** Templates that are already translated, per language. */
const done = new Map<string, WeakMap<TemplateStringsArray, Template>>();

/** Adds the translations of an extension. They can't replace those of the forum. */
export function learn(folder: string) {
  for (const l of languages.values()) {
    const file = `${folder}/${l.code}.json`;
    if (existsSync(file)) l.words = { ...JSON.parse(readFileSync(file, "utf8")), ...l.words };
  }
  done.clear();
}

const current = new AsyncLocalStorage<string>();
export const language = () => current.getStore() ?? "en";
/** Everything inside `fn` speaks this language, also after waiting for something. */
export const inLanguage = <T>(code: string, fn: () => T): T => current.run(languages.has(code) ? code : "en", fn);
/** The best match for what a browser asks for, or an empty string. */
export function fromBrowser(accept = ""): string {
  const wanted = accept.slice(0, 500).split(",").map((x) => { const [code, q] = x.trim().split(";q="); return { code, q: q === undefined ? 1 : Number(q) || 0 }; }).sort((a, b) => b.q - a.q);
  for (const { code, q } of wanted) if (q > 0) for (const x of [code, code.split("-")[0].toLowerCase()]) if (languages.has(x)) return x;
  return "";
}

const words = (): Record<string, Entry> | undefined => { const l = language(); return l === "en" ? undefined : languages.get(l)!.words; };
const own = (w: Record<string, Entry>, key: string): string | undefined => { const e = Object.hasOwn(w, key) ? w[key] : undefined; return typeof e === "string" ? e || undefined : e?.other; };
const HOLE = /\{(\d+)\}/g;

/** tr("Save") or tr`Hello ${name}`. Texts without a translation stay English. */
export function tr(text: string | TemplateStringsArray, ...values: unknown[]): string {
  const w = words();
  if (typeof text === "string") return (w && own(w, text)) ?? text;
  if (w) {
    const found = own(w, text.reduce((a, s, i) => `${a}{${i - 1}}${s}`));
    if (found) return found.replace(HOLE, (_, i) => String(values[i] ?? ""));
  }
  return text.reduce((a, s, i) => a + String(values[i - 1]) + s);
}
/** Pairs of value and text, for lists to choose from. */
export const trPairs = <K>(list: readonly (readonly [K, string])[]) => list.map(([k, text]): [K, string] => [k, tr(text)]);
/** The word that fits the number. */
export function counted(n: number, one: string, many: string): string {
  const w = words();
  if (!w) return n === 1 ? one : many;
  const forms = Object.hasOwn(w, many) ? w[many] : undefined;
  if (typeof forms === "object") return forms[new Intl.PluralRules(language()).select(n)] || forms.other || many;
  return n === 1 ? own(w, one) ?? one : forms || many;
}

/* ---------- Texts inside html`…` ---------- */

const ATTRIBUTES = /(\s(?:aria-label|title|placeholder|alt|data-confirm)=")([^"]*)(")/g;
const INLINE = /^<\/?(?:a|b|strong|em|i|code|kbd|abbr|br|time|q|mark)(?=[\s>/])/;
const MARK = /\uE000(\d+)\uE001/g;
const letters = (s: string) => /\p{L}{2}|\p{L}\s*$/u.test(s.replace(MARK, "").replace(/&#?\w+;/g, ""));

/**
 * Goes through a template and hands every text to `use`, which returns the replacement. Holes are written as {0}, {1}…,
 * and links or bold text inside a sentence as <1>…</1>, so that a translation can put them anywhere.
 */
export function eachText(strings: readonly string[], use: (key: string) => string | undefined): string {
  const source = strings.reduce((a, s, i) => `${a}\uE000${i - 1}\uE001${s}`);
  const tokens = source.match(/<!--[\s\S]*?-->|<[!/?a-zA-Z](?:"[^"]*"|[^">])*>|[^<]+|</g) ?? [];
  const text = (raw: string, tags: string[]) => {
    const [, before, body, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(raw)!;
    if (!letters(body.replace(/<\/?\d+\/?>/g, " "))) return undefined;
    const numbers: string[] = [], key = body.replace(MARK, (_, n) => { if (!numbers.includes(n)) numbers.push(n); return `{${numbers.indexOf(n)}}`; }).replace(/\s+/g, " ");
    const found = use(key);
    // Whoever translates can't add markup of their own.
    return found === undefined ? undefined : before + found.replace(/&(?!#?\w+;)/g, "&amp;").replace(/<(?!\/?\d+\/?>)/g, "&lt;").replace(/"/g, "&quot;")
      .replace(HOLE, (_, n) => numbers[n] === undefined ? "" : `\uE000${numbers[n]}\uE001`).replace(/<(\/?\d+\/?)>/g, (_, n) => tags[tags.findIndex((_, i) => tagName(tags, i) === n)] ?? "") + after;
  };
  const attributes = (tag: string) => tag.replace(ATTRIBUTES, (all, a, v, z) => { const r = text(v, []); return r === undefined ? all : a + r + z; });
  /** Numbers for the tags of a sentence: opening ones count up, closing ones belong to the last one open. */
  const names = new WeakMap<string[], string[]>();
  function tagName(tags: string[], i: number): string {
    let list = names.get(tags);
    if (!list) {
      list = []; const open: number[] = []; let n = 0;
      for (const t of tags) list.push(/^<br/.test(t) ? `${++n}/` : t.startsWith("</") ? `/${open.pop() ?? 0}` : String((open.push(++n), n)));
      names.set(tags, list);
    }
    return list[i];
  }
  /** One run of text and inline tags between two blocks. */
  const sentence = (run: string[]): string => {
    const isTag = (t: string) => t.startsWith("<") && t.length > 1;
    let depth = 0, outside = false, balanced = true;
    for (const t of run) {
      if (!isTag(t)) { if (!depth && letters(t)) outside = true; }
      else if (t.startsWith("</")) { if (--depth < 0) { balanced = false; depth = 0; } } else if (!/^<br/.test(t)) depth++;
    }
    if (balanced && !depth && outside) {
      const tags = run.filter(isTag).map(attributes);
      let i = 0;
      return text(run.map((t) => isTag(t) ? `<${tagName(tags, i++)}>` : t).join(""), tags) ?? (() => { let k = 0; return run.map((t) => isTag(t) ? tags[k++] : t).join(""); })();
    }
    return run.map((t) => isTag(t) ? attributes(t) : text(t, []) ?? t).join("");
  };
  let out = "", run: string[] = [], quiet = "";
  const flush = () => { if (run.length) out += sentence(run); run = []; };
  for (const t of tokens) {
    if (quiet) { flush(); out += t; if (t.startsWith(`</${quiet}`)) quiet = ""; continue; }
    if (t.startsWith("<") && t.length > 1 && !INLINE.test(t)) { flush(); out += attributes(t); quiet = /^<(script|style|svg)\b/.exec(t)?.[1] ?? ""; }
    else run.push(t);
  }
  flush();
  return out;
}

export interface Template { strings: string[]; order: number[] }
/** The template in the current language, or undefined for English. */
export function translated(strings: TemplateStringsArray): Template | undefined {
  const code = language();
  if (code === "en") return undefined;
  let cache = done.get(code);
  if (!cache) done.set(code, cache = new WeakMap());
  let t = cache.get(strings);
  if (!t) {
    const w = languages.get(code)!.words, parts = eachText(strings, (key) => own(w, key)).split(/\uE000(\d+)\uE001/);
    cache.set(strings, t = { strings: parts.filter((_, i) => i % 2 === 0), order: parts.filter((_, i) => i % 2).map(Number) });
  }
  return t;
}
