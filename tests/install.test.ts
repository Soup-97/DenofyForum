import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as tcp, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { build, newKeys, ROOT, sign } from "../tools/release.ts";
import { VERSION } from "../src/config.ts";
import { Browser, usePort } from "./browser.ts";

/**
 * install.sh and the updater from beginning to end, in a folder of its own and with a stand-in for systemd (systemd-stub.ts).
 * As root, the forum runs as the user nobody, otherwise as whoever runs the tests. tests/server.sh does the same with a real systemd, on a machine that can be thrown away.
 */
const skip = "Deno" in globalThis || process.platform !== "linux" ? "install.sh uses Node.js on Linux" : false;
const root = !skip && process.getuid?.() === 0, base = mkdtempSync(join(tmpdir(), "denofy-install-")), P = join(base, "root"), site = join(base, "site"), PW = "a-long-test-password";
const { pem, key } = newKeys(), [a, b, c] = VERSION.split(".").map(Number), v = (n: number) => `${a}.${b}.${c + n}`;
const app = join(P, "opt/denofy"), shared = join(P, "var/lib/denofy-update"), data = join(P, "var/lib/denofy"), envFile = join(P, "etc/denofy.env");
const [uid, gid] = root || skip ? [65534, 65534] : [process.getuid?.() ?? 0, process.getgid?.() ?? 0];
let web: Server, port = 0, env: Record<string, string> = {}, folder = "";
const run = (cmd: string, args: string[], more = {}) => new Promise<{ code: number; out: string }>((ok) => {
  const p = spawn(cmd, args, { env: { ...env, ...more }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d));
  p.on("close", (code) => ok({ code: code ?? 1, out }));
});
/** The installer creates the first account from these. */
let account: Record<string, string> = {};
const install = (...args: string[]) => run("sh", [join(folder, "install.sh"), "--prefix", P, "--user", spawnSync("id", ["-un", String(uid)], { encoding: "utf8" }).stdout.trim(), "--yes", ...args], account);
const denofy = (...args: string[]) => run(join(P, "usr/local/bin/denofy"), args);
/** What the path unit does once the request is there. */
const service = () => { const [bin, ...rest] = /^ExecStart=(.*)$/m.exec(readFileSync(join(P, "etc/systemd/system/denofy-update.service"), "utf8"))![1].split(" "); return run(bin, rest); };
const status = () => JSON.parse(readFileSync(join(shared, "status.json"), "utf8"));
const current = () => JSON.parse(readFileSync(join(app, "current/package.json"), "utf8")).version;
const db = <T>(fn: (d: DatabaseSync) => T): T => { const d = new DatabaseSync(join(data, "forum.db")); try { return fn(d); } finally { d.close(); } };
const step = () => db((d) => Number(Object.values(d.prepare("PRAGMA user_version").get()!)[0]));
const healthy = async () => { try { return (await fetch(`http://127.0.0.1:${port}/health`)).ok; } catch { return false; } };

/** Publishes a version on the pretended server. `change` may alter the source code first. */
function publish(version: string, change?: (dir: string) => void, notes = "**New**\n\n- Something [new](x.md)\n") {
  let from: string | undefined;
  if (change) { from = mkdtempSync(join(base, "changed-")); for (const f of [...readFileSync(join(ROOT, "install.sh"), "utf8").match(/^FILES="(.*)"$/m)![1].split(" ")]) cpSync(join(ROOT, f), join(from, f), { recursive: true }); change(from); }
  const to = join(site, version);
  build(to, { root: from, version, changelog: `# Changes\n\n## ${version}\n\n${notes}` }); sign(to, pem);
  rmSync(join(site, "latest"), { force: true }); symlinkSync(version, join(site, "latest"));
  return to;
}

before(async () => {
  if (skip) return;
  for (const d of [P, site, join(base, "bin")]) mkdirSync(d);
  for (const d of [base, P]) chmodSync(d, 0o755);
  for (const t of ["systemctl", "journalctl"]) writeFileSync(join(base, "bin", t), `#!/bin/sh\nexec "${process.execPath}" --disable-warning=ExperimentalWarning "${join(import.meta.dirname, "systemd-stub.ts")}" ${t} "$@"\n`, { mode: 0o755 });
  // Like GitHub: the file is somewhere else
  web = createServer((q, r) => {
    const m = /^\/releases\/(?:latest\/download|download\/v([\d.]+))\/([\w.-]+)$/.exec(q.url!);
    if (m) return void r.writeHead(302, { location: `/blob/${m[1] ?? "latest"}/${m[2]}` }).end();
    const f = join(site, q.url!.replace("/blob/", ""));
    if (existsSync(f)) r.end(readFileSync(f)); else r.writeHead(404).end();
  });
  await new Promise<void>((ok) => web.listen(0, "127.0.0.1", ok));
  await new Promise<void>((ok) => { const s = tcp().listen(0, "127.0.0.1", () => { port = (s.address() as AddressInfo).port; s.close(() => ok()); }); });
  usePort(port);
  env = { PATH: `${join(base, "bin")}:${process.env.PATH}`, STUB: P, STUB_UID: String(uid), STUB_GID: String(gid), DENOFY_TEST: "1", RELEASES_URL: `http://127.0.0.1:${(web.address() as AddressInfo).port}/releases`, RELEASE_KEY: key, PRIVATE_NETWORK: "1" };
  folder = join(base, "source");
  for (const f of readFileSync(join(ROOT, "install.sh"), "utf8").match(/^FILES="(.*)"$/m)![1].split(" ")) cpSync(join(ROOT, f), join(folder, f), { recursive: true });
  mkdirSync(join(folder, "extensions/mine"));
  writeFileSync(join(folder, "extensions/mine/extension.json"), '{ "denofy": 1, "name": "Mine", "version": "1.0.0" }');
  writeFileSync(join(folder, "extensions/mine/index.ts"), 'import { html, type Extension } from "../../src/extension.ts";\nexport default { setup(api) { api.block("home.top", () => html`<p>MINE IS HERE</p>`); } } satisfies Extension;\n');
});
after(async () => {
  if (skip) return;
  await run("systemctl", ["stop", "denofy"]);
  web.close(); web.closeAllConnections();
  rmSync(base, { recursive: true, force: true });
});

const admin = new Browser();
test("install.sh sets up a forum from its source code", { skip }, async () => {
  account = { ADMIN_NAME: "Boss", ADMIN_EMAIL: "boss@mail.example", ADMIN_PASSWORD: PW };
  const r = await install("--domain", "Forum.Example.org", "--port", String(port), "--no-caddy");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /The forum runs at https:\/\/forum\.example\.org\n/); assert.ok(!r.out.includes(PW));
  account = {};
  assert.equal(current(), VERSION);
  assert.equal(statSync(envFile).mode & 0o777, 0o600);
  assert.equal(statSync(data).mode & 0o777, 0o700);
  assert.match(readFileSync(envFile, "utf8"), /^BASE_URL="https:\/\/forum\.example\.org"$[\s\S]*^TRUST_PROXY=1$/m);
  if (root) {
    // The forum can neither change its program nor what the administration shows about updates
    for (const f of [app, join(app, "current/"), join(app, "current/src/main.ts"), join(app, "own"), join(app, "own/extensions"), envFile, shared]) assert.equal(statSync(f).uid, 0, f);
    assert.equal(statSync(join(data, "forum.db")).uid, uid);
    const w = spawnSync("sh", ["-c", `for f in "${app}/current/src/main.ts" "${app}/own/extensions/x" "${shared}/status.json" "${app}/x"; do (echo x >> "$f") 2>/dev/null && echo "$f"; done; echo x > "${shared}/inbox/try" && rm "${shared}/inbox/try" && echo fine`], { uid, gid, encoding: "utf8" });
    assert.equal(w.stdout, "fine\n");
  }
  assert.equal((await new Browser().get("/setup")).status, 404, "nobody else can become the first administrator");
  assert.equal(statSync(join(data, "forum.db")).mode & 0o077, 0);
  assert.equal((await admin.post("/login", { name: "Boss", password: PW })).status, 303);
  assert.match((await denofy("members")).out, /Boss/);
});
test("Your own extensions run from a folder that updates leave alone", { skip }, async () => {
  assert.ok(existsSync(join(app, "own/extensions/mine/index.ts")) && !existsSync(join(app, "current/extensions/mine")));
  await admin.post("/admin/extensions/mine", { on: "1" });
  assert.equal((await denofy("extension", "mine", "on")).code, 0);
  await run("systemctl", ["restart", "denofy"]);
  for (let i = 0; i < 50 && !await healthy(); i++) await wait(200);
  assert.match((await admin.get("/")).text, /MINE IS HERE/);
  assert.match((await denofy("theme:new", "my-theme")).out, /own\/themes\/my-theme/);
  assert.ok(existsSync(join(app, "own/themes/my-theme/theme.json")));
});
test("The button: only with the password, and only a request", { skip }, async () => {
  let page = (await admin.get("/admin/system")).text;
  assert.match(page, /once a day\?/);
  assert.equal((await admin.post("/admin/system/update/look")).status, 303);
  assert.match((await admin.get("/admin/system")).text, /There is no release yet/);
  publish(v(1), undefined, "**New**\n\n- Something <b>new</b>\n\n**Security**\n\n- A hole\n");
  await admin.post("/admin/system/update/look");
  page = (await admin.get("/admin/system")).text;
  assert.ok(page.includes(`Denofy ${v(1)} is available`) && page.includes("closes security holes") && page.includes("Something &lt;b&gt;new"), page);
  assert.equal((await admin.post("/admin/system/update", { current: "wrong" })).status, 403);
  assert.equal(existsSync(join(shared, "inbox/request")), false);
  assert.equal((await admin.post("/admin/system/update", { current: PW })).status, 303);
  assert.ok(existsSync(join(shared, "inbox/request")));
  assert.match((await admin.get("/admin/system")).text, /starts in a moment/);
  assert.equal((await admin.post("/admin/system/update", { current: PW })).status, 409);
});
test("An update keeps accounts, logins, settings and own extensions", { skip }, async () => {
  const settings = readFileSync(envFile, "utf8"), r = await service();
  assert.equal(r.code, 0, r.out);
  assert.equal(current(), v(1));
  assert.equal(existsSync(join(shared, "inbox/request")), false);
  assert.deepEqual([status().state, status().from, status().to], ["done", VERSION, v(1)]);
  const page = (await admin.get("/admin/system")).text;
  assert.match(page, new RegExp(`Updated from ${VERSION} to ${v(1)}`));
  assert.match(page, /before-update/);
  assert.match((await admin.get("/")).text, /MINE IS HERE/);
  assert.equal(readFileSync(envFile, "utf8"), settings);
  assert.deepEqual(readdirSync(join(app, "releases")).sort(), [VERSION, v(1)]);
  assert.equal((await service()).out, "", "nothing asked, nothing done");
});

/** Gets as far as changing the database, then never answers. */
const broken = (dir: string) => {
  const m = join(dir, "src/migrations.ts"), main = join(dir, "src/main.ts");
  writeFileSync(m, readFileSync(m, "utf8").replace(/\];\s*$/, '  "CREATE TABLE from_the_future (id INTEGER)",\n];\n'));
  writeFileSync(main, readFileSync(main, "utf8").replace(/^server\.listen/m, 'console.log("I give up");\nprocess.exit(1);\nserver.listen'));
};
test("If the new version doesn't start, program and database go back", { skip }, async () => {
  publish(v(2), broken);
  const before = step(), r = await denofy("update", "--yes");
  assert.equal(r.code, 1);
  assert.match(r.out, /the old one is back[\s\S]*I give up/);
  assert.deepEqual([current(), step(), status().state, status().reason], [v(1), before, "failed", "start"]);
  assert.equal(await healthy(), true);
  const page = (await admin.get("/admin/system")).text; // still logged in
  assert.match(page, /The new version didn&#39;t start, so the old one is back|The new version didn't start, so the old one is back/);
  assert.ok(page.includes(`The update to ${v(2)} didn`));
  assert.equal(existsSync(join(app, "releases", v(2))), false);
  assert.ok(readdirSync(join(data, "backups")).some((f) => f.includes("before-restore")), "the changed database is kept");
});
test("A version that can't even be loaded doesn't stop the forum", { skip }, async () => {
  publish(v(2), (dir) => writeFileSync(join(dir, "src/forum.ts"), "this is not a program"));
  const log = readFileSync(join(P, "systemctl.log"), "utf8"), r = await denofy("update", "--yes");
  assert.deepEqual([r.code, status().reason, current()], [1, "trial", v(1)]);
  assert.doesNotMatch(readFileSync(join(P, "systemctl.log"), "utf8").slice(log.length), /stop/);
});
test("After a power cut in the middle, the old version comes back", { skip }, async () => {
  publish(v(2), broken);
  const before = step(), p = spawn(join(app, "current/node/bin/node"), ["--disable-warning=ExperimentalWarning", join(app, "current/server/update.ts"), "--yes"], { env, stdio: "ignore" });
  while (readlinkSync(join(app, "current")) !== `releases/${v(2)}`) await wait(20);
  while (step() === before) await wait(20);
  p.kill("SIGKILL");
  await run("systemctl", ["stop", "denofy"]);
  assert.ok(existsSync(join(app, "update-pending.json")) && existsSync(join(app, "update.lock")));
  await service(); // starts with the server
  assert.deepEqual([current(), step(), status().state, status().reason], [v(1), before, "failed", "interrupted"]);
  assert.equal(await healthy(), true);
  assert.ok(!existsSync(join(app, "update-pending.json")) && !existsSync(join(app, "update.lock")));
});
test("Forged, damaged and old versions are refused, and requests can't be used against root", { skip }, async () => {
  const good = publish(v(3)), says = async () => { const r = await denofy("update", "--yes"); assert.equal(current(), v(1)); return r; };
  const file = join(good, "release.json"), text = readFileSync(file, "utf8"), archive = join(good, `denofy-${v(3)}.tar.gz`), packed = readFileSync(archive);
  writeFileSync(file, text.replace('"security":false', '"security":true'));
  assert.match((await says()).out, /signature doesn't fit/);
  writeFileSync(file, text);
  packed[packed.length - 1] ^= 1; writeFileSync(archive, packed);
  assert.match((await says()).out, /not the one that was signed/);
  sign(good, newKeys().pem);
  assert.match((await says()).out, /signature doesn't fit/);
  rmSync(join(site, "latest")); symlinkSync(v(1), join(site, "latest"));
  assert.match((await says()).out, /is the newest version/);
  renameSync(envFile, `${envFile}.kept`); writeFileSync(envFile, readFileSync(`${envFile}.kept`, "utf8").replace(/^RELEASE_KEY=.*$/m, ""));
  assert.match((await says()).out, /aren't signed yet/);
  renameSync(`${envFile}.kept`, envFile);
  // A link instead of the request: neither read, nor written, nor its target removed
  const victim = join(base, "victim"); writeFileSync(victim, "untouched");
  symlinkSync(victim, join(shared, "inbox/request"));
  await service();
  assert.equal(readFileSync(victim, "utf8"), "untouched");
  assert.throws(() => lstatSync(join(shared, "inbox/request")));
  mkdirSync(join(shared, "inbox/request/deep"), { recursive: true });
  await service();
  assert.throws(() => lstatSync(join(shared, "inbox/request")));
});
test("install.sh again: from newer source code, for repairs, and never backwards", { skip }, async () => {
  const settings = readFileSync(envFile, "utf8"), pkg = join(folder, "package.json");
  let r = await install();
  assert.equal(r.code, 1); assert.match(r.out, /older version/); // the folder has the version from the beginning
  writeFileSync(pkg, readFileSync(pkg, "utf8").replace(`"${VERSION}"`, `"${v(4)}"`));
  r = await install();
  assert.equal(r.code, 0, r.out);
  assert.equal(current(), v(4));
  assert.equal(readdirSync(join(app, "releases")).length, 3, "the last three versions stay");
  rmSync(join(P, "etc/systemd/system/denofy.service")); rmSync(join(P, "usr/local/bin/denofy"));
  r = await run("sh", [join(app, "current/install.sh"), "--prefix", P, "--user", spawnSync("id", ["-un", String(uid)], { encoding: "utf8" }).stdout.trim(), "--yes"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(existsSync(join(P, "etc/systemd/system/denofy.service")));
  assert.equal(readFileSync(envFile, "utf8"), settings);
  assert.match((await admin.get("/")).text, /MINE IS HERE/);
});
test("uninstall.sh keeps the data unless told otherwise, and install.sh finds it again", { skip }, async () => {
  const un = join(ROOT, "uninstall.sh");
  assert.equal((await run("sh", [un, "--prefix", P, "--yes"])).code, 0);
  assert.ok(!existsSync(join(app, "current")) && !existsSync(join(P, "etc/systemd/system/denofy.service")));
  assert.ok(existsSync(join(data, "forum.db")) && existsSync(envFile) && existsSync(join(app, "own/extensions/mine")));
  publish(v(5));
  const r = await install("--release"); // this time the signed release
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /signature and checksum are right[\s\S]*The forum runs at https:\/\/forum\.example\.org/);
  assert.equal(current(), v(5));
  assert.match((await denofy("members")).out, /Boss/);
});
test("Without an existing forum, install.sh downloads the signed release", { skip }, async () => {
  assert.equal((await run("sh", [join(ROOT, "uninstall.sh"), "--prefix", P, "--yes", "--delete-data"])).code, 0);
  assert.ok(!existsSync(data) && !existsSync(envFile) && !existsSync(app));
  const alone = join(base, "install.sh"); cpSync(join(ROOT, "install.sh"), alone);
  const get = (more = {}) => run("sh", [alone, "--prefix", P, "--user", spawnSync("id", ["-un", String(uid)], { encoding: "utf8" }).stdout.trim(), "--yes", "--domain", "forum.example.org", "--port", String(port), "--no-caddy"], more);
  const unsigned = await get({ RELEASE_KEY: "" });
  assert.equal(unsigned.code, 1); assert.match(unsigned.out, /aren't signed yet/); assert.equal(existsSync(app), false);
  const forged = await get({ RELEASE_KEY: newKeys().key });
  assert.equal(forged.code, 1); assert.match(forged.out, /signature of the release doesn't fit/); assert.equal(existsSync(join(app, "current")), false);
  const r = await get();
  assert.equal(r.code, 0, r.out);
  assert.equal(current(), v(5));
  assert.equal(await healthy(), true);
});
