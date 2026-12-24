import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync, crc32 } from "node:zlib";
import type { AddressInfo } from "node:net";
import { Browser, listen } from "./browser.ts";

const dir = mkdtempSync(join(tmpdir(), "denofy-"));
Object.assign(process.env, { FORUM_DB: ":memory:", FILES_DIR: dir });
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const F = await import("../src/forum.ts");
const files = await import("../src/files.ts");
const D = await import("../src/drafts.ts");
const L = await import("../src/links.ts");
const { publicAddress } = await import("../src/fetch.ts");
const { readImage } = await import("../src/images.ts");
const { renderMarkdown } = await import("../src/markdown.ts");
const { highlight } = await import("../src/highlight.ts");

const PW = "a-long-test-password", DAY = 86400_000;
const guest = new Browser(), admin = new Browser(), anna = new Browser(), ben = new Browser();
const uid = (n: string) => db.value("SELECT id FROM users WHERE username = ?", n) as number;
const md = (s: string) => renderMarkdown(s, () => undefined).html;

const chunk = (type: string, data: Buffer) => { const b = Buffer.concat([Buffer.from(type), data]), n = Buffer.alloc(4), c = Buffer.alloc(4); n.writeUInt32BE(data.length); c.writeUInt32BE(crc32(b)); return Buffer.concat([n, b, c]); };
function png(extra: Buffer[] = []) {
  const head = Buffer.alloc(13); head.writeUInt32BE(3, 0); head.writeUInt32BE(2, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), ...extra, chunk("IDAT", deflateSync(Buffer.alloc(20))), chunk("IEND", Buffer.alloc(0))]);
}
const seg = (m: number, d: Buffer) => { const h = Buffer.from([0xff, m, 0, 0]); h.writeUInt16BE(d.length + 2, 2); return Buffer.concat([h, d]); };
function jpg(turn = 6) {
  const tiff = Buffer.from("4d4d002a00000008000101120003000000010006000000000000", "hex"); tiff[19] = turn;
  return Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe0, Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0", "latin1")), seg(0xe1, Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff, Buffer.from("GPS 51.5N Canon")])),
    seg(0xe1, Buffer.from("http://ns.adobe.com/xap/1.0/\0 GPS")), seg(0xfe, Buffer.from("GPS comment")), seg(0xc0, Buffer.from([8, 0, 40, 0, 30, 1, 1, 0x11, 0])), seg(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0])),
    Buffer.from([1, 2, 0xff, 0, 3, 0xff, 0xd0, 4]), Buffer.from([0xff, 0xd9]), Buffer.from("trailing video with GPS")]);
}
const upload = (b: Browser, name: string, data: Buffer) => b.send("POST", `/files?name=${encodeURIComponent(name)}`, data, { accept: "application/json" });
const mark = async (b: Browser, name = "pic.png", data = png()) => { const r = await upload(b, name, data); assert.equal(r.status, 200, r.text); return JSON.parse(r.text).markdown as string; };
const link = (m: string) => /\((.*)\)/.exec(m)![1];
let open = 0, hidden = 0;

before(async () => {
  await listen(server);
  await admin.post("/setup", { username: "Boss", email: "boss@mail.example", password: PW });
  for (const [b, n] of [[anna, "Anna"], [ben, "Ben"]] as const) await b.post("/register", { username: n, email: `${n}@mail.example`, password: PW });
  const all = Object.fromEntries(["1-view", "2-view", "2-topic", "2-reply"].map((r) => [`r-${r}`, "on"]));
  await admin.post("/admin/forums/new", { type: "forum", title: "Open", ...all });
  await admin.post("/admin/forums/new", { type: "forum", title: "Hidden" });
  [open, hidden] = db.all("SELECT id FROM nodes ORDER BY id").map((n) => n.id);
});
after(() => { server.close(); server.closeAllConnections(); rmSync(dir, { recursive: true, force: true }); });

test("Photos lose place, camera and hidden extras, but not their orientation", () => {
  const j = readImage(jpg())!;
  assert.doesNotMatch(j.data.toString("latin1"), /GPS|Canon|adobe/);
  assert.deepEqual([j.width, j.height], [40, 30]); // turned by 90 degrees
  assert.equal(readImage(j.data)!.data.equals(j.data), true); // orientation survives a second pass
  assert.equal(readImage(jpg(1))!.data.includes("Exif"), false);
  const p = readImage(png([chunk("tEXt", Buffer.from("Comment\0GPS")), chunk("eXIf", Buffer.from("GPS")), chunk("gAMA", Buffer.alloc(4))]))!;
  assert.doesNotMatch(p.data.toString("latin1"), /GPS/);
  assert.match(p.data.toString("latin1"), /gAMA/);
  const g = Buffer.concat([Buffer.from("GIF89a\x02\0\x01\0\x80\0\0", "latin1"), Buffer.alloc(6), Buffer.from([0x21, 0xfe, 3]), Buffer.from("GPS"), Buffer.from([0]), Buffer.from([0x2c, 0, 0, 0, 0, 2, 0, 1, 0, 0, 2, 2, 0x44, 1, 0, 0x3b])]);
  assert.doesNotMatch(readImage(g)!.data.toString("latin1"), /GPS/);
  const riff = (t: string, d: Buffer) => { const h = Buffer.alloc(8); h.write(t); h.writeUInt32LE(d.length, 4); return Buffer.concat([h, d, Buffer.alloc(d.length & 1)]); };
  const x = Buffer.from([0x0c, 0, 0, 0, 9, 0, 0, 4, 0, 0]);
  const w = readImage(riff("RIFF", Buffer.concat([Buffer.from("WEBP"), riff("VP8X", x), riff("VP8L", Buffer.from([0x2f, 9, 0, 1, 0])), riff("EXIF", Buffer.from("GPS"))])))!;
  assert.doesNotMatch(w.data.toString("latin1"), /GPS|EXIF/);
  assert.deepEqual([w.width, w.height, w.data[20]], [10, 5, 0]);
  for (const b of [jpg(), png()]) for (let n = 0; n < b.length; n += 3) { try { readImage(b.subarray(0, n)); } catch (e) { assert.match((e as Error).message, /damaged/, `cut at ${n}`); } }
});

test("Uploads: only allowed types, sizes and members", async () => {
  assert.match((await upload(guest, "a.png", png())).location, /^\/login/);
  for (const [name, data] of [["a.html", Buffer.from("<script>")], ["a.svg", Buffer.from("<svg>")], ["a.png", Buffer.from("no image")], ["a", Buffer.from("x")], ["a.pdf", Buffer.alloc(0)]] as const) assert.equal((await upload(anna, name, data)).status, 422, name);
  await admin.post("/admin/groups/2/limits", { file: "1", quota: "1" });
  assert.equal((await anna.post("/admin/groups/2/limits", { file: "99", quota: "99" })).status, 403);
  assert.match((await upload(anna, "big.pdf", Buffer.alloc(1024 * 1024 + 1000))).text, /too large/);
  await mark(anna, "a.pdf", Buffer.alloc(700_000));
  assert.match((await upload(anna, "b.pdf", Buffer.alloc(700_000))).text, /storage is full/);
  await admin.post("/admin/groups/2/limits", { file: "0", quota: "0" });
  assert.match((await upload(anna, "a.png", png())).text, /can't upload/);
  await admin.post("/admin/groups/2/limits", { file: "8", quota: "50" });
  await admin.post("/admin", { name: "F", editMinutes: "0", linkPreviews: "1", fileTypes: "pdf, HTML, exe, .txt, svg" });
  assert.deepEqual(files.fileTypes(), ["pdf", "txt"]);
  assert.match(await mark(anna, "../../etc/pass]wd.png"), /^!\[passwd\.png\]\(\/file\/[\w-]{22}\.png\)$/);
});

test("Upload without JavaScript", async () => {
  const form = Buffer.concat([Buffer.from('--XX\r\nContent-Disposition: form-data; name="file"; filename="möbel.png"\r\nContent-Type: image/png\r\n\r\n'), png(), Buffer.from("\r\n--XX--\r\n")]);
  const r = await anna.send("POST", "/files", form, { "content-type": "multipart/form-data; boundary=XX" });
  assert.equal(r.status, 303);
  assert.match((await anna.get(r.location)).text, /!\[möbel\.png\]/);
  assert.equal((await anna.send("POST", "/files", Buffer.from("--XX\r\njunk"), { "content-type": "multipart/form-data; boundary=XX" })).status, 422);
});

test("A file can be opened by those who can read the post, and nobody else", async () => {
  const m = await mark(anna), at = link(m);
  assert.equal((await anna.get(at)).status, 200);
  for (const b of [ben, guest, admin]) assert.equal((await b.get(at)).status, 404);
  await ben.post("/new-topic", { forum: String(open), title: "Stolen link", body: m }); // knowing the address isn't enough
  assert.equal((await guest.get(at)).status, 404);
  const t = F.createTopic(open, uid("Anna"), "With a picture", m);
  const r = await guest.get(at);
  assert.equal(r.status, 200);
  assert.equal(r.headers["content-type"], "image/png");
  assert.match(r.headers["content-security-policy"], /sandbox/);
  assert.match((await guest.get(`/topic/${t}`)).text, /<a class="pic"[^>]*><img src="\/file\/[^"]+" alt="pic\.png" width="3" height="2"/);
  assert.match((await guest.get(`/topic/${t}`)).text, /og:image" content="http:\/\/localhost:8000\/file\//);
  F.setTopicDeleted(db.get("SELECT * FROM topics WHERE id = ?", t)!, true);
  for (const b of [guest, ben, anna]) assert.equal((await b.get(at)).status, 404);
  assert.equal((await admin.get(at)).status, 200);

  const secret = link(await mark(admin));
  F.createTopic(hidden, uid("Boss"), "Secret", `![](${secret})`);
  assert.equal((await anna.get(secret)).status, 404);
  const pm = await mark(anna);
  F.startConversation(uid("Anna"), [uid("Ben")], "Hello", pm);
  assert.equal((await ben.get(link(pm))).status, 200);
  assert.equal((await admin.get(link(pm))).status, 404); // private stays private
  const doc = await mark(anna, "plan.pdf", Buffer.from("%PDF"));
  assert.match((await anna.get(link(doc))).headers["content-disposition"], /^attachment/);
  assert.equal((await anna.get(link(doc).replace(".pdf", ".html"))).status, 404);
});

test("Files are deleted by their owner, for good by moderators, and when unused", async () => {
  const m = await mark(anna), f = files.byKey(link(m).slice(6, 28))!;
  assert.equal((await ben.post(`/file/${f.key}/delete`)).status, 404);
  assert.equal((await anna.post(`/file/${f.key}/delete`)).status, 303);
  assert.equal((await anna.get(link(m))).status, 404);
  assert.ok(readdirSync(join(dir, "trash")).length); // for restored backups
  assert.ok(await files.read(f));
  files.cleanUp(Date.now() + 36 * DAY);
  assert.equal(readdirSync(join(dir, "trash")).filter((n) => n.startsWith(f.key)).length, 0);

  const kept = await mark(anna), drafted = await mark(anna), loose = await mark(anna);
  const t = F.createTopic(open, uid("Anna"), "Keeps it", kept);
  D.saveDraft(uid("Anna"), "new-topic", "", drafted);
  files.cleanUp(Date.now() + 8 * DAY);
  assert.deepEqual([kept, drafted, loose].map((x) => !!files.byKey(link(x).slice(6, 28))), [true, true, false]);
  const p = db.value("SELECT first_post_id FROM topics WHERE id = ?", t);
  assert.equal((await ben.post(`/post/${p}/files/delete`)).status, 404);
  assert.equal((await admin.post(`/post/${p}/files/delete`)).status, 303);
  assert.equal(existsSync(join(dir, link(kept).slice(6, 8).toLowerCase(), link(kept).slice(6))), false);
});

test("After a restore, files and database fit together again", async () => {
  const m = await mark(anna), f = files.byKey(link(m).slice(6, 28))!, lost = await mark(anna), l = files.byKey(link(lost).slice(6, 28))!;
  files.remove(f);
  db.run("INSERT INTO files (id, key, ext, user_id, name, mime, size, created_at, used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", f.id, f.key, f.ext, f.user_id, f.name, f.mime, f.size, f.created_at, f.used_at);
  db.run("DELETE FROM files WHERE id = ?", l.id); // uploaded after the backup
  files.reconcile();
  const trash = readdirSync(join(dir, "trash")).join();
  assert.ok(!trash.includes(f.key) && trash.includes(l.key));
  assert.equal((await anna.get(link(m))).status, 200);
});

test("Markdown: tables, spoilers, code, videos", () => {
  assert.match(md("| a | b |\n|---|--:|\n| 1 \\| 2 | **x** |\n\nafter"), /<th>a<\/th><th class="end">b<\/th>.*<td>1 \| 2<\/td><td class="end"><strong>x<\/strong><\/td>.*<p>after/s);
  assert.doesNotMatch(md("a | b\nc | d"), /table/);
  assert.match(md("::: spoiler The <end>\n**He** wins\n\n::: spoiler\ninner\n:::\n:::\nafter"), /<details class="spoiler"><summary>The &lt;end&gt;<\/summary><p><strong>He<\/strong> wins<\/p>\n<details.*Spoiler<\/summary><p>inner<\/p>\n<\/details>\n<\/details>\n<p>after/);
  assert.equal(highlight('let a = "<b>"; // x', "js"), '<span class="h-k">let</span> a = <span class="h-s">&quot;&lt;b&gt;&quot;</span>; <span class="h-c">// x</span>');
  assert.equal(highlight("let <b>", "nonsense"), "let &lt;b&gt;");
  for (const lang of ["js", "py", "sh", "rb", "sql", "json", "html"]) for (const s of ['"', "'", "/*", "<!--", '"""', "`", "\\", "a#", "<a ", "1.", "if "]) {
    const t = performance.now(), code = s.repeat(20_000 / s.length);
    const out = highlight(code, lang);
    assert.ok(performance.now() - t < 500, `${lang} ${s}`);
    assert.doesNotMatch(out.replace(/<\/?span[^>]*>/g, ""), /[<>]/);
  }
  assert.match(md("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), /data-video="youtube:dQw4w9WgXcQ"/);
  assert.match(md("https://vimeo.com/76979871"), /data-video="vimeo:76979871"/);
  assert.doesNotMatch(md("https://evil.example/watch?v=dQw4w9WgXcQ") + md("see https://youtu.be/dQw4w9WgXcQ"), /data-video/);
  for (const s of ["|", "| a ", "::: spoiler\n", "|-", "|\n-|-\n"]) { const t = performance.now(); md(s.repeat(20_000 / s.length)); assert.ok(performance.now() - t < 500, s); }
});

test("Spoilers don't show up in search results or descriptions", async () => {
  const t = F.createTopic(open, 1, "About the film", "Good film\n\n::: spoiler\nThe butler did it\n:::\n\nWatch it");
  assert.equal(F.search(new (await import("../src/access.ts")).Access(null), { q: "butler" }, 5, 0).total, 0);
  assert.match((await guest.get(`/topic/${t}`)).text, /name="description" content="Good film Watch it"/);
});

test("Link previews never reach into the own network", async (ctx) => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.1.1", "169.254.169.254", "172.20.0.1", "100.64.0.1", "0.0.0.0", "::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "fe80::1", "fd00::1", "64:ff9b::7f00:1", "2002:7f00:1::", "224.0.0.1", "nonsense"]) assert.equal(publicAddress(ip), false, ip);
  for (const ip of ["8.8.8.8", "2606:4700:4700::1111"]) assert.equal(publicAddress(ip), true, ip);
  let calls = 0;
  const site = createServer((q, s) => {
    calls++;
    if (q.url === "/loop") return s.writeHead(302, { location: "/loop" }).end();
    if (q.url === "/file") return s.writeHead(200, { "content-type": "application/zip" }).end("x");
    s.writeHead(200, { "content-type": "text/html" }).end('<title>Old</title><meta property="og:title" content="A &amp; <b>B</b>"><meta name=description content="Some &#8220;text&#8221;">' + "x".repeat(1_700_000));
  });
  await new Promise<void>((ok) => site.listen(0, "127.0.0.1", ok));
  ctx.after(() => { site.close(); site.closeAllConnections(); });
  const port = String((site.address() as AddressInfo).port), own = { ports: [port], allowed: () => true };
  for (const u of [`http://127.0.0.1:${port}/`, `http://localhost:${port}/`]) await assert.rejects(L.fetchPage(u, { ports: [port] }));
  await assert.rejects(L.fetchPage(`http://127.0.0.1:${port}/`, { allowed: () => true })); // unusual port
  await assert.rejects(L.fetchPage("file:///etc/passwd"));
  assert.equal(calls, 0);
  await assert.rejects(L.fetchPage(`http://localhost:${port}/loop`, own));
  await assert.rejects(L.fetchPage(`http://localhost:${port}/file`, own));

  const url = `http://localhost:${port}/page`;
  const t = F.createTopic(open, 1, "A link", `Look:\n\n${url}`), secret = F.createTopic(hidden, 1, "Internal link", url + "?private");
  assert.equal(db.value("SELECT COUNT(*) FROM links WHERE url LIKE '%private'"), 0);
  await L.fetchLinks(F.renderAgain, own);
  assert.match((await guest.get(`/topic/${t}`)).text, /<div class="card"><a [^>]*>A &amp; &lt;b&gt;B&lt;\/b&gt;<\/a>/);
  assert.match(F.render(`http://localhost:8000/topic/${t}`).html, />A link<\/a>/);
  assert.doesNotMatch(F.render(`http://localhost:8000/topic/${secret}`).html, /Internal/);
  const before = calls;
  await L.fetchLinks(F.renderAgain, own);
  assert.equal(calls, before);
});

test("Drafts are private, follow the member and end with the post", async () => {
  await anna.post("/api/draft", { key: "new-topic", title: "Half a topic", body: "Unfinished" });
  assert.equal(JSON.parse((await anna.get("/api/draft?key=new-topic")).text).body, "Unfinished");
  assert.equal((await ben.get("/api/draft?key=new-topic")).text, "{}");
  assert.match((await anna.get("/drafts")).text, /Half a topic/);
  assert.match((await guest.get("/drafts")).location, /^\/login/);
  await anna.post("/api/draft", { key: "../etc", title: "", body: "x" });
  assert.equal(db.value("SELECT COUNT(*) FROM drafts WHERE key LIKE '%etc'"), 0);
  assert.equal((await anna.post("/new-topic", { forum: String(open), title: "Whole topic", body: "Finished" })).status, 303);
  assert.equal((await anna.get("/api/draft?key=new-topic")).text, "{}");
  await anna.post("/api/draft", { key: "new-topic", title: "", body: "Old" });
  D.cleanUp(Date.now() + 91 * DAY);
  assert.equal((await anna.get("/api/draft?key=new-topic")).text, "{}");
});

test("Own posts can only be changed for the time that was set", async () => {
  const t = F.createTopic(open, uid("Anna"), "Old post", "Text"), p = db.value("SELECT first_post_id FROM topics WHERE id = ?", t);
  db.run("UPDATE posts SET created_at = ? WHERE id = ?", Date.now() - 20 * 60_000, p);
  assert.equal((await anna.get(`/post/${p}/edit`)).status, 200);
  await admin.post("/admin", { name: "F", editMinutes: "15", linkPreviews: "1", fileTypes: "pdf, txt" });
  assert.equal((await anna.post(`/post/${p}/edit`, { title: "New title", body: "New" })).status, 403);
  assert.equal((await admin.get(`/post/${p}/edit`)).status, 200);
  await admin.post("/admin", { name: "F", editMinutes: "0", linkPreviews: "1", fileTypes: "pdf, txt" });
});

test("Scheduled topics: moderators only, at the right time, with the rights of that moment", async () => {
  const at = new Date(Date.now() + 2 * 3600_000).toISOString().slice(0, 16), v = { forum: String(open), title: "Later topic", body: "Soon", at, tz: "0" };
  assert.equal((await anna.post("/new-topic", v)).status, 403);
  assert.equal((await admin.post("/new-topic", { ...v, at: "2001-01-01T00:00" })).status, 422);
  assert.equal((await admin.post("/new-topic", v)).location, "/drafts");
  const s = db.get("SELECT * FROM scheduled")!;
  assert.equal(s.publish_at, Date.parse(at + "Z"));
  for (const path of [`/scheduled/${s.id}`]) assert.equal((await anna.get(path)).status, 404);
  assert.equal((await anna.post(`/scheduled/${s.id}/publish`)).status, 404);
  D.publishDue();
  assert.doesNotMatch((await guest.get(`/forum/${open}`)).text, /Later topic/);
  await admin.post("/new-topic", { ...v, scheduled: String(s.id), title: "Later, changed", tz: "-60" });
  assert.equal(db.value("SELECT publish_at FROM scheduled"), Date.parse(at + "Z") - 3600_000);
  D.publishDue(Date.now() + 3 * 3600_000);
  assert.match((await guest.get(`/forum/${open}`)).text, /Later, changed/);
  D.schedule(uid("Anna"), open, "Not allowed", "x", {}, 1);
  D.publishDue();
  assert.match(db.value("SELECT error FROM scheduled"), /no longer have the rights/);
});

test("Similar topics and questions of a forum", async () => {
  F.createTopic(open, 1, "Printer shows error code 42", "x"); F.createTopic(hidden, 1, "Printer in the staff room", "x");
  const list = (await anna.get(`/api/similar?q=${encodeURIComponent('My printer "error"* OR (')}`)).text;
  assert.match(list, /error code 42/);
  assert.doesNotMatch(list, /staff room/);
  await admin.post(`/admin/forums/${open}`, { type: "forum", title: "Open", hint: "Search <first>", questions: "Which device? *\n\nWhat have you tried?", ...Object.fromEntries(["1-view", "2-view", "2-topic", "2-reply"].map((r) => [`r-${r}`, "on"])) });
  const form = (await anna.get(`/new-topic?forum=${open}`)).text;
  assert.match(form, /Search &lt;first&gt;/);
  assert.match(form, /name="a0"[^>]* required/);
  const v = { forum: String(open), title: "It is broken", body: "Please help" };
  const r = await anna.post("/new-topic", { ...v, a1: "Everything" });
  assert.equal(r.status, 422);
  assert.match(r.text, /Everything<\/textarea>/);
  assert.equal((await anna.post("/new-topic", { ...v, a0: "Model 5" })).status, 303);
  assert.equal(db.value("SELECT body FROM posts ORDER BY id DESC LIMIT 1"), "**Which device?**\n\nModel 5\n\nPlease help");
});

test("Export and account deletion include files and drafts", async () => {
  const m = await mark(ben), loose = await mark(ben);
  F.createTopic(open, uid("Ben"), "Ben's picture", m);
  await ben.post("/api/draft", { key: "new-topic", title: "", body: "Ben's draft" });
  assert.match((await ben.get("/account/data")).text, /Ben's draft/);
  assert.match((await ben.get("/account/data")).text, /"files":\s*\[\s*\{/);
  await ben.post("/account/delete", { confirm: PW, posts: "on" });
  assert.equal(files.byKey(link(loose).slice(6, 28)), undefined);
  assert.equal(db.value("SELECT COUNT(*) FROM drafts WHERE body LIKE 'Ben%'"), 0);
});
