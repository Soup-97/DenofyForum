/** Colours for code: comments, strings, numbers and keywords. Not a parser, and never wrong in a harmful way: all text is escaped. */
import { esc } from "./html.ts";

const C_WORDS = "abstract as async await auto bool break case catch char class const continue default defer delete do double else enum export extends extern false final finally float fn for from func function go goto guard if impl implements import in instanceof int interface internal is let long loop match mod mut namespace new nil null nullptr of operator override package private protected pub public readonly record ref return self short signed sizeof static string struct super switch template this throw throws trait true try type typedef typename typeof undefined union unsafe unsigned use using val var virtual void volatile when where while with yield";
const WORDS: Record<string, string> = {
  c: C_WORDS,
  py: "False None True and as assert async await break case class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return self try while with yield",
  sh: "case do done elif else esac exit export fi for function if in local return set then unset until while",
  rb: "alias and begin break case class def do else elsif end ensure false for if in module next nil not or raise redo rescue retry return self super then true unless until when while yield end local function repeat",
  sql: "add all alter and as asc begin between by case check column commit create default delete desc distinct drop else end exists foreign from full group having if in index inner insert into is join key left like limit not null offset on or order outer primary references returning right rollback select set table then union unique update values view when where with",
  data: "true false null yes no on off",
};
const FAMILY: Record<string, string> = {};
for (const [family, names] of Object.entries({
  c: "js javascript jsx mjs ts typescript tsx c h cpp c++ cc hpp cs c# csharp java kotlin kt go golang rust rs swift php scala dart arduino ino glsl zig css scss less",
  py: "py python gd gdscript", sh: "sh bash zsh shell console dockerfile make makefile powershell ps1", rb: "rb ruby lua", sql: "sql sqlite postgres mysql",
  data: "json json5 jsonc yaml yml toml ini conf env", html: "html xml svg vue",
})) for (const n of names.split(" ")) FAMILY[n] = family;

const STRING = String.raw`"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?`;
const COMMENT: Record<string, string> = {
  c: String.raw`\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)`, py: String.raw`#[^\n]*|"""[\s\S]*?(?:"""|$)`, sh: String.raw`(?<![\w$\{])#[^\n]*`,
  rb: String.raw`#[^\n]*|--[^\n]*`, sql: String.raw`--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)`, data: String.raw`(?<!\S)[#;][^\n]*|\/\/[^\n]*`,
};
const cache = new Map<string, RegExp>();
function pattern(f: string): RegExp {
  let re = cache.get(f);
  if (!re) {
    re = f === "html" ? /(<!--[\s\S]*?(?:-->|$))|("[^"<>\n]*"|'[^'<>\n]*')|(\b\B)|(<\/?[\w:-]+|\/?>)/g
      : new RegExp(`(${COMMENT[f]})|(${STRING}${f === "c" ? "|`(?:[^`\\\\]|\\\\.)*`?" : ""})|((?<![\\w.#])\\d[\\w.]*)|((?<![\\w$.-])(?:${WORDS[f].split(" ").join("|")})(?![\\w-]))`, f === "sql" ? "gi" : "g");
    cache.set(f, re);
  }
  return re;
}
const CLASS = ["", "c", "s", "n", "k"];

export function highlight(code: string, lang: string): string {
  const family = FAMILY[lang.toLowerCase()];
  if (!family) return esc(code);
  let out = "", last = 0;
  for (const m of code.matchAll(pattern(family))) {
    if (!m[0]) continue;
    const kind = m.findIndex((g, i) => i > 0 && g !== undefined);
    out += esc(code.slice(last, m.index)) + `<span class="h-${CLASS[kind]}">${esc(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  return out + esc(code.slice(last));
}
