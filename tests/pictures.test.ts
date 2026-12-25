/** Pictures from other sites through this server. */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Browser, listen } from "./browser.ts";

process.env.FORUM_DB = ":memory:"; process.env.MAIL_DIR = "unused";
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const { config } = await import("../src/config.ts");
const P = await import("../src/pictures.ts");
const F = await import("../src/forum.ts");
const { saveSettings } = await import("../src/settings.ts");

config.siteUrl = "https://forum.example";
const PW = "a-long-test-password", admin = new Browser(), anna = new Browser(), guest = new Browser(), DAY = 86400_000;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
let answer: { status?: number; type?: string; body?: string | Buffer; wait?: number; headers?: Record<string, string> } = {}, asked: { url: string; headers: Record<string, unknown> }[] = [], most = 0, open = 0, host = "";
const other = createServer((q, r) => { asked.push({ url: q.url!, headers: q.headers }); most = Math.max(most, ++open); const a = answer; setTimeout(() => { open--; r.writeHead(a.status ?? 200, { "Content-Type": a.type ?? "image/png", ...a.headers }); r.end(a.body ?? PNG); }, a.wait ?? 0); });
const pic = "https://pics.example/cat.png?a=1&b=2", rows = () => db.all("SELECT * FROM outside_pictures"), files = () => { const d = join(config.filesDir, "outside"); return existsSync(d) ? readdirSync(d).flatMap((x) => readdirSync(join(d, x))) : []; };
const at = (path: string) => `${host}${path}`, get = (url: string, b = guest) => b.get(P.signed(url));
let topic = 0;

before(async () => {
  await listen(server);
  await new Promise<void>((ok) => other.listen(0, "127.0.0.1", ok)); const port = String((other.address() as any).port); host = `http://127.0.0.1:${port}`;
  await admin.post("/setup", { username: "Boss", email: "boss@x.example", password: PW }); await anna.post("/register", { username: "Anna", email: "anna@x.example", password: PW });
  const forum = Number(db.run("INSERT INTO nodes (type, title, position) VALUES ('forum', 'Cats', 1)").id); topic = F.createTopic(forum, 1, "With a picture", `Look: ![Cat](${pic}) and ![own](${config.siteUrl}/static/icon.png)`);
});
after(() => { for (const s of [server, other]) { s.close(); s.closeAllConnections(); } });

test("Off by default: nothing changes", async () => {
  const r = await guest.get(`/topic/${topic}`); assert.match(r.text, /<img src="https:\/\/pics\.example\/cat\.png\?a=1&amp;b=2"/); assert.match(String(r.headers["content-security-policy"]), /img-src 'self' https: data: blob:/);
  assert.equal((await anna.get("/admin/pictures")).status, 403); assert.equal((await anna.post("/admin/pictures", { on: "on" })).status, 403); assert.equal((await guest.get("/admin/pictures")).status, 303); assert.equal((await anna.post("/admin/pictures/empty")).status, 403);
});

test("On: every page shows addresses of this server, everything else keeps the original", async () => {
  await admin.post("/admin/pictures", { on: "on", size: "100" }); assert.equal(P.isOn(), true);
  const r = await guest.get(`/topic/${topic}`), src = /<img src="(\/picture\/[\w-]{24}\/[\w-]+)" alt="Cat"/.exec(r.text)!; assert.ok(src); assert.equal(P.original(src[1].split("/")[2], src[1].split("/")[3]), pic);
  assert.ok(r.text.includes(`<img src="${config.siteUrl}/static/icon.png"`)); assert.doesNotMatch(r.text, /<img[^>]*src="https:\/\/pics/); assert.match(String(r.headers["content-security-policy"]), /img-src 'self' data: blob:;/);
  for (const path of [`/topic/${topic}/print`]) assert.doesNotMatch((await guest.get(path)).text, /<img[^>]*src="https:\/\/pics/, path);
  assert.match((await anna.get(`/api/posts/${topic}?after=0`)).text, /\/picture\//); assert.match((await anna.post("/api/preview", { body: `![](${pic})` })).text, /\/picture\//);
  const v1 = (await guest.get(`/api/v1/topics/${topic}`)).text; assert.doesNotMatch(v1, /\/picture\//);
  const feed = await guest.get("/feed"); if (feed.status === 200) assert.doesNotMatch(feed.text, /\/picture\//); assert.doesNotMatch(db.value("SELECT html FROM posts ORDER BY id DESC"), /\/picture\//, "stored texts stay as they are");
  saveSettings({ css: `body { background: url("https://bg.example/x.png") }` }); assert.match(String((await guest.get("/")).headers["content-security-policy"]), /img-src 'self' data: blob: https:\/\/bg\.example;/); saveSettings({ css: "" });
  assert.equal(P.throughUs(`<p>&lt;img src=&quot;https://x.example/&quot;&gt; src="https://x</p>`), `<p>&lt;img src=&quot;https://x.example/&quot;&gt; src="https://x</p>`);
});

test("No open proxy, and never into the own network", async () => {
  asked = []; const good = P.signed(at("/a.png")), [, , sig, code] = good.split("/");
  for (const path of [`/picture/${sig}/${Buffer.from(at("/b.png")).toString("base64url")}`, `/picture/${"A".repeat(24)}/${code}`, `/picture/x/${code}`, `/picture/${sig}x/${code}`, `/picture/${sig}/`]) assert.equal((await guest.get(path)).status, 404, path);
  // Signed, but it leads to this machine: members can write any address into a post
  for (const u of [at("/a.png"), "https://localhost/a.png", "https://169.254.169.254/latest", "https://[::1]/x", "https://pics.example:8443/x"]) { const r = await get(u); assert.equal(r.status, 404); assert.match(String(r.headers["content-type"]), /svg/); }
  assert.equal(asked.length, 0); P.empty();
  Object.assign(P.rules, { allowed: () => true, ports: [new URL(host).port] });
  assert.equal((await guest.get("/picture?url=https%3A%2F%2Fpics.example%2Fa.png")).status, 303, "only members can have addresses signed"); const r = await anna.get(`/picture?url=${encodeURIComponent(pic)}`); assert.equal(r.location, P.signed(pic)); assert.equal((await anna.get("/picture?url=javascript:alert(1)")).status, 422);
});

test("Fetched once, without telling who asks", async () => {
  asked = []; answer = { wait: 50 };
  const all = await Promise.all(Array.from({ length: 5 }, () => get(at("/once.png")))); assert.deepEqual(all.map((r) => r.status), [200, 200, 200, 200, 200]); assert.equal(asked.length, 1); answer = {};
  const r = await get(at("/once.png"), anna); assert.equal(asked.length, 1); assert.equal(r.headers["content-type"], "image/png"); assert.match(String(r.headers["content-security-policy"]), /sandbox/); assert.equal(r.headers["x-content-type-options"], "nosniff"); assert.equal(r.headers["cross-origin-resource-policy"], "same-origin");
  assert.equal(asked[0].headers.referer, undefined); assert.equal(asked[0].headers.cookie, undefined); assert.equal(asked[0].headers["x-forwarded-for"], undefined);
  assert.equal(files().length, 1); assert.equal(rows()[0].size > 0, true);
});

test("Only real pictures", async () => {
  for (const [name, a] of Object.entries<typeof answer>({ html: { body: "<html><script>alert(1)</script>", type: "image/png" }, svg: { body: "<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>", type: "image/svg+xml" }, empty: { body: "" }, gone: { status: 404 }, big: { body: Buffer.alloc(P.MAX_BYTES + 10) }, says: { headers: { "Content-Length": "99999999999" } }, bomb: { body: (() => { const b = Buffer.from(PNG); b.writeUInt32BE(60_000, 16); b.writeUInt32BE(60_000, 20); return b; })() }, packed: { headers: { "Content-Encoding": "gzip" } } })) {
    answer = a; const r = await get(at(`/${name}`)); assert.equal(r.status, 404, name); assert.match(r.text, /^<svg[^]*can&#39;t be shown/); assert.doesNotMatch(r.text, /script|onload/);
  }
  answer = { status: 302, headers: { Location: "/loop" } }; assert.equal((await get(at("/loop"))).status, 404);
  answer = {}; asked = []; await get(at("/gone")); assert.equal(asked.length, 0, "what failed is not asked for with every visit"); db.run("UPDATE outside_pictures SET fetched_at = fetched_at - 700000"); assert.equal((await get(at("/gone"))).status, 200); assert.equal(asked.length, 1);
  assert.equal(files().length, 2);
});

test("A signature may look like the number of a post", async () => {
  let n = 0; while (!/^\/picture\/\d+-/.test(P.signed(at(`/like${n}`)))) n++;
  answer = {}; assert.equal((await get(at(`/like${n}`))).status, 200);
});

test("Never too many at once", async () => {
  most = 0; answer = { wait: 40 }; const all = await Promise.all(Array.from({ length: 90 }, (_, i) => get(at(`/many${i}`)))); answer = {};
  assert.ok(most <= 6, `${most} at once`); const n = all.filter((r) => r.status === 200).length; assert.ok(n >= 60 && all.every((r) => r.status === 200 || r.status === 503), String(n)); assert.equal((await get(at("/many89"))).status, 200, "later there is room again");
});

test("Room, age, and copies that are gone", async () => {
  P.empty(); assert.equal(files().length, 0); for (const n of [1, 2, 3]) await get(at(`/r${n}`));
  db.run("UPDATE outside_pictures SET size = 40000000, used_at = used_at - 1000 + fetched_at % 7"); const oldest = db.value("SELECT hash FROM outside_pictures ORDER BY used_at"); P.cleanUp(); assert.equal(rows().length, 2); assert.ok(!rows().some((x) => x.hash === oldest)); assert.equal(files().length, 2);
  P.cleanUp(Date.now() + 31 * DAY); assert.equal(rows().length, 0); assert.equal(files().length, 0);
  // Removed there, removed here. Only out of order there: the copy stays
  await get(at("/old")); const age = () => db.run("UPDATE outside_pictures SET fetched_at = ?", Date.now() - 31 * DAY), settle = () => new Promise((ok) => setTimeout(ok, 80));
  age(); answer = { status: 500 }; assert.equal((await get(at("/old"))).status, 200); await settle(); assert.equal((await get(at("/old"))).status, 200);
  age(); answer = { status: 404 }; await get(at("/old")); await settle(); assert.equal((await get(at("/old"))).status, 404); assert.equal(files().length, 0); answer = {};
  // Files and the list don't agree, as after restoring a backup
  P.empty(); await get(at("/a")); db.run("DELETE FROM outside_pictures"); P.reconcile(); assert.equal(files().length, 0);
  await get(at("/a")); const { rmSync } = await import("node:fs"); rmSync(join(config.filesDir, "outside"), { recursive: true }); assert.equal((await get(at("/a"))).status, 200);
  const page = (await admin.get("/admin/pictures")).text; assert.match(page, /1 copy at the moment/); await admin.post("/admin/pictures/empty"); assert.equal(rows().length, 0);
});

test("Off again: old addresses still lead to the picture", async () => {
  await admin.post("/admin/pictures", { size: "100" }); const r = await get(pic); assert.equal(r.status, 302); assert.equal(r.location, pic); assert.match((await guest.get(`/topic/${topic}`)).text, /<img src="https:\/\/pics/);
});
