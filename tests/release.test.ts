import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { Browser, listen } from "./browser.ts";

const dir = mkdtempSync(join(tmpdir(), "denofy-release-")), site = join(dir, "site"), shared = join(dir, "shared"), own = join(dir, "own");
const T = await import("../tools/release.ts"), { pem, key } = T.newKeys();
let asked: string[] = [], redirect = "";
const web = createServer((q, r) => {
  asked.push(q.url!);
  const f = join(site, q.url!.split("/").pop()!);
  if (redirect) return void r.writeHead(302, { location: redirect }).end();
  if (existsSync(f)) r.end(readFileSync(f)); else r.writeHead(404).end();
});
await new Promise<void>((ok) => web.listen(0, "127.0.0.1", ok));
const base = `http://127.0.0.1:${(web.address() as AddressInfo).port}/releases`;
Object.assign(process.env, { FORUM_DB: join(dir, "forum.db"), RELEASES_URL: base, RELEASE_KEY: key, PRIVATE_NETWORK: "1", UPDATE_DIR: shared, FORUM_OWN: own });
for (const d of ["extensions/copy-code", "extensions/extra", "themes/mine", "languages"]) mkdirSync(join(own, d), { recursive: true });
writeFileSync(join(own, "extensions/extra/extension.json"), '{ "denofy": 1, "name": "Extra" }');
writeFileSync(join(own, "extensions/extra/index.ts"), 'import { html, type Extension } from "../../src/extension.ts";\nexport default { setup(api) { api.block("home.top", () => html`<p>EXTRA IS HERE</p>`); } } satisfies Extension;\n');
writeFileSync(join(own, "extensions/copy-code/extension.json"), '{ "denofy": 1, "name": "My copy" }');
writeFileSync(join(own, "themes/mine/theme.json"), '{ "denofy": 1, "name": "My theme" }');
writeFileSync(join(own, "languages/de.json"), '{ "name": "Deutsch", "words": { "Log in": "Reinkommen", "Search": "" } }');
writeFileSync(join(own, "languages/nl.json"), '{ "name": "Nederlands", "words": { "Log in": "Inloggen" } }');

const R = await import("../src/release.ts"), { server } = await import("../src/app.ts"), { db } = await import("../src/db.ts"), U = await import("../src/updates.ts"), { config, VERSION } = await import("../src/config.ts");
const { readEnv } = await import("../server/common.ts"), { saveSettings, settings } = await import("../src/settings.ts"), { download } = await import("../src/fetch.ts"), { way } = await import("../src/update-ways.ts");
const [a, b, c] = VERSION.split(".").map(Number), next = `${a}.${b}.${c + 1}`, PW = "a-long-test-password";
const admin = new Browser(), anna = new Browser(), mod = new Browser(), guest = new Browser();
const why = (fn: () => unknown): string => { try { fn(); } catch (e) { if (e instanceof R.Refusal) return e.code; throw e; } return "fine"; };
const publish = (version = next, changelog = `## ${version}\n\n**New**\n\n- [One](x) **bold** \`thing\`\n`, pack = pem) => { rmSync(site, { recursive: true, force: true }); const m = T.build(site, { version, changelog }); T.sign(site, pack); return m; };

before(async () => {
  await listen(server);
  await admin.post("/setup", { username: "Boss", email: "boss@mail.example", password: PW });
  for (const [n, x] of [["Anna", anna], ["Mod", mod]] as const) await x.post("/register", { username: n, email: `${n}@mail.example`.toLowerCase(), password: PW });
  db.run("UPDATE users SET group_id = 3 WHERE username = 'Mod'");
});
after(() => { server.close(); server.closeAllConnections(); web.close(); web.closeAllConnections(); db.close(); rmSync(dir, { recursive: true, force: true }); });

test("Versions are compared as numbers, and nothing else is one", () => {
  const list = ["0.9.0", "0.9.10", "0.10.0", "1.0.0", "1.0.1", "1.10.0", "2.0.0"];
  for (let i = 0; i < list.length; i++) for (let k = 0; k < list.length; k++) assert.equal(Math.sign(R.compare(list[i], list[k])), Math.sign(i - k), `${list[i]} ${list[k]}`);
  for (const x of ["1.0", "v1.0.0", "1.0.0-beta", "01.0.0", "1.0.0\n", " 1.0.0", "1.0.0/../..", "", "999999.0.0", 1, null, undefined]) assert.equal(R.isVersion(x), false, String(x));
  assert.throws(() => R.compare("1.0", "1.0.0"));
});
test("The changelog gives the notes and says whether a release closes holes", () => {
  const text = "# Changes\n\n## 1.2, in the works\n\n- no\n\n## 1.1\n\n**New**\n\n- A [link](x.md) and **bold**\n\n**Security**\n\n- `b`\n\n## 1.0.1\n\n- Repaired\n";
  assert.deepEqual(T.changes(text, "1.1.0"), { security: true, notes: [{ title: "New", items: ["A link and bold"] }, { title: "Security", items: ["b"] }] });
  assert.deepEqual(T.changes(text, "1.0.1"), { security: false, notes: [{ title: "", items: ["Repaired"] }] });
  for (const v of ["1.2.0", "1.1.1", "1.0.0"]) assert.throws(() => T.changes(text, v));
});
test("Releases are complete, always the same, and only the signed one counts", () => {
  const date = new Date("2026-12-24T12:00:00Z"), o = { date, version: next, changelog: `## ${next}\n\n- x\n` };
  const x = T.build(join(dir, "one"), o), y = T.build(join(dir, "two"), o);
  assert.equal(x.sha256, y.sha256);
  T.sign(join(dir, "one"), pem);
  assert.equal(T.check(join(dir, "one"), ["AAAA", key]).version, next);
  assert.equal(why(() => T.check(join(dir, "one"), [])), "unsigned");
  assert.equal(why(() => T.check(join(dir, "one"), [T.newKeys().key])), "signature");
  for (const s of ["", "AAAA", Buffer.alloc(64).toString("base64")]) assert.equal(why(() => R.checkSignature(Buffer.from("x"), s, [key])), "signature");
  const files = R.readArchive(readFileSync(join(dir, "one", x.file)), `denofy-${next}`), names = files.map((f) => f.path);
  for (const f of ["src/main.ts", "server/update.ts", "install.sh", "languages/de.json", "themes/modern/theme.json", "docs/INSTALL.md", "Dockerfile", "public/app.js"]) assert.ok(names.includes(f), f);
  assert.deepEqual(names.filter((f) => /^(tests|tools|data|own|\.git)\b|\.env/.test(f)), []);
  assert.deepEqual(files.filter((f) => f.exec).map((f) => f.path), ["install.sh", "server/denofy", "uninstall.sh"]);
  const to = join(dir, "unpacked"); R.unpack(files, to);
  assert.equal(statSync(join(to, "install.sh")).mode & 0o777, 0o755); assert.equal(statSync(join(to, "src/main.ts")).mode & 0o777, 0o644);
  assert.throws(() => R.unpack(files, to), "never into a folder that exists");
});
test("install.sh, the Dockerfile and the source agree", () => {
  const sh = readFileSync("install.sh", "utf8"), files = T.listIn("FILES");
  assert.deepEqual(T.listIn("BUNDLED").sort(), ["extensions", "languages", "themes"].flatMap((d) => readdirSync(d).map((f) => `${d}/${f}`)).sort());
  for (const m of readFileSync("Dockerfile", "utf8").matchAll(/^COPY (.*) \S+$/gm)) for (const f of m[1].split(" ")) assert.ok(files.includes(f), f);
  assert.deepEqual(T.listIn("RELEASE_KEYS"), [.../RELEASE_KEYS: string\[\] = (\[.*\]);/.exec(readFileSync("src/release-key.ts", "utf8"))![1].matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  const min = /engines.*>=([\d.]+)/.exec(readFileSync("package.json", "utf8"))![1];
  assert.ok(sh.includes(`MIN_NODE=${min}.0\n`));
  assert.equal(sh.trimEnd().split("\n").at(-1), 'main "$@"', "a download that was cut off does nothing");
});

/** A .tar as an attacker would write it. */
function tar(list: { name: string; data?: string; type?: string; size?: string; link?: string; prefix?: string; sum?: string }[], end = true) {
  const blocks = list.map((f) => {
    const h = Buffer.alloc(512), data = Buffer.from(f.data ?? "");
    h.write(f.name, 0); h.write("0000644\0", 100); h.write(f.size ?? data.length.toString(8).padStart(11, "0"), 124); h.write("        ", 148); h.write(f.type ?? "0", 156); h.write(f.link ?? "", 157); h.write("ustar\x0000", 257); h.write(f.prefix ?? "", 345);
    h.write(f.sum ?? h.reduce((x, y) => x + y, 0).toString(8).padStart(6, "0") + "\0", 148);
    return Buffer.concat([h, data, Buffer.alloc((512 - data.length % 512) % 512)]);
  });
  return gzipSync(Buffer.concat([...blocks, ...(end ? [Buffer.alloc(1024)] : [])]));
}
test("Archives with anything unusual in them are refused", () => {
  const ok = { name: "top/a", data: "x" }, read = (list: Parameters<typeof tar>[0], end = true, max?: number) => why(() => R.readArchive(tar(list, end), "top", max));
  assert.equal(read([ok, { name: "top/b/", type: "5" }, { name: "c", prefix: "top/b" }]), "fine");
  const bad: Record<string, Parameters<typeof tar>[0]> = {
    outside: [{ name: "top/../../etc/passwd" }], absolute: [{ name: "/etc/passwd" }], other: [{ name: "elsewhere/a" }], "through the prefix": [{ name: "passwd", prefix: "../etc" }], dot: [{ name: "top/./a" }], empty: [{ name: "top//a" }], itself: [{ name: "top" }],
    link: [{ name: "top/a", type: "2", link: "/etc" }], "hard link": [{ name: "top/a", type: "1", link: "/etc/passwd" }], device: [{ name: "top/a", type: "3" }], pipe: [{ name: "top/a", type: "6" }], "long name": [{ name: "top/a", type: "L", data: "top/../x" }], pax: [{ name: "top/a", type: "x", data: "20 path=../../x\n" }], "global pax": [{ name: "g", type: "g" }],
    twice: [ok, ok], "twice for some systems": [ok, { name: "top/A" }], "file and folder": [ok, { name: "top/a/b" }], backslash: [{ name: "top/a\\..\\b" }], control: [{ name: "top/a\nb" }], space: [{ name: "top/a b" }],
    "negative size": [{ name: "top/a", size: "-0000000001" }], "large size": [{ name: "top/a", size: "77777777777" }], "wrong sum": [{ ...ok, sum: "000000\0" }], "folder with content": [{ name: "top/b/", type: "5", data: "x" }],
  };
  for (const [name, list] of Object.entries(bad)) assert.equal(read(list), "archive", name);
  assert.equal(read([ok], false), "archive", "no end");
  assert.equal(read([{ name: "top/a", data: "x".repeat(2000) }], true, 1000), "archive", "larger than announced");
  assert.equal(why(() => R.readArchive(gzipSync(Buffer.alloc(60_000_000)), "top", 1000)), "archive", "a bomb");
  assert.equal(why(() => R.readArchive(Buffer.from("not an archive"), "top")), "archive");
  assert.equal(why(() => R.readArchive(tar([ok]).subarray(0, 60), "top")), "archive");
  assert.ok(gunzipSync(tar([ok])).length > 512);
});
test("Descriptions are read strictly, even signed ones", () => {
  publish();
  const m = JSON.parse(readFileSync(join(site, "release.json"), "utf8")), read = (x: object) => why(() => R.parseManifest(JSON.stringify({ ...m, ...x })));
  assert.equal(read({}), "fine");
  for (const x of [{ format: 2 }, { name: "other" }, { version: "1.0" }, { version: "9.9.9" }, { file: "../x.tar.gz" }, { size: -1 }, { size: 1e12 }, { sha256: "x" }, { unpacked: 1e12 }, { minNode: "22" }, { date: "today" }, { node: { version: "24.0.0" } }, { node: null }]) assert.equal(read(x), "manifest", JSON.stringify(x));
  assert.equal(why(() => R.parseManifest("[")), "manifest"); assert.equal(why(() => R.parseManifest("null")), "manifest");
  assert.deepEqual(R.parseManifest(JSON.stringify({ ...m, notes: "x", security: "yes" })).notes, []);
  assert.equal(R.parseManifest(JSON.stringify({ ...m, security: "yes" })).security, false);
});
test("Settings are read like systemd reads them", () => {
  const f = join(dir, "env");
  writeFileSync(f, '# a\nA=1\n B="x \\"y\\" \\\\ $z"\nC=\'a"b\'\nD=\n#E=5\nF=smtp://a:b%40@c:1\n');
  assert.deepEqual(readEnv(f), { A: "1", B: 'x "y" \\ $z', C: 'a"b', D: "", F: "smtp://a:b%40@c:1" });
});

test("Own extensions, themes and languages come from the own folder", async () => {
  await admin.post("/admin/extensions/extra", { on: "1" });
  const { setEnabled, listExtensions } = await import("../src/extension.ts"), { themes } = await import("../src/themes.ts"), { languages } = await import("../src/i18n.ts");
  const deno = "Deno" in globalThis; // see src/own-folder.ts
  if (deno) assert.match(await setEnabled("extra", true), /With Deno/);
  else { assert.equal(await setEnabled("extra", true), ""); assert.match((await admin.get("/")).text, /EXTRA IS HERE/); }
  assert.ok(existsSync(join(own, "src/extension.ts")) || deno);
  assert.equal(listExtensions().find((x) => x.id === "copy-code")!.name, "My copy");
  assert.ok(listExtensions().some((x) => x.id === "word-filter") && themes().some((x) => x.id === "mine") && themes()[0].id === "modern");
  const de = languages.get("de")!.words;
  assert.deepEqual([de["Log in"], de["Search"], languages.get("nl")!.name], ["Reinkommen", "Suchen", "Nederlands"]);
});

test("Nothing is asked before an administrator wants it, and nobody else can", async () => {
  mkdirSync(join(shared, "inbox"), { recursive: true });
  asked = [];
  assert.equal(await U.daily(), false);
  await admin.get("/admin/system");
  assert.deepEqual(asked, []);
  for (const path of ["/admin/system/update", "/admin/system/update/look", "/admin/system/update/daily"]) {
    assert.equal((await anna.post(path, { daily: "1", current: PW })).status, 403); assert.equal((await mod.post(path, { daily: "1", current: PW })).status, 403);
    assert.match((await guest.post(path, { daily: "1", current: PW })).location, /^\/login/);
    assert.equal((await admin.send("POST", path, { daily: "1", current: PW }, { origin: "https://evil.example" })).status, 403);
  }
  assert.deepEqual([asked, settings().updateCheck, readdirSync(join(shared, "inbox"))], [[], "", []]);
});
test("Looking once a day tells administrators about every version once", async () => {
  await admin.post("/admin/system/update/daily", { daily: "1" });
  assert.equal(settings().updateCheck, "1");
  publish(next, `## ${next}\n\n**Security**\n\n- A hole\n`);
  const alerts = () => db.all("SELECT u.username, a.text, a.link FROM alerts a JOIN users u ON u.id = a.user_id WHERE a.link LIKE '%#update'").map((x) => ({ ...x }));
  assert.equal(await U.daily(), true);
  assert.deepEqual(asked, ["/releases/latest/download/release.json", `/releases/download/v${next}/release.json.sig`]);
  assert.deepEqual(alerts(), [{ username: "Boss", text: `Denofy ${next} closes security holes. Update soon.`, link: "/admin/system#update" }]);
  assert.equal(await U.daily(), false);
  assert.equal(await U.daily(Date.now() + 86_500_000), true);
  assert.equal(alerts().length, 1);
  await admin.post("/admin/system/update/daily", { daily: "0" });
  assert.equal(await U.daily(Date.now() + 86_500_000), false);
});
test("Forged, old and missing releases are not offered", async () => {
  const state = async () => { await U.look(); return [settings().updateError, U.available()?.version ?? ""]; };
  saveSettings({ updateFound: "" });
  publish(next, undefined, T.newKeys().pem);
  const log = console.error; console.error = () => {};
  assert.deepEqual(await state(), ["signature", ""]);
  console.error = log;
  publish(VERSION); assert.deepEqual(await state(), ["", ""]);
  publish("0.0.1"); assert.deepEqual(await state(), ["", ""]);
  rmSync(site, { recursive: true }); assert.deepEqual(await state(), ["none", ""]);
  assert.match((await admin.get("/admin/system")).text, /There is no release yet/);
  redirect = "ftp://example.org/x"; assert.deepEqual(await state(), ["network", ""]);
  redirect = "/again"; assert.deepEqual(await state(), ["network", ""]);
  redirect = "";
  publish(); assert.deepEqual(await state(), ["", next]);
  const keys = config.releaseKeys; config.releaseKeys = []; asked = [];
  assert.deepEqual(await state(), ["unsigned", ""]);
  assert.deepEqual(asked, [], "without a key, nothing is even asked");
  const page = (await admin.get("/admin/system")).text;
  assert.match(page, /aren&#39;t signed yet|aren't signed yet/); assert.doesNotMatch(page, /update\/look|Install version/);
  assert.equal((await admin.post("/admin/system/update/look")).status, 422);
  assert.equal((await admin.post("/admin/system/update", { current: PW })).status, 422);
  config.releaseKeys = keys; saveSettings({ updateError: "" });
});
test("Redirects are checked like the first address", async () => {
  config.privateNetwork = false;
  await assert.rejects(download(`${base}/x`), /not allowed/);
  config.privateNetwork = true;
});
test("The page shows how an update goes, and never trusts what it reads", async () => {
  const page = async () => (await admin.get("/admin/system")).text, write = (x: unknown) => writeFileSync(join(shared, "status.json"), typeof x === "string" ? x : JSON.stringify(x)), now = Date.now();
  assert.equal(way(), "button");
  assert.match(await page(), new RegExp(`Install version ${next}`));
  write({ state: "running", step: "backup", from: VERSION, to: next, at: now });
  assert.match(await page(), /data-updating[\s\S]*aria-current="step">Stopping the forum/);
  assert.equal((await admin.post("/admin/system/update", { current: PW })).status, 409);
  write({ state: "running", step: "backup", from: VERSION, to: next, at: now - 2 * 3600_000 });
  assert.match(await page(), /never finished/);
  writeFileSync(join(shared, "log"), "<script>alert(1)</script>");
  write({ state: "failed", reason: "start", from: VERSION, to: next, at: now, ended: now });
  assert.match(await page(), /the old one is back[\s\S]*&lt;script&gt;alert/);
  write({ state: "done", from: "0.0.1", to: VERSION, at: now, ended: now, backup: "/x/<b>" });
  assert.match(await page(), /Updated from 0\.0\.1 to [\s\S]*\/x\/&lt;b&gt;/);
  for (const x of ["{", "null", { state: "done", from: "<b>" }, { state: "constructor" }, { state: "failed", reason: "constructor", from: VERSION, at: "x" }, { state: "running", step: "__proto__", from: VERSION, at: now }]) { write(x); assert.doesNotMatch(await page(), /undefined|NaN|<b><\/b>/); }
  rmSync(join(shared, "status.json"));
});
test("The request is only a file, and a link in its place is not followed", async () => {
  const request = join(shared, "inbox/request"), victim = join(dir, "victim");
  writeFileSync(victim, "x"); symlinkSync(victim, request);
  U.askForUpdate();
  assert.equal(readFileSync(victim, "utf8"), "x");
  assert.ok(lstatSync(request).isFile());
  rmSync(request);
  assert.equal((await admin.post("/admin/system/update", { current: "wrong" })).status, 403);
  assert.equal((await admin.post("/admin/system/update", { current: PW })).status, 303);
  assert.equal(statSync(request).mode & 0o777, 0o600);
  assert.equal(db.value("SELECT target FROM mod_log WHERE action = 'Update started'"), `${VERSION} → ${next}`);
  rmSync(request); chmodSync(shared, 0o755);
});
test("Without install.sh there is no button, but the commands", async () => {
  config.updateDir = "";
  assert.notEqual(way(), "button");
  const page = (await admin.get("/admin/system")).text;
  assert.doesNotMatch(page, /Install version/); assert.match(page, /git pull|replace the source code|docker compose/);
  assert.equal((await admin.post("/admin/system/update", { current: PW })).status, 422);
  config.updateDir = shared;
});
