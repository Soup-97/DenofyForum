/**
 * Makes releases, see docs/RELEASING.md.
 *   node tools/release.ts keys <file>      a new key pair: the private key goes to <file>, the public one into the source
 *   node tools/release.ts build <folder>   archive and description of the version in package.json
 *   node tools/release.ts sign <folder>    signs the description with the key in the variable RELEASE_KEY
 *   node tools/release.ts check <folder>   does what a forum does before it installs the release
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign as signData } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { RELEASE_KEYS } from "../src/release-key.ts";
import { checkArchive, checkSignature, isVersion, parseManifest, readArchive, type Manifest, type Notes } from "../src/release.ts";

export const ROOT = resolve(import.meta.dirname, "..");
const EXEC = new Set(["install.sh", "uninstall.sh", "server/denofy"]);

/** The list in install.sh is the only one, so both always agree on what a forum consists of. */
export const listIn = (name: string): string[] => new RegExp(`^${name}="([^"]*)"$`, "m").exec(readFileSync(join(ROOT, "install.sh"), "utf8"))![1].split(" ").filter(Boolean);
/** Paths of everything that belongs into a release. */
export function releaseFiles(root = ROOT): string[] {
  const bundled = listIn("BUNDLED"), own = ["extensions", "themes", "languages"], out: string[] = [];
  const add = (path: string) => {
    if (statSync(join(root, path)).isDirectory()) for (const f of readdirSync(join(root, path))) add(`${path}/${f}`);
    else out.push(path);
  };
  for (const f of [...listIn("FILES").filter((f) => !own.includes(f)), ...bundled]) add(f);
  return out.filter((f) => !/(^|\/)\.DS_Store$/.test(f)).sort();
}

/** One file of a .tar, always with the same owner, rights and time, so that everybody gets the same archive from the same source code. */
function record(path: string, data: Buffer, exec: boolean, time: number): Buffer {
  const h = Buffer.alloc(512), put = (s: string, at: number) => h.write(s, at, "latin1");
  let name = path, prefix = "";
  if (name.length > 100) { const i = path.lastIndexOf("/", 154); prefix = path.slice(0, i); name = path.slice(i + 1); }
  if (!name || name.length > 100 || prefix.length > 155 || !/^[A-Za-z0-9._/-]+$/.test(path)) throw new Error(`This name doesn't work in an archive: ${path}`);
  const octal = (n: number, size: number) => n.toString(8).padStart(size - 1, "0") + "\0";
  put(name, 0); put(octal(exec ? 0o755 : 0o644, 8), 100); put(octal(0, 8), 108); put(octal(0, 8), 116); put(octal(data.length, 12), 124); put(octal(time, 12), 136);
  put("        ", 148); put("0", 156); put("ustar\0" + "00", 257); put(prefix, 345);
  put(h.reduce((a, b) => a + b, 0).toString(8).padStart(6, "0") + "\0 ", 148);
  return Buffer.concat([h, data, Buffer.alloc((512 - data.length % 512) % 512)]);
}
export function pack(files: { path: string; data: Buffer; exec?: boolean }[], time: number): { data: Buffer; unpacked: number } {
  const data = gzipSync(Buffer.concat([...files.map((f) => record(f.path, f.data, !!f.exec, time)), Buffer.alloc(1024)]), { level: 9 });
  data[9] = 255; // the system it was packed on
  return { data, unpacked: files.reduce((n, f) => n + f.data.length, 0) };
}

/** The section of a version in CHANGELOG.md. “## 1.1” also counts for 1.1.0. Whatever is still “in the works” can't be released. */
export function changes(text: string, version: string): { notes: Notes[]; security: boolean } {
  const titles = [version, ...(version.endsWith(".0") ? [version.slice(0, -2)] : [])], part = text.split(/^## /m).find((p) => titles.includes(p.split("\n")[0].trim()));
  if (!part) throw new Error(`CHANGELOG.md has no section “## ${titles.at(-1)}”.`);
  const plain = (s: string) => s.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\*\*|`/g, "").replace(/\s+/g, " ").trim().slice(0, 500), notes: Notes[] = [];
  for (const line of part.split("\n").slice(1)) {
    const title = /^\*\*([^*]+)\*\*\s*$/.exec(line), item = /^- (.+)$/.exec(line);
    if (title) notes.push({ title: title[1], items: [] });
    else if (item) { if (!notes.length) notes.push({ title: "", items: [] }); notes.at(-1)!.items.push(plain(item[1])); }
  }
  return { notes, security: notes.some((n) => n.title === "Security") };
}

/** The official hashes of the newest Node.js of a line, which the signature then covers. */
export async function nodeRelease(line = "latest-v24.x"): Promise<NonNullable<Manifest["node"]>> {
  const r = await fetch(`https://nodejs.org/dist/${line}/SHASUMS256.txt`);
  if (!r.ok) throw new Error(`nodejs.org answers with ${r.status}`);
  const text = await r.text(), find = (kind: string) => new RegExp(`^([0-9a-f]{64})  node-v([0-9.]+)-${kind}\\.tar\\.gz$`, "m").exec(text), x64 = find("linux-x64"), arm = find("linux-arm64");
  if (!x64 || !arm || x64[2] !== arm[2]) throw new Error("The list of Node.js versions looks different than expected.");
  return { version: x64[2], "linux-x64": x64[1], "linux-arm64": arm[1] };
}
export interface Build { root?: string; date?: Date; node?: Manifest["node"]; changelog?: string; version?: string }
export function build(to: string, o: Build = {}): Manifest {
  const root = o.root ?? ROOT, pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")), version: string = o.version ?? pkg.version, date = o.date ?? new Date();
  if (!isVersion(version)) throw new Error(`“${version}” in package.json is not a version like 1.2.3.`);
  const { notes, security } = changes(o.changelog ?? readFileSync(join(root, "CHANGELOG.md"), "utf8"), version);
  const minNode = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(pkg.engines.node)!;
  const files = releaseFiles(root).map((path) => ({ path: `denofy-${version}/${path}`, exec: EXEC.has(path), data: path === "package.json" ? Buffer.from(JSON.stringify({ ...pkg, version }, null, 2) + "\n") : readFileSync(join(root, path)) }));
  const { data, unpacked } = pack(files, Math.floor(date.getTime() / 1000)), file = `denofy-${version}.tar.gz`;
  // install.sh reads the version without knowing JSON, so “version” and “date” stay next to each other.
  const m = { format: 1, name: "denofy", version, date: date.toISOString().slice(0, 10), security, minNode: [minNode[1], minNode[2], minNode[3] ?? 0].join("."), file, size: data.length, sha256: createHash("sha256").update(data).digest("hex"), unpacked, ...(o.node ? { node: o.node } : {}), notes };
  mkdirSync(to, { recursive: true });
  writeFileSync(join(to, file), data);
  writeFileSync(join(to, "release.json"), JSON.stringify(m) + "\n");
  writeFileSync(join(to, "notes.md"), notes.map((n) => `${n.title && `**${n.title}**\n\n`}${n.items.map((i) => `- ${i}`).join("\n")}\n`).join("\n"));
  return parseManifest(readFileSync(join(to, "release.json"), "utf8"));
}
export function sign(folder: string, pem: string) {
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== "ed25519") throw new Error("This is not an Ed25519 key.");
  writeFileSync(join(folder, "release.json.sig"), signData(null, readFileSync(join(folder, "release.json")), key).toString("base64") + "\n");
}
export function check(folder: string, keys = RELEASE_KEYS): Manifest {
  const data = readFileSync(join(folder, "release.json"));
  checkSignature(data, readFileSync(join(folder, "release.json.sig"), "utf8"), keys);
  const m = parseManifest(data.toString("utf8")), archive = readFileSync(join(folder, m.file));
  checkArchive(m, archive);
  readArchive(archive, `denofy-${m.version}`, m.unpacked);
  return m;
}
export function newKeys(): { pem: string; key: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { pem: privateKey.export({ type: "pkcs8", format: "pem" }) as string, key: publicKeyOf(publicKey.export({ type: "spki", format: "der" })) };
}
const publicKeyOf = (der: Buffer) => der.subarray(-32).toString("base64");

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const [what, where] = process.argv.slice(2);
  try {
    if (!where || !["keys", "build", "sign", "check"].includes(what)) throw new Error("Usage: node tools/release.ts keys <file> | build <folder> | sign <folder> | check <folder>");
    if (what === "keys") {
      const file = resolve(where), inside = relative(ROOT, file);
      if (!inside.startsWith("..")) throw new Error("Choose a place outside of the source code, so that the private key never gets into the repository.");
      if (existsSync(file)) throw new Error(`${file} exists already.`);
      const { pem, key } = newKeys(), keys = [...RELEASE_KEYS, key], put = (f: string, from: RegExp, to: string, must = true) => { const path = join(ROOT, f), old = readFileSync(path, "utf8"); if (must && !from.test(old)) throw new Error(`${f} looks different than expected.`); writeFileSync(path, old.replace(from, () => to)); };
      writeFileSync(file, pem, { mode: 0o600, flag: "wx" });
      put("src/release-key.ts", /^export const RELEASE_KEYS.*$/m, `export const RELEASE_KEYS: string[] = ${JSON.stringify(keys)};`);
      put("src/release-key.ts", /^ \*\n \* STILL EMPTY.*\n/m, "", false);
      put("install.sh", /^RELEASE_KEYS=.*$/m, `RELEASE_KEYS="${keys.join(" ")}"`);
      put("install.sh", /^# STILL EMPTY.*\n/m, "", false);
      console.log(`The private key is in ${file}. Whoever has it can put programs on every forum, so:\n\n  gh secret set RELEASE_KEY --env release < ${file}\n\nThen keep one copy offline and delete the file. The public key ${key} is in src/release-key.ts and install.sh. Commit both.`);
    } else if (what === "build") {
      const tag = process.env.TAG, m = build(where, { date: process.env.SOURCE_DATE_EPOCH ? new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000) : undefined, node: await nodeRelease() });
      if (tag && tag !== `v${m.version}`) throw new Error(`The tag ${tag} doesn't fit to version ${m.version} in package.json.`);
      console.log(`${m.file}: ${m.size} bytes, SHA-256 ${m.sha256}${m.security ? ", with security fixes" : ""}`);
    } else if (what === "sign") {
      if (!RELEASE_KEYS.length) throw new Error("There is no public key in src/release-key.ts yet. Make one first: node tools/release.ts keys <file>");
      if (!process.env.RELEASE_KEY) throw new Error("The secret RELEASE_KEY is missing.");
      sign(where, process.env.RELEASE_KEY);
      console.log(`Signed: ${check(where).version}`); // fails if the secret doesn't belong to the key that forums know
    } else console.log(`Denofy ${check(where).version} is complete, and the signature is right.`);
  } catch (e) { console.error((e as Error).message); process.exit(1); }
}
