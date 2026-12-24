/** Choosing a language, and the words for the script in the browser. */
import { readFileSync } from "node:fs";
import { get, notFound, post, safePath } from "../http.ts";
import { db } from "../db.ts";
import { languages } from "../i18n.ts";

const SCRIPTS = ["app", "card", "rich", "suggest"];
/** Every text the scripts in the browser ask for. */
export const scriptTexts = [...new Set([...SCRIPTS.map((f) => readFileSync(new URL(`../../public/${f}.js`, import.meta.url), "utf8")).join("\n").matchAll(/\btr\("((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`) as string))];

get("/words/:file", (c) => {
  const l = languages.get(c.params.file.replace(/\.js$/, ""));
  if (!l || !c.params.file.endsWith(".js")) throw notFound();
  const words = Object.fromEntries(scriptTexts.filter((t) => typeof l.words[t] === "string").map((t) => [t, l.words[t]]));
  return { status: 200, headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "public, max-age=300" }, body: `window.words = ${JSON.stringify(words)};\n` };
});
post("/language", async (c) => {
  const f = await c.form(), code = f.str("language", 10);
  if (languages.has(code)) {
    if (c.user) db.run("UPDATE users SET language = ? WHERE id = ?", code, c.user.id);
    else c.setCookie("lang", code, 365 * 86400);
  }
  return c.redirect(safePath(f.str("back", 1000)));
});
