/** Finds every text of the interface in the source code, so that missing translations are noticed. Only used by tools and tests. */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.ts";
import { eachText, languageFolder, ownLanguages, type Language } from "./i18n.ts";
import { scriptTexts } from "./routes/language.ts";

interface Found { kind: "string" | "template"; tag: string; before: string; parts: string[]; inHtml: boolean }
const CLOSES: Record<string, string> = { "{": "}", "(": ")", "[": "]" };

const plain = (s: string) => s.replace(/\\(.)/g, (_, c) => c === "n" ? "\n" : c);
/** Reads TypeScript just well enough to find strings and templates. */
export function literals(src: string): Found[] {
  const out: Found[] = [];
  let i = 0;
  const before = (at: number) => src.slice(Math.max(0, at - 60), at);
  function code(end: string, inHtml: boolean) {
    let prev = "";
    while (i < src.length) {
      const c = src[i];
      if (c === end) return;
      if (/\s/.test(c)) i++;
      else if (src.startsWith("//", i)) while (i < src.length && src[i] !== "\n") i++;
      else if (src.startsWith("/*", i)) i = src.indexOf("*/", i) + 2;
      else if (c === '"' || c === "'") {
        const from = i++;
        while (src[i] !== c) i += src[i] === "\\" ? 2 : 1;
        i++;
        out.push({ kind: "string", tag: "", before: before(from), parts: [plain(src.slice(from + 1, i - 1))], inHtml });
        prev = '"';
      } else if (c === "`") { template(/[\w$]*$/.exec(before(i))![0], inHtml); prev = "`"; }
      else if (c === "/" && (!/[\w$)\]"`]/.test(prev) || /\b(return|typeof|case)$/.test(before(i).trimEnd()))) {
        let set = false; i++;
        while (set || src[i] !== "/") { if (src[i] === "\\") i++; else if (src[i] === "[") set = true; else if (src[i] === "]") set = false; i++; }
        i++; prev = ")";
        while (/[a-z]/.test(src[i])) i++;
      } else if (CLOSES[c]) { i++; code(CLOSES[c], inHtml); i++; prev = c === "{" ? "}" : ")"; }
      else { prev = c; i++; }
    }
  }
  function template(tag: string, inHtml: boolean) {
    const t: Found = { kind: "template", tag, before: before(i), parts: [], inHtml };
    out.push(t);
    let from = ++i;
    while (src[i] !== "`") {
      if (src[i] === "\\") i += 2;
      else if (src.startsWith("${", i)) { t.parts.push(src.slice(from, i)); i += 2; code("}", inHtml || tag === "html"); from = ++i; }
      else i++;
    }
    t.parts.push(src.slice(from, i++));
  }
  code("", false);
  return out;
}

/** Written with capitals, but nothing to translate. */
const NAMES = new Set("NULL Ed25519 HEAD OPTIONS JWT RSA EC OKP Person Comment Quote ListItem BreadcrumbList InteractionCounter DiscussionForumPosting ImageGallery Article BlogPosting WebSite Edge Opera Firefox Chrome Safari Android Windows Mac ChromeOS Linux Discord Retry-After User-Agent Referrer-Policy WWW-Authenticate".split(" "));
/** Not part of the interface, or English on purpose: the command line, the description of the API, imports. */
const SKIP = /^(cli|agents|backup-files|errors|fetch|hooks|images|push|oidc|seed|make-backup|restore|reset-2fa|migrations|main|texts|i18n|html|smtp|markdown|highlight|db|config|release|release-key|cli-update|update-ways|files|links|mail|live|totp|old-passwords)\.ts$|^import\/|^routes\/api\.ts$/;
/** Texts that are put together from parts or live in the database from the start. */
const MORE = ["Guests", "Moderators", "Administrators", "Off topic or repeated posts", "Advertising", "Insults or harassment", "First words", "Wrote a first post", "Conversation starter", "Started 10 topics",
  "Problem solver", "Wrote a reply that solved a topic", "Expert", "Solved 25 topics", "Appreciated", "Received 50 reactions", "One year", "A member for a year",
  ...["pinned", "unpinned", "locked", "unlocked", "removed", "restored", "moved", "slow mode changed", "labelled"].map((x) => `Topic ${x}`), ...["pinned", "unpinned", "locked", "unlocked", "removed", "restored", "moved", "slow mode changed"].map((x) => `Topic ${x}.`),
  "Group joined", "Group left", "Group request declined", "Badge given", "Badge taken away", "Maintenance mode turned on", "Maintenance mode turned off", "Login service turned on", "Login service turned off", "Member banned", "removed", "kept", "Post restored."];
const isText = (s: string) => !NAMES.has(s) && !/^[A-Z][a-z]+-[A-Z]|^[A-Z]+\d*$|^M\d+[ .]|^[A-Z]{2}\d*$|^FROM |^Authorization,|^Denofy|robots|^OR |^Disallow|^User-agent/.test(s) && /^[A-Z“][^/<>=_]*\p{L}/u.test(s) && !/serif$/.test(s) && !/^(SELECT|INSERT|UPDATE|DELETE|WITH|GET|POST|PRAGMA|ORDER|AND|JOIN|EXISTS|Content-|Cache-|X-|Bearer|Set-Cookie|Mozilla)/.test(s);

/** All English texts of the interface, with the file they were first seen in. Words that depend on a number are in `counted`. */
export function allTexts(): { texts: Map<string, string>; counted: Map<string, string> } {
  const texts = new Map<string, string>(), counted = new Map<string, string>();
  const root = fileURLToPath(new URL("./", import.meta.url));
  for (const f of readdirSync(root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && f.name.endsWith(".ts"))) {
    const path = `${f.parentPath}/${f.name}`, name = relative(root, path);
    if (SKIP.test(name)) continue;
    const add = (t: string) => { if (!texts.has(t)) texts.set(t, name); };
    const src = readFileSync(path, "utf8");
    for (const x of literals(src)) {
      if (x.tag === "html") eachText(x.parts.map(plain), (key) => { if (!/^[\w-]+="|^\W*(\{\d+\}\W*)*$/.test(key)) add(key); return undefined; });
      else if (x.tag === "tr") add(x.parts.map(plain).reduce((a, s, i) => `${a}{${i - 1}}${s}`));
      else if (x.kind === "string" && (/\btr\($/.test(x.before) || isText(x.parts[0]))) add(x.parts[0]);
    }
    for (const m of src.matchAll(/\b(?:plural|counted)\((?:[^()"]|\([^()]*\)|"[^"]*"(?=\)))*?, "([^"]*)", "([^"]*)"\)/g)) counted.set(m[2], m[1]);
  }
  const folder = fileURLToPath(new URL("../themes/", import.meta.url));
  for (const id of readdirSync(folder)) { const t = JSON.parse(readFileSync(`${folder}${id}/theme.json`, "utf8")); for (const x of [t.name, t.description]) if (!texts.has(x)) texts.set(x, `themes/${id}`); }
  for (const t of MORE) if (!texts.has(t)) texts.set(t, "src/texts.ts");
  for (const t of scriptTexts) if (!texts.has(t)) texts.set(t, "public/app.js");
  return { texts, counted };
}

type Words = Language["words"];
const fileOf = (code: string) => existsSync(`${ownLanguages}${code}.json`) ? `${ownLanguages}${code}.json` : `${languageFolder}${code}.json`;
const read = (code: string): { name: string; words: Words } => JSON.parse(readFileSync(fileOf(code), "utf8"));
const forms = (code: string) => new Intl.PluralRules(code).resolvedOptions().pluralCategories;
const marks = (s: string) => (s.match(/\{\d+\}|<\/?\d+\/?>/g) ?? []).sort().join(" ");
/** What is missing, no longer used, or broken in a language file. */
export function review(code: string): { missing: string[]; unused: string[]; broken: string[] } {
  const { words } = read(code), { texts, counted } = allTexts(), missing: string[] = [], broken: string[] = [];
  for (const t of texts.keys()) {
    const x = Object.hasOwn(words, t) ? words[t] : "";
    if (!x) missing.push(t);
    else if (typeof x !== "string" || marks(x) !== marks(t)) broken.push(t);
  }
  for (const many of counted.keys()) {
    const x = Object.hasOwn(words, many) ? words[many] : "";
    if (!x || (typeof x === "object" && forms(code).some((f) => !x[f]))) missing.push(many);
    else if (typeof x === "string") broken.push(many);
  }
  return { missing, broken, unused: Object.keys(words).filter((k) => !texts.has(k) && !counted.has(k)) };
}
/** Creates or updates a language file: new texts are added empty, unused ones are removed, translations stay. */
export function prepare(code: string, name = ""): string {
  const old = existsSync(fileOf(code)) ? read(code) : { name: name || code, words: {} as Words }, { texts, counted } = allTexts(), words: Words = {};
  for (const t of texts.keys()) words[t] = Object.hasOwn(old.words, t) ? old.words[t] : "";
  for (const many of counted.keys()) { const x = Object.hasOwn(old.words, many) ? old.words[many] : {}; words[many] = Object.fromEntries(forms(code).map((f) => [f, typeof x === "object" ? x[f] ?? "" : ""])); }
  if (existsSync(config.ownDir)) mkdirSync(ownLanguages, { recursive: true });
  const file = `${existsSync(config.ownDir) ? ownLanguages : languageFolder}${code}.json`;
  writeFileSync(file, JSON.stringify({ name: name || old.name, words }, null, 1) + "\n");
  return file;
}
