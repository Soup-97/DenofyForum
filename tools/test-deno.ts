/** Runs the tests on Deno, each file in its own process as Node.js does: every file has its own database and settings. */
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";

const files = readdirSync("tests").filter((f) => f.endsWith(".test.ts")).sort(), rights = ["net", "read", "write", "env", "run", "sys=hostname,ca"].map((r) => `--allow-${r}`);
let failed = 0;
async function next(): Promise<void> {
  const file = files.shift();
  if (!file) return;
  const ok = await new Promise<boolean>((done) => {
    let text = "";
    const p = spawn(process.execPath, ["test", "--no-check", "--no-lock", ...rights, `tests/${file}`], { env: { ...process.env, NO_COLOR: "1" } });
    p.stdout.on("data", (d) => (text += d)); p.stderr.on("data", (d) => (text += d));
    p.on("close", (code) => { console.log(code === 0 ? `ok      ${file}  ${/\d+ passed/.exec(text)?.[0] ?? ""}` : `${text}\nFAILED  ${file}`); done(code === 0); });
  });
  if (!ok) failed++;
  return next();
}
await Promise.all([next(), next(), next(), next()]);
if (failed) { console.error(`${failed} files failed`); process.exit(1); }
