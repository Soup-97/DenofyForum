/**
 * The updater. Runs as root: from the service that install.sh sets up, or as "denofy update".
 *
 * The forum can only leave a file saying that somebody asked. Nothing in it is read: this program finds the newest release itself,
 * and installs it only with a valid signature and only if it is newer. Root never opens a file in a folder the forum can write to.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, chownSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmdirSync, rmSync, statfsSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { basename, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { config } from "../src/config.ts";
import { download } from "../src/fetch.ts";
import { RELEASE_KEYS } from "../src/release-key.ts";
import { checkArchive, compare, isVersion, newest, readArchive, Refusal, RELEASES_URL, unpack, type Manifest } from "../src/release.ts";
import { REASONS, STEPS, type Reason, type Step } from "../src/update-texts.ts";
import { appFolder, asForum, forumEnv, readInstall } from "./common.ts";

const { values: o } = parseArgs({ options: { yes: { type: "boolean" }, check: { type: "boolean" }, service: { type: "boolean" }, app: { type: "string" }, staged: { type: "string" }, node: { type: "string" } } });
const KEEP = 3, MB = 1_000_000;
process.umask(0o022);
const app = o.app ?? appFolder(), i = readInstall(app), root = process.getuid?.() === 0;
if (!root && process.getuid?.() !== i.uid) { console.error("Only root can replace the program: sudo denofy update"); process.exit(1); }
const env = forumEnv(i), releases = join(app, "releases"), link = join(app, "current"), PENDING = join(app, "update-pending.json"), LOCK = join(app, "update.lock"), RESERVE = join(i.shared, "reserve");
const base = (env.RELEASES_URL || RELEASES_URL).replace(/\/+$/, ""), keys = env.RELEASE_KEY ? [env.RELEASE_KEY] : RELEASE_KEYS;
config.privateNetwork = env.PRIVATE_NETWORK === "1";

/* ---------- What the administration sees. The folder belongs to root, the forum can only read it. ---------- */

interface Status { state: "running" | "done" | "newest" | "failed"; step?: Step; from: string; to: string; at: number; ended?: number; reason?: Reason; backup?: string }
const LOG = join(i.shared, "log");
const readable = (file: string) => { chmodSync(file, 0o640); if (root) chownSync(file, 0, i.gid); };
function say(text: string) {
  console.log(text);
  if (!noted) return;
  try { const fresh = !existsSync(LOG); appendFileSync(LOG, `${new Date().toISOString().slice(0, 19)}  ${text.replaceAll("\n", "\n    ")}\n`); if (fresh) readable(LOG); } catch { /* a full disk must not stop the way back */ }
}
const version = (folder: string): string => { const v = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")).version; if (!isVersion(v)) throw new Error(`${folder} has no version.`); return v; };
/** On the command line, nothing is noted before somebody has agreed. */
let noted = !!o.service || !!o.staged;
const begin = () => { noted = true; if (existsSync(LOG)) renameSync(LOG, `${LOG}.old`); };
let status: Status = { state: "running", from: version(link), to: "", at: Date.now() };
function tell(x: Partial<Status>) {
  status = { ...status, ...x };
  if (x.step) say(`${STEPS[x.step]} …`);
  if (!noted) return;
  const file = join(i.shared, "status.json");
  try { writeFileSync(`${file}.new`, JSON.stringify(status)); readable(`${file}.new`); renameSync(`${file}.new`, file); } catch (e) { console.error(`The result can't be stored: ${(e as Error).message}`); }
}

/* ---------- Small helpers ---------- */

/** The folder of the request belongs to the forum. Unlinking doesn't follow links, and whatever else lies there is moved away unread. */
function takeRequest(): boolean {
  const file = join(i.shared, "inbox", "request");
  try { lstatSync(file); } catch { return false; }
  try { unlinkSync(file); } catch { try { rmdirSync(file); } catch { renameSync(file, join(i.shared, `not-a-request-${Date.now()}`)); } }
  return true;
}
function lock() {
  for (let left = 2; left; left--) {
    try { return writeFileSync(LOCK, String(process.pid), { flag: "wx" }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") { rmSync(LOCK, { force: true }); throw e; } }
    const pid = Number(readFileSync(LOCK, "utf8"));
    try { if (pid && readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("update.ts")) break; } catch { /* that one is gone */ }
    rmSync(LOCK, { force: true });
  }
  throw new Error("An update is running already.");
}
const systemctl = (...args: string[]) => { const r = spawnSync("systemctl", args, { encoding: "utf8" }); return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() }; };
/** In one step, so there is always a program to start. */
function point(at: string, target: string) { rmSync(`${at}.new`, { force: true }); symlinkSync(target, `${at}.new`); renameSync(`${at}.new`, at); }
const free = (dir: string) => { const s = statfsSync(dir); return s.bavail * s.bsize; };
const nodeVersion = (bin: string): string => { const v = spawnSync(bin, ["--version"], { encoding: "utf8" }).stdout?.trim().slice(1) ?? ""; return isVersion(v) ? v : "0.0.0"; };
const get = async (address: string, more = {}) => {
  let r;
  try { r = await download(address, more); } catch (e) { throw new Refusal("network", `${address}: ${(e as Error).message || (e as { code?: string }).code}`); }
  if (r.status === 404 && address.includes("/latest/")) throw new Refusal("none");
  if (r.status !== 200) throw new Refusal("network", `${address} answers with ${r.status}`);
  return r.body;
};
interface Side { step: number; size: number; free: number; port: number; host: string }
async function side(release = link): Promise<Side> {
  const r = await asForum(i, [join(release, "server/forum-side.ts")], { minutes: 10 });
  try { return JSON.parse(r.out.trim().split("\n").at(-1)!); } catch { throw new Error(`The database can't be read: ${r.out.slice(-2000)}`); }
}

/** Waits until the forum answers. A large database may need minutes for its changes, a crash is noticed at once. */
async function healthy(s: { size: number; port: number; host: string }): Promise<boolean> {
  const until = Date.now() + Math.min(30, 3 + s.size / (100 * MB)) * 60_000, host = ["0.0.0.0", "::", ""].includes(s.host) ? "127.0.0.1" : s.host;
  const answers = () => new Promise<boolean>((ok) => { const q = request({ host, port: s.port, path: "/health", timeout: 5000 }, (r) => { r.resume(); ok(r.statusCode === 200); }).on("error", () => ok(false)).on("timeout", () => q.destroy()); q.end(); });
  for (let good = 0; Date.now() < until; await wait(1000)) {
    const state = Object.fromEntries(systemctl("show", i.service, "-p", "ActiveState", "-p", "NRestarts").out.split("\n").map((l) => l.split("=")));
    // An extension that stops the forum is switched off with the next start, so one or two restarts are fine.
    if (["failed", "inactive"].includes(state.ActiveState) || Number(state.NRestarts) > 3) return false;
    if (!await answers()) good = 0;
    else if (++good === 3) return true;
  }
  return false;
}
function start() { systemctl("reset-failed", i.service); const r = systemctl("start", i.service); if (!r.ok) say(r.out); }
const lastWords = () => spawnSync("journalctl", ["-u", i.service, "-n", "30", "-o", "cat", "--no-pager"], { encoding: "utf8" }).stdout ?? "";

/* ---------- Getting a release ---------- */

/** Which Node.js the new version uses, as a link. One that install.sh fetched is renewed with releases, that of the system is left alone while it is new enough. */
async function chooseNode(m: Manifest): Promise<string> {
  const now = readlinkSync(join(link, "node")), has = nodeVersion(join(link, "node/bin/node")), fits = compare(has, m.minNode) >= 0, own = basename(now) !== "system";
  if (fits && !(own && m.node && compare(m.node.version, has) > 0)) return now;
  const kind = `linux-${process.arch}` as "linux-x64", hash = m.node?.[kind];
  if (!m.node || !hash || compare(m.node.version, m.minNode) < 0) { if (fits) return now; throw new Refusal("node", `${has}, needed is ${m.minNode}`); }
  const name = `node-v${m.node.version}-${kind}`, to = join(app, "node", `v${m.node.version}`), target = `../../node/v${m.node.version}`;
  if (nodeVersion(join(to, "bin/node")) === m.node.version) return target;
  if (free(app) < 350 * MB) throw new Refusal("space", app);
  say(`Downloading Node.js ${m.node.version} …`);
  const temp = join(app, "node", `.new-${process.pid}`), data = await get(`${env.NODE_MIRROR || "https://nodejs.org/dist"}/v${m.node.version}/${name}.tar.gz`, { max: 200 * MB, minutes: 15 });
  checkArchive({ sha256: hash }, data);
  mkdirSync(temp, { mode: 0o755 });
  try {
    writeFileSync(`${temp}.tar.gz`, data);
    const r = spawnSync("tar", ["-xzf", `${temp}.tar.gz`, "-C", temp, "--no-same-owner", "--strip-components=1", `${name}/bin/node`, `${name}/LICENSE`], { encoding: "utf8" });
    if (r.status !== 0) throw new Refusal("archive", r.stderr);
    if (nodeVersion(join(temp, "bin/node")) !== m.node.version) { if (fits) { say("It doesn't run here. The one in use stays."); return now; } throw new Refusal("node", "the downloaded one doesn't run here"); }
    rmSync(to, { recursive: true, force: true });
    renameSync(temp, to);
    spawnSync("restorecon", ["-R", to]);
  } finally { rmSync(temp, { recursive: true, force: true }); rmSync(`${temp}.tar.gz`, { force: true }); }
  return target;
}
/** Downloads, checks and unpacks a release. Returns the name of its folder. */
async function fetchRelease(m: Manifest): Promise<string> {
  tell({ step: "downloading" });
  if (free(app) < m.size + 1.5 * m.unpacked + 50 * MB) throw new Refusal("space", app);
  const archive = await get(`${base}/download/v${m.version}/${m.file}`, { max: m.size, minutes: 15 });
  tell({ step: "checking" });
  checkArchive(m, archive);
  const temp = join(releases, `.new-${m.version}`), name = m.version;
  rmSync(temp, { recursive: true, force: true });
  unpack(readArchive(archive, `denofy-${m.version}`, m.unpacked), temp);
  if (version(temp) !== m.version || ["src/main.ts", "server/update.ts", "server/forum-side.ts"].some((f) => !existsSync(join(temp, f)))) throw new Refusal("archive", "not a complete forum");
  symlinkSync(await chooseNode(m), join(temp, "node"));
  return place(temp, name);
}
function place(temp: string, name: string): string {
  if (basename(readlinkSync(link)) === name) throw new Error(`${name} is in use.`);
  rmSync(join(releases, name), { recursive: true, force: true });
  renameSync(temp, join(releases, name));
  spawnSync("restorecon", ["-R", join(releases, name)]);
  return name;
}

/* ---------- Replacing the program ---------- */

/** Written down before the forum stops, so that the way back is known even after a power cut. */
interface Pending { from: string; to: string; step: number; backup: string; status: Status; port: number; host: string; size: number }
const remember = (p: Pending) => { writeFileSync(`${PENDING}.new`, JSON.stringify(p)); renameSync(`${PENDING}.new`, PENDING); };

async function undo(p: Pending, why: Reason, detail: string): Promise<never> {
  rmSync(RESERVE, { force: true });
  tell({ step: "undoing" });
  systemctl("stop", i.service);
  if (basename(readlinkSync(link)) !== p.from) point(link, `releases/${p.from}`);
  let lost = "";
  try {
    const now = await side();
    if (p.backup && now.step !== p.step) {
      const r = await asForum(i, [join(link, "src/restore.ts"), p.backup, "--fresh"], { env: backupEnv(p.backup), minutes: 60 });
      say(r.out.trim());
      if (r.code) lost = `The backup ${p.backup} could not be restored.`;
    }
  } catch (e) { lost = (e as Error).message; }
  start();
  const back = !lost && await healthy(p);
  rmSync(PENDING, { force: true });
  if (p.to !== p.from) rmSync(join(releases, p.to), { recursive: true, force: true });
  throw new Refusal(back ? why : "down", [detail, lost].filter(Boolean).join("\n"));
}
const backupEnv = (path: string) => ({ BACKUP_DIR: join(path, "..") });

async function replace(name: string) {
  tell({ step: "trial" });
  const drop = () => rmSync(join(releases, name), { recursive: true, force: true }), folder = join(releases, name);
  const trial = await asForum(i, [join(folder, "server/trial.ts")], { node: join(folder, "node/bin/node"), minutes: 2, env: { FORUM_DB: ":memory:", FILES_DIR: "/tmp", BACKUP_DIR: "off", SAFE_MODE: "1" } });
  if (trial.code) { drop(); throw new Refusal("trial", trial.out.slice(-3000)); }
  const now = await side();
  // A backup, another copy that the new version makes before it changes something, and room for the change itself
  if (now.free < 3 * now.size + 50 * MB) { drop(); throw new Refusal("space", `The database needs ${Math.ceil((3 * now.size) / MB) + 50} MB for the backup and the change.`); }

  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(s, () => say("Please wait, stopping now would leave the forum half updated."));
  const p: Pending = { ...now, from: basename(readlinkSync(link)), to: name, backup: "", status };
  try { remember(p); writeFileSync(RESERVE, Buffer.alloc(32 * MB)); } // room for the way back, if something fills the disk meanwhile
  catch (e) { rmSync(PENDING, { force: true }); drop(); throw e; }
  tell({ step: "backup" });
  try { await swap(p); } catch (e) { if (e instanceof Refusal) throw e; await undo(p, spaceOr(e, "other"), (e as Error).stack ?? ""); } // for example a full disk
  rmSync(PENDING, { force: true });
  tidy(p.from);
}
async function swap(p: Pending) {
  systemctl("stop", i.service);
  // Only now, so that nothing written in the meantime can get lost
  if (p.step) {
    const off = env.BACKUP_DIR === "off", r = await asForum(i, [join(link, "src/make-backup.ts"), "before-update"], { minutes: 60, env: off ? { BACKUP_DIR: join(env.FORUM_DB ?? "", "../backups") } : {} });
    p.backup = r.code ? "" : /^Saved and checked: (\/.+)$/m.exec(r.out)?.[1] ?? "";
    if (!p.backup) await undo(p, "backup", r.out.slice(-3000));
    say(`Backup: ${p.backup}`);
    remember(p); tell({ backup: p.backup });
  }
  tell({ step: "starting" });
  point(link, `releases/${p.to}`);
  start();
  if (!await healthy(p)) await undo(p, "start", lastWords());
}
/** Keeps the last versions, to go back by hand, and only the Node.js they use. */
function tidy(before: string) {
  const used = [basename(readlinkSync(link)), before], all = readdirSync(releases).filter((d) => !d.startsWith(".")).sort((a, b) => lstatSync(join(releases, b)).mtimeMs - lstatSync(join(releases, a)).mtimeMs);
  const keep = new Set([...used, ...all.filter((d) => !used.includes(d))].slice(0, Math.max(KEEP, new Set(used).size)));
  for (const d of all) if (!keep.has(d)) rmSync(join(releases, d), { recursive: true, force: true });
  const nodes = new Set([...keep].flatMap((d) => { try { return [basename(readlinkSync(join(releases, d, "node")))]; } catch { return []; } }));
  if (existsSync(join(app, "node"))) for (const d of readdirSync(join(app, "node"))) if (!nodes.has(d)) rmSync(join(app, "node", d), { recursive: true, force: true });
}
/** After a power cut or a restart in the middle. */
async function recover() {
  const p: Pending = JSON.parse(readFileSync(PENDING, "utf8"));
  status = p.status;
  say("An update was interrupted. Checking what is there …");
  if (basename(readlinkSync(link)) === p.to && p.backup && (start(), await healthy(p))) { rmSync(PENDING, { force: true }); return tell({ state: "done", ended: Date.now(), to: version(link), backup: p.backup }); }
  await undo(p, "interrupted", "");
}

/* ---------- Start ---------- */

async function sure(question: string): Promise<boolean> {
  if (o.yes || o.service) return true;
  if (!process.stdin.isTTY) { console.log("Add --yes to confirm."); return false; }
  const line = createInterface({ input: process.stdin, output: process.stdout }), a = await line.question(`${question} [y/N] `);
  line.close();
  return /^y(es)?$/i.test(a.trim());
}
async function main() {
  if (o.staged) {
    // A folder on this server, copied by install.sh. The administrator vouches for it.
    const to = version(o.staged);
    if (compare(to, status.from) < 0) throw new Refusal("older", `${to} instead of ${status.from}`);
    symlinkSync(o.node ? `../../node/${o.node}` : readlinkSync(join(link, "node")), join(o.staged, "node"));
    tell({ to });
    await replace(place(o.staged, `${to}-local-${new Date().toISOString().slice(0, 19).replace(/\D/g, "")}`));
    return tell({ state: "done", ended: Date.now() });
  }
  tell({ step: "looking" });
  const m = await newest(base, keys, get);
  if (compare(m.version, status.from) <= 0) { say(`Denofy ${status.from} is the newest version.`); return tell({ state: "newest", ended: Date.now(), to: status.from }); }
  tell({ to: m.version });
  console.log(`\nDenofy ${m.version} from ${m.date}${m.security ? ", with security fixes" : ""}. Installed is ${status.from}.\n${m.notes.map((n) => `\n${n.title}\n${n.items.map((x) => `  - ${x}`).join("\n")}\n`).join("")}`);
  if (o.check || !await sure("Install it? The forum is gone for about a minute.")) return;
  if (!noted) begin();
  await replace(await fetchRelease(m));
  say(`Denofy ${m.version} is running.`);
  tell({ state: "done", ended: Date.now() });
}

const asked = takeRequest();
if (o.service && !asked && !existsSync(PENDING)) process.exit(0); // at every start of the server
const spaceOr = (e: unknown, code: Reason): Reason => (e as NodeJS.ErrnoException)?.code === "ENOSPC" ? "space" : code;
try { lock(); } catch (e) {
  const reason = spaceOr(e, "other");
  console.error(reason === "space" ? REASONS.space : (e as Error).message);
  if (reason === "space") tell({ state: "failed", ended: Date.now(), reason });
  process.exit(1);
}
try {
  if (noted) begin();
  if (existsSync(PENDING)) { if (!noted) begin(); await recover(); }
  if (!o.service || asked) { status = { state: "running", from: version(link), to: "", at: Date.now() }; await main(); }
} catch (e) {
  const known = e instanceof Refusal ? e : new Refusal(spaceOr(e, "other"), e instanceof Error ? e.stack : String(e));
  say(REASONS[known.code]);
  if (known.detail) say(known.detail);
  for (const d of readdirSync(releases)) if (d.startsWith(".new-")) rmSync(join(releases, d), { recursive: true, force: true });
  tell({ state: "failed", ended: Date.now(), reason: known.code });
  process.exitCode = 1;
} finally {
  takeRequest(); // whatever was asked meanwhile
  rmSync(RESERVE, { force: true });
  rmSync(LOCK, { force: true });
}
process.exit();
