/**
 * Just enough of systemctl and journalctl to try install.sh and the updater without systemd, in a folder of its own.
 * Reads the real unit files, starts the forum as the user named there, and restarts it after a crash like Restart=on-failure.
 */
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const base = process.env.STUB!, [tool, ...args] = process.argv.slice(2);
const LOG = join(base, "journal"), STATE = join(base, "state.json");
const unit = (name: string) => readFileSync(join(base, "etc/systemd/system", name), "utf8");
const all = (text: string, key: string) => [...text.matchAll(new RegExp(`^${key}=(.*)$`, "gm"))].map((m) => m[1]);
const state = (): { pid: number; active: string; restarts: number } => { try { return JSON.parse(readFileSync(STATE, "utf8")); } catch { return { pid: 0, active: "inactive", restarts: 0 }; } };
const save = (x: object) => writeFileSync(STATE, JSON.stringify({ ...state(), ...x }));
const alive = (pid: number) => { try { process.kill(pid, 0); return pid > 0; } catch { return false; } };
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

if (tool === "journalctl") {
  if (existsSync(LOG)) console.log(readFileSync(LOG, "utf8").trim().split("\n").slice(-Number(args[args.indexOf("-n") + 1] || 200)).join("\n"));
} else if (tool === "supervise") {
  const text = unit("denofy.service"), env: Record<string, string> = {};
  const { readEnv } = await import("../server/common.ts");
  for (const e of all(text, "Environment")) for (const x of e.split(" ")) { const i = x.indexOf("="); env[x.slice(0, i)] = x.slice(i + 1); }
  for (const f of all(text, "EnvironmentFile")) Object.assign(env, readEnv(f));
  const [bin, ...rest] = all(text, "ExecStart")[0].split(" "), root = process.getuid!() === 0;
  save({ pid: process.pid, active: "active", restarts: 0 });
  let child: ReturnType<typeof spawn> | undefined, stopping = false;
  process.on("SIGTERM", () => { stopping = true; child?.kill("SIGTERM"); });
  for (let n = 0; !stopping; ) {
    const out = openSync(LOG, "a");
    const code = await new Promise((ok) => { child = spawn(bin, rest, { cwd: all(text, "WorkingDirectory")[0], env: { PATH: process.env.PATH!, ...env }, stdio: ["ignore", out, out], ...(root ? { uid: Number(process.env.STUB_UID), gid: Number(process.env.STUB_GID) } : {}) }); child.on("close", ok).on("error", (e) => { appendFileSync(LOG, `${e}\n`); ok(203); }); });
    if (stopping || code === 0) break;
    if (++n >= 5) { save({ active: "failed", restarts: n }); process.exit(0); }
    save({ restarts: n });
    await sleep(100);
  }
  save({ active: "inactive", pid: 0 });
  process.exit(0);
} else {
  const [what, name] = args;
  appendFileSync(join(base, "systemctl.log"), `${args.join(" ")}\n`);
  if (name?.startsWith("denofy.service")) args[1] = "denofy";
  const stop = async () => { const s = state(); if (alive(s.pid)) { process.kill(s.pid, "SIGTERM"); while (alive(s.pid)) await sleep(50); } save({ active: "inactive", pid: 0 }); };
  const start = async () => {
    if (alive(state().pid)) return;
    rmSync(STATE, { force: true });
    spawn(process.execPath, ["--disable-warning=ExperimentalWarning", import.meta.filename, "supervise"], { detached: true, stdio: "ignore" }).unref();
    while (state().active === "inactive") await sleep(20);
  };
  if (name === "denofy" || (what === "disable" && args.includes("denofy"))) {
    if (what === "stop" || what === "restart" || what === "disable") await stop();
    if (what === "start" || what === "restart") await start();
    if (what === "show") { const s = state(); console.log(`ActiveState=${s.active}\nNRestarts=${s.restarts}`); }
  }
  process.exit(0);
}
