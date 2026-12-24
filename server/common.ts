/** What install.sh has set up, for the programs that run as root. */
import { spawn } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

export interface Install { app: string; env: string; shared: string; service: string; uid: number; gid: number }
/** Usually /opt/denofy, from its folder releases/1.2.3/server. */
export const appFolder = (): string => realpathSync(join(import.meta.dirname, "../../.."));
export function readInstall(app: string): Install {
  let x: Install;
  try { x = JSON.parse(readFileSync(join(app, "install.json"), "utf8")); } catch { throw new Error(`${app}/install.json is missing or damaged. Run install.sh again, it repairs that.`); }
  if (!Number.isInteger(x.uid) || !Number.isInteger(x.gid) || [x.env, x.shared, x.service].some((s) => typeof s !== "string" || !s)) throw new Error(`${app}/install.json is damaged. Run install.sh again, it repairs that.`);
  return { ...x, app };
}
/** Reads the settings the way systemd does. */
export function readEnv(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^\s*([A-Za-z_]\w*)=(.*)$/.exec(line);
    if (!m) continue;
    const v = m[2].trim(), q = /^(["'])([\s\S]*)\1$/.exec(v);
    out[m[1]] = !q ? v.replace(/\\(.)/g, "$1") : q[1] === "'" ? q[2] : q[2].replace(/\\(["\\$`])/g, "$1");
  }
  return out;
}
export const forumEnv = (i: Install): Record<string, string> => ({ PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8", FORUM_OWN: join(i.app, "own"), UPDATE_DIR: i.shared, ...readEnv(i.env) });

export interface Result { code: number; out: string }
/**
 * Runs a program of the forum as the user of the forum, never as root: whatever it reads and writes belongs to that user, who could have put anything there.
 * Without `show`, the output comes back.
 */
export function asForum(i: Install, args: string[], o: { env?: Record<string, string>; node?: string; show?: boolean; minutes?: number } = {}): Promise<Result> {
  const root = process.getuid?.() === 0;
  return new Promise((ok) => {
    let out = "";
    const p = spawn(o.node ?? process.execPath, ["--disable-warning=ExperimentalWarning", ...args], {
      ...(root ? { uid: i.uid, gid: i.gid } : {}), cwd: o.show ? undefined : i.app, env: { ...forumEnv(i), ...o.env }, stdio: o.show ? "inherit" : ["ignore", "pipe", "pipe"],
      ...(o.minutes ? { timeout: o.minutes * 60_000, killSignal: "SIGKILL" as const } : {}),
    });
    const add = (d: Buffer) => { if (out.length < 100_000) out += d; };
    p.stdout?.on("data", add); p.stderr?.on("data", add);
    p.on("error", (e) => ok({ code: 1, out: out + e.message }));
    p.on("close", (code) => ok({ code: code ?? 1, out }));
  });
}
