/** Gallery and downloads: albums, versions, ratings and everything that hangs on a post. */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { Browser, listen } from "./browser.ts";

const dir = mkdtempSync(join(tmpdir(), "denofy-attached-"));
Object.assign(process.env, { FORUM_DB: ":memory:", FILES_DIR: dir });
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const F = await import("../src/forum.ts");
const X = await import("../src/attached.ts");
const files = await import("../src/files.ts");
const { Access } = await import("../src/access.ts");
const { signups } = await import("../src/auth.ts");
const { explain } = await import("../src/explain.ts");
const { topicJson } = await import("../src/json.ts");
const { saveSettings } = await import("../src/settings.ts");
const { publish } = await import("../src/drafts.ts");
const { exportUser, deleteUser } = await import("../src/privacy.ts");

/** A few minutes pass before every test, so that nobody posts too fast. */
let ahead = 0;
const clock = Date.now;
Date.now = () => clock() + ahead;
const DAY = 86400_000, PW = "a-long-test-password", names = ["Mod", "Anna", "Ben", "Cleo", "Dora"] as const;
const guest = new Browser(), admin = new Browser(), b = Object.fromEntries(names.map((n) => [n, new Browser()])) as Record<(typeof names)[number], Browser>;
type Name = keyof typeof b;
const user = (n: string) => db.get("SELECT * FROM users WHERE username = ?", n)!, uid = (n: string) => user(n).id as number, access = (n?: string) => new Access(n ? user(n) : null);
const topic = (id: number) => db.get("SELECT * FROM topics WHERE id = ?", id)!, post = (id: number) => db.get("SELECT * FROM posts WHERE id = ?", id)!, node = (id: number) => db.get("SELECT * FROM nodes WHERE id = ?", id)!;
const titled = (s: string) => db.get("SELECT * FROM topics WHERE title = ?", s)!, lastPost = () => db.get("SELECT * FROM posts ORDER BY id DESC LIMIT 1")!;
const find = (q: string) => F.search(access(), { q }, 10, 0).hits.map((h) => h.title);
const ALL = ["1-view", "2-view", "2-topic", "2-reply", "3-view", "3-topic", "3-reply", "3-moderate"], TEAM = ["3-view", "3-topic", "3-reply", "3-moderate"];
const rights = (on: string[]) => Object.fromEntries(on.map((r) => [`r-${r}`, "on"]));
const area = async (kind: string, title: string, x = {}, on = ALL) => { const r = await admin.post("/admin/forums/new", { type: "forum", kind, title, ...rights(on), ...x }); assert.equal(r.status, 303, r.text); return db.value("SELECT MAX(id) FROM nodes") as number; };

const chunk = (type: string, data: Buffer) => { const c = Buffer.concat([Buffer.from(type), data]), n = Buffer.alloc(4), s = Buffer.alloc(4); n.writeUInt32BE(data.length); s.writeUInt32BE(crc32(c)); return Buffer.concat([n, c, s]); };
function png(width = 1200, height = 900) {
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.alloc(20))), chunk("IEND", Buffer.alloc(0))]);
}
const upload = (who: Browser, name: string, data: Buffer, small = "") => who.send("POST", `/files?${new URLSearchParams({ name, ...(small && { small }) })}`, data, { accept: "application/json" });
const file = async (who: Name, name = "a.zip", data = name.endsWith(".png") ? png() : Buffer.from("content")) => { const r = await upload(b[who], name, data); assert.equal(r.status, 200, r.text); return JSON.parse(r.text) as { key: string; href: string; image: boolean }; };
type Pairs = [string, string][];
/** Several values with the same name, as a form with boxes to tick sends them. */
const form = (who: Browser, path: string, x: Pairs) => who.send("POST", path, Buffer.from(new URLSearchParams(x).toString()), { "content-type": "application/x-www-form-urlencoded" });
const items = (postId: number) => X.itemsOf(postId).map((f) => [f.name, f.note]);
const sendAlbum = (who: Name, title: string, x: Pairs, forum = gallery) => form(b[who], "/new-topic", [["forum", String(forum)], ["title", title], ["body", ""], ["attached", "1"], ...x]);
const album = async (who: Name, title: string, pictures: { key: string }[], x: Pairs = [], forum = gallery) => { const r = await sendAlbum(who, title, [...pictures.map((p): [string, string] => ["item", p.key]), ...x], forum); assert.equal(r.status, 303, r.text); return titled(title); };
const offer = async (who: Name, title: string, x: Record<string, string>, forum = downloads) => { const r = await b[who].post("/new-topic", { forum: String(forum), title, body: "What it does", attached: "1", version: "1.0", link: "", ...x }); assert.equal(r.status, 303, r.text); return titled(title); };
const status = async (who: Browser, ...paths: string[]) => { const out: number[] = []; for (const x of paths) out.push((await who.get(x)).status); return out; };
let gallery = 0, downloads = 0, open = 0, tool = 0;

before(async () => {
  await listen(server);
  await admin.post("/setup", { username: "Boss", email: "boss@x.example", password: PW });
  for (const n of names) { await b[n].post("/register", { username: n, email: `${n}@x.example`, password: PW }); signups.clear("127.0.0.1"); }
  db.run("UPDATE users SET email_verified_at = 1"); db.run("UPDATE users SET group_id = 3 WHERE username = 'Mod'");
  saveSettings({ holdLinks: "0" });
  open = await area("", "Questions"); gallery = await area("gallery", "Pictures"); downloads = await area("downloads", "Tools", { support: "", guests: "on" });
});
test.beforeEach(() => { ahead += 5 * 60_000; });
after(() => { server.close(); server.closeAllConnections(); rmSync(dir, { recursive: true, force: true }); });

test("An album needs pictures, and only one's own", async () => {
  const page = (await b.Anna.get(`/new-topic?forum=${gallery}`)).text;
  assert.match(page, /data-attach="pictures"/); assert.doesNotMatch(page, /<textarea id="f-body"[^>]* required/);
  assert.match((await b.Anna.post("/new-topic", { forum: String(gallery), title: "Summer", body: "" })).text, /asks for a few more things/);
  assert.match((await sendAlbum("Anna", "Summer", [])).text, /needs at least one picture/);
  const his = await file("Ben", "ben.png"), zip = await file("Anna", "a.zip"), mine = await file("Anna", "one.png");
  assert.match((await sendAlbum("Anna", "Summer", [["item", his.key]])).text, /isn&#39;t yours/);
  assert.match((await sendAlbum("Anna", "Summer", [["item", zip.key]])).text, /Only pictures fit/);
  assert.match((await sendAlbum("Anna", "Summer", [["item", mine.key], [`note-${mine.key}`, "x".repeat(201)]])).text, /at most 200 characters/);
  assert.match((await b.Anna.get(`/new-topic?forum=${gallery}`)).text, new RegExp(`<noscript>[\\s\\S]*name="item" value="${mine.key}"[\\s\\S]*name="note-${mine.key}"`), "without JavaScript, uploaded files can be ticked");
});

test("An album has an order, captions and a cover", async () => {
  const [one, two, three] = [await file("Anna", "one.png"), await file("Anna", "two.png"), await file("Anna", "three.png", png(300, 400))];
  const t = await album("Anna", "Summer", [one, two, three, two], [[`note-${one.key}`, "At the xylolake"]]);
  assert.deepEqual(items(t.first_post_id), [["one.png", "At the xylolake"], ["two.png", ""], ["three.png", ""]]);
  assert.deepEqual(find("xylolake"), ["Summer"], "captions can be found");
  const seen = (await guest.get(`/topic/${t.id}`)).text;
  assert.match(seen, /<ul class="album">/); assert.match(seen, /alt="At the xylolake"/); assert.match(seen, /alt="Picture 2 of 3"/); assert.match(seen, /"@type":"ImageGallery"/); assert.match(seen, new RegExp(`og:image" content="[^"]*${one.key}`));
  const list = (await guest.get(`/forum/${gallery}`)).text;
  assert.match(list, /<ul class="shelf">/); assert.match(list, new RegExp(`<img src="/file/${one.key}`)); assert.match(list, /3 pictures/);
  // Editing: the order as with JavaScript, then with numbers and a tick
  const edit = (x: Pairs, who: Name = "Anna") => form(b[who], `/post/${t.first_post_id}/edit`, [["title", "Summer"], ["body", ""], ["attached", "1"], ...x]);
  assert.equal((await edit([["item", three.key], ["item", one.key], ["item", two.key], [`note-${two.key}`, "Evening"], [`note-${one.key}`, "Quux"]])).status, 303);
  assert.deepEqual(items(t.first_post_id), [["three.png", ""], ["one.png", "Quux"], ["two.png", "Evening"]]);
  assert.deepEqual([find("xylolake"), find("quux")], [[], ["Summer"]]); assert.ok(post(t.first_post_id).edited_at, "other pictures are a change people can see");
  const now = (list: { key: string }[], at: number[]) => list.flatMap((f, i): Pairs => [["item", f.key], [`at-${f.key}`, String(at[i])]]), order = () => items(t.first_post_id).map((x) => x[0]).join();
  await edit(now([three, one, two], [1, 2, 1])); assert.equal(order(), "two.png,three.png,one.png", "from the third place to the first");
  await edit(now([two, three, one], [3, 2, 3])); assert.equal(order(), "three.png,one.png,two.png", "and back");
  await edit([...now([three, one, two], [1, 2, 3]), ["drop", three.key]]); assert.equal(order(), "one.png,two.png");
  assert.equal((await guest.get(three.href)).status, 404); assert.equal((await b.Anna.get(three.href)).status, 200, "what was taken out is still hers");
  assert.match((await edit([])).text, /needs at least one picture/); assert.equal((await edit([["item", one.key]], "Ben")).status, 403);
  // A moderator can sort and take out, but nobody adds pictures of others
  assert.match((await edit([["item", one.key], ["item", three.key]], "Mod")).text, /isn&#39;t yours/); assert.equal((await edit([["item", two.key], ["item", one.key]], "Mod")).status, 303);
  assert.equal(X.coverOf(t.first_post_id)!.name, "two.png");
  // Text and pictures change independently
  await b.Anna.post(`/post/${t.first_post_id}/edit`, { title: "Summer", body: "Now with words" }); assert.equal(items(t.first_post_id).length, 2);
});

test("Every picture has a page of its own", async () => {
  const [one, two] = [await file("Anna", "one.png"), await file("Anna", "two.png")], t = await album("Anna", "Pages", [one, two], [[`note-${two.key}`, "<b>Bold</b>"]]), at = `/picture/${t.first_post_id}`;
  const first = (await guest.get(`${at}/${one.key}`)).text, second = (await guest.get(`${at}/${two.key}`)).text;
  assert.match(first, /<h1>Pages</); assert.match(first, /Picture 1 of 2/); assert.match(first, /rel="next"/); assert.doesNotMatch(first, /rel="prev"/); assert.match(second, /<h1>&lt;b&gt;Bold/); assert.match(second, /rel="prev"/); assert.match(second, /content="noindex"/);
  assert.equal((await guest.get(`${at}/${"A".repeat(22)}`)).status, 404);
  F.setTopicDeleted(topic(t.id), true);
  assert.deepEqual([await status(guest, `${at}/${one.key}`, one.href), await status(b.Mod, `${at}/${one.key}`, one.href)], [[404, 404], [200, 200]]);
});

test("A browser may add a small copy for lists, and it shares the fate of the picture", async () => {
  const big = await file("Anna", "big.png"), sent = (who: Browser, data: Buffer, of = big.key) => upload(who, "small.png", data, of);
  assert.equal((await sent(b.Ben, png(640, 480))).status, 422); assert.equal((await sent(b.Anna, png(480, 640))).status, 422, "another shape"); assert.equal((await sent(b.Anna, png(1200, 900))).status, 422, "not small"); assert.equal((await sent(b.Anna, Buffer.from("text"))).status, 422);
  const r = await sent(b.Anna, png(640, 480)); assert.equal(r.status, 200, r.text); const small = JSON.parse(r.text);
  assert.equal((await sent(b.Anna, png(640, 480))).status, 422, "one is enough"); assert.equal((await sent(b.Anna, png(64, 48), small.key)).status, 422);
  assert.equal((await guest.get(small.href)).status, 404);
  assert.match((await sendAlbum("Anna", "Copy", [["item", small.key]])).text, /isn&#39;t yours/, "a copy is no picture of its own");
  const t = await album("Anna", "With a copy", [big]);
  assert.match((await guest.get(`/forum/${gallery}`)).text, new RegExp(`<img src="${small.href}"`)); assert.equal((await guest.get(small.href)).status, 200);
  assert.doesNotMatch((await b.Anna.get("/files")).text, /small\.png/);
  F.setTopicDeleted(topic(t.id), true); assert.equal((await guest.get(small.href)).status, 404);
  files.remove(files.byKey(big.key)!); assert.equal(files.byKey(small.key), undefined);
});

test("Pictures wait together with the text of a new member, and moderators see both", async () => {
  saveSettings({ approval: "99" });
  const f = await file("Cleo", "new.png");
  assert.match((await sendAlbum("Cleo", "My first", [["item", f.key], [`note-${f.key}`, "Judge me"]])).location, /^\/forum\//);
  const t = titled("My first");
  assert.deepEqual([...await status(guest, f.href), ...await status(b.Anna, f.href, `/picture/${t.first_post_id}/${f.key}`), ...await status(b.Cleo, f.href), ...await status(b.Mod, f.href)], [404, 404, 404, 200, 200]);
  const mod = (await b.Mod.get("/mod")).text; assert.match(mod, new RegExp(`/picture/${t.first_post_id}/${f.key}`)); assert.match(mod, /Judge me/);
  saveSettings({ approval: "0" });
  await b.Mod.post(`/topic/${t.id}/moderate`, { action: "restore" }); assert.equal((await guest.get(f.href)).status, 200); assert.doesNotMatch((await b.Mod.get("/mod")).text, /Judge me/);
  await b.Anna.post(`/post/${t.first_post_id}/report`, { reason: "Not nice at all" }); assert.match((await b.Mod.get("/mod")).text, /Judge me/, "a report without words shows what it is about");
});

test("A download has versions with files or a link", async () => {
  const send = (x: Record<string, string>) => b.Anna.post("/new-topic", { forum: String(downloads), title: "Hammer", body: "Drives nails", attached: "1", ...x });
  assert.match((await send({ version: "1.0" })).text, /Add a file, or enter a link/); assert.match((await send({ link: "https://a.example/x" })).text, /Enter the version/);
  for (const link of ["javascript:alert(1)", "//x.example", "https://"]) assert.match((await send({ version: "1.0", link })).text, /complete address/, link);
  const zip = await file("Anna", "hammer-1.zip"), t = await offer("Anna", "Hammer", { item: zip.key }); tool = t.id;
  const seen = (await guest.get(`/topic/${tool}`)).text;
  assert.match(seen, /<h2>Version 1\.0</); assert.match(seen, new RegExp(`href="${zip.href}" download`)); assert.match(seen, /Not rated yet/); assert.doesNotMatch(seen, /New version/);
  assert.match((await guest.get(`/forum/${downloads}`)).text, /<ul class="offers panel">[\s\S]*<span class="ver">1\.0</);
  // A new version
  const at = `/topic/${tool}/version`;
  assert.equal((await b.Ben.get(at)).status, 403); assert.match((await guest.get(at)).location, /^\/login/); assert.match((await b.Anna.get(at)).text, /The current one is 1\.0/);
  assert.match((await b.Anna.post(at, { version: "1.0", link: "https://a.example", body: "Same" })).text, /already exists/); assert.equal((await b.Anna.post(at, { version: "1.1", link: "https://a.example", body: "" })).status, 422);
  F.follow(uid("Ben"), tool, true); F.follow(uid("Dora"), tool, true);
  F.createReply(topic(tool), uid("Cleo"), "An ordinary comment");
  const zip2 = await file("Anna", "hammer-1.1.zip"), r = await b.Anna.post(at, { version: "1.1", item: zip2.key, link: "https://www.münchen.example/größer?a=1", body: "Lighter" });
  assert.equal(r.status, 303, r.text);
  const v = lastPost();
  assert.match(JSON.parse((await b.Ben.get("/api/news")).text).title, /^Anna published version 1\.1 of Hammer$/);
  for (const n of ["Ben", "Dora"] as const) assert.match((await b[n].get("/notifications")).text, /Anna published version 1\.1 of <b>Hammer/, "an unread comment doesn't hide it");
  const now = (await guest.get(`/topic/${tool}`)).text;
  assert.match(now, /<h2>Version 1\.1</); assert.match(now, /All versions \(2\)/); assert.match(now, /Get it from xn--mnchen/); assert.match(now, new RegExp(`href="/post/${v.id}">What`));
  const go = await guest.get(`/download/${v.id}`); assert.equal(go.status, 302); assert.equal(go.location, "https://www.xn--mnchen-3ya.example/gr%C3%B6%C3%9Fer?a=1");
  assert.equal((await guest.get(`/download/${t.first_post_id}`)).status, 404, "it has no link");
  // Old versions stay, a removed one is gone for everybody but moderators
  assert.equal((await guest.get(zip.href)).status, 200);
  await b.Mod.post(`/post/${v.id}/delete`, { reason: "Broken" });
  assert.match((await guest.get(`/topic/${tool}`)).text, /<h2>Version 1\.0</); assert.deepEqual([await status(guest, zip2.href, `/download/${v.id}`), await status(b.Mod, zip2.href)], [[404, 404], [200]]);
  await b.Mod.post(`/post/${v.id}/restore`);
  // Its author corrects it at any time, also where other posts can only be changed for a while
  saveSettings({ editMinutes: "1" }); ahead += 10 * 60_000;
  const edit = (x: Record<string, string>) => b.Anna.post(`/post/${v.id}/edit`, { body: "Lighter", attached: "1", item: zip2.key, link: "", ...x });
  assert.match((await edit({ version: "1.0" })).text, /already exists/); assert.equal((await edit({ version: "1.1b" })).status, 303); assert.deepEqual({ ...X.versionOf(v.id) }, { name: "1.1b", link: "" });
  saveSettings({ editMinutes: "0" });
});

test("Downloads are counted once a day per person, and not for the author", async () => {
  const zip = await file("Anna", "count.zip"), t = await offer("Anna", "Counter", { item: zip.key, link: "https://a.example/more" }), total = () => X.versionsOf(t.id)[0].downloads;
  for (const who of [guest, guest, b.Ben, b.Ben, b.Anna]) await who.get(zip.href);
  assert.equal(total(), 2); await b.Cleo.send("HEAD", zip.href); assert.equal(total(), 2);
  for (const who of [guest, guest, b.Ben, b.Anna]) await who.get(`/download/${t.first_post_id}`);
  assert.equal(total(), 4); ahead += DAY + 1; await guest.get(zip.href); assert.equal(total(), 5);
  // A corrected file doesn't start from zero
  const better = await file("Anna", "better.zip"), edit = (key: string) => b.Anna.post(`/post/${t.first_post_id}/edit`, { title: t.title, body: "What it does", attached: "1", version: "1.0", link: "https://a.example/more", item: key });
  await edit(zip.key); assert.equal(total(), 5); await edit(better.key); assert.equal(total(), 5);
  await guest.get(better.href); assert.equal(total(), 6); await b.Anna.post(`/file/${better.key}/delete`); assert.equal(total(), 6);
  const picture = await file("Ben", "p.png"), a = await album("Ben", "Not counted", [picture]); await guest.get(picture.href); assert.equal(X.itemsOf(a.first_post_id)[0].downloads, 0);
});

test("An area can keep its files for members, or for some groups", async () => {
  const id = await area("downloads", "Members only", { support: "" }), pack = await file("Anna", "icons.png"), zip = await file("Anna", "closed.zip");
  assert.doesNotMatch((await admin.get(`/admin/forums/${id}`)).text, /name="guests" checked/);
  const r = await form(b.Anna, "/new-topic", [["forum", String(id)], ["title", "Closed"], ["body", "Text"], ["attached", "1"], ["version", "1"], ["link", "https://secret.example/file"], ["item", zip.key], ["item", pack.key]]); assert.equal(r.status, 303, r.text);
  const t = titled("Closed"), all = (who: Browser) => status(who, zip.href, pack.href, `/download/${t.first_post_id}`);
  const page = (await guest.get(`/topic/${t.id}`)).text; assert.match(page, />Log in<\/a> to download/); assert.doesNotMatch(page, /secret\.example|closed\.zip/); assert.ok(!page.includes(pack.key), "no picture for link previews either");
  assert.match((await guest.get(zip.href)).location, /^\/login\?next=/); assert.deepEqual([await all(guest), await all(b.Ben)], [[303, 303, 303], [200, 200, 302]]);
  assert.ok(!(await guest.get(`/forum/${id}/feed`)).text.includes(pack.key));
  const row = F.topicList(access(), `t.id = ${t.id}`, "t.id", 1)[0], link = (a?: InstanceType<typeof Access>) => (topicJson(row, a) as any).versions[0].link;
  assert.deepEqual([link(), link(access("Ben"))], [null, "https://secret.example/file"]);
  // Members, too, can be refused. The author keeps access, also to files a moderator added
  db.run("INSERT INTO fine_rights (group_id, node_id, name, value) VALUES (2, ?, 'download', 0)", id);
  const mods = await file("Mod", "mods.zip"); await b.Mod.post(`/topic/${t.id}/version`, { version: "2", body: "By a moderator", item: mods.key });
  assert.deepEqual([await all(b.Ben), await all(b.Anna), await status(b.Anna, mods.href)], [[403, 403, 403], [200, 200, 302], [200]]); assert.match((await b.Ben.get(`/topic/${t.id}`)).text, /can&#39;t download files here/);
  assert.equal(explain(null, id, "download").yes, false); assert.equal(explain(user("Mod"), id, "download").yes, true);
  // Whoever can't open a file can't pass it on in a text of their own
  F.createTopic(open, uid("Ben"), "Look what I have", `[x](${zip.href})`); assert.equal((await guest.get(zip.href)).status, 303);
  await admin.post(`/admin/forums/${id}`, { type: "forum", kind: "downloads", title: "Members only", support: "", guests: "on", ...rights(ALL) }); assert.deepEqual(await all(guest), [200, 200, 302]);
});

test("Everybody rates once, and nobody their own work", async () => {
  const say = (who: Name, stars: string, body = "Works well") => b[who].post(`/topic/${tool}/reply`, { body, stars }), rating = () => { const r = X.ratingOf(tool); return [r.count, r.average]; };
  assert.doesNotMatch((await b.Anna.get(`/topic/${tool}`)).text, /name="stars"/); assert.equal((await say("Anna", "5")).status, 422);
  assert.match((await b.Ben.get(`/topic/${tool}`)).text, /name="stars" value="5"/);
  assert.equal((await say("Ben", "4")).status, 303); const his = lastPost(); assert.equal((await say("Dora", "1", "Bad")).status, 303); const hers = lastPost(); assert.deepEqual(rating(), [2, 2.5]);
  assert.match((await say("Ben", "5", "Again")).text, /or have done it already/); assert.equal((await say("Ben", "0", "Only words")).status, 303);
  assert.match((await b.Ben.get(`/topic/${tool}`)).text, new RegExp(`You gave it 4 stars[\\s\\S]*href="/post/${his.id}/edit"`));
  const seen = (await guest.get(`/topic/${tool}`)).text; assert.match(seen, /2\.5 of 5 stars, 2 ratings/); assert.match(seen, /How it was rated/); assert.match(seen, /<span class="stars s8"/);
  // Changing it, by its author only
  assert.match((await b.Ben.get(`/post/${his.id}/edit`)).text, /value="4" checked/); assert.doesNotMatch((await b.Mod.get(`/post/${his.id}/edit`)).text, /name="stars"/);
  await b.Mod.post(`/post/${his.id}/edit`, { body: "Works well", stars: "1" }); assert.deepEqual(rating(), [2, 2.5]); await b.Ben.post(`/post/${his.id}/edit`, { body: "Works well", stars: "5" }); assert.deepEqual(rating(), [2, 3]);
  // Removed and hidden posts don't count, and hiding one doesn't allow a second
  F.setPostDeleted(post(hers.id), topic(tool), uid("Mod"), true); assert.deepEqual(rating(), [1, 5]);
  F.setPostDeleted(post(hers.id), topic(tool), uid("Mod"), false); F.hide(post(hers.id), topic(tool)); assert.deepEqual(rating(), [1, 5]); assert.equal((await say("Dora", "5")).status, 422); F.setPostDeleted(post(hers.id), topic(tool), uid("Mod"), false);
  assert.equal((await b.Ben.post(`/topic/${F.createTopic(open, uid("Anna"), "No download", "Text")}/reply`, { body: "x", stars: "5" })).status, 422);
  await b.Ben.post(`/post/${his.id}/edit`, { body: "Works well", stars: "0" }); assert.deepEqual(rating(), [1, 1]); await b.Ben.post(`/topic/${tool}/reply`, { body: "On second thought", stars: "4" }); assert.deepEqual(rating(), [2, 2.5]);
});

test("Merged downloads keep versions and files, and count nobody twice", async () => {
  const other = await offer("Ben", "Mallet", { link: "https://b.example", version: "0.9" }), rate = (who: Name, stars: number) => F.createReply(topic(other.id), uid(who), "Rated", false, { stars });
  rate("Anna", 5); rate("Dora", 3); assert.equal(X.ratingOf(other.id).count, 2);
  F.mergeTopics(topic(other.id), topic(tool));
  assert.deepEqual(X.versionsOf(tool).map((v) => v.name), ["0.9", "1.1b", "1.0"]);
  assert.deepEqual([X.ratingOf(tool).count, X.ratingOf(tool).average], [2, 3.5], "the author's own is out, and of Dora's the latest counts");
  assert.equal((await guest.get(`/topic/${tool}`)).status, 200);
  // A version that moves takes its files along, wherever it goes
  const v = db.get("SELECT p.* FROM posts p JOIN versions v ON v.post_id = p.id WHERE v.name = '1.1b'")!, href = files.href(X.itemsOf(v.id)[0]);
  const moved = F.movePosts(topic(tool), [v.id], { title: "Split off", forumId: open }); assert.match((await guest.get(`/topic/${moved}`)).text, new RegExp(`href="${href}"`)); assert.equal((await guest.get(href)).status, 200);
  const secret = await area("", "Team", {}, TEAM); F.moveTopic(topic(moved), secret); assert.deepEqual([await status(b.Ben, href), await status(b.Mod, href)], [[404], [200]]);
});

test("Lists of downloads can be sorted", async () => {
  const id = await area("downloads", "Sorted", { support: "", guests: "on" }), raters = ["Anna", "Ben", "Cleo", "Dora"] as const;
  const make = async (title: string, clicks: number, stars: number[]) => { const t = await offer("Mod", title, { link: "https://a.example" }, id); db.run("UPDATE versions SET clicks = ? WHERE post_id = ?", clicks, t.first_post_id); stars.forEach((s, i) => F.createReply(t, uid(raters[i]), "Rated", false, { stars: s })); return t; };
  const beta = await make("Beta", 5, [5]), alpha = await make("alpha", 50, [5, 5, 4, 5]); await make("Gamma", 0, []); await make("Delta", 1, [1]);
  F.createReply(beta, uid("Mod"), "New", false, { items: [], version: { name: "2", link: "https://a.example" } });
  const order = async (sort: string) => [...(await guest.get(`/forum/${id}${sort && `?sort=${sort}`}`)).text.matchAll(/<h3><a href="[^"]*">(Beta|alpha|Gamma|Delta)</g)].map((m) => m[1]).join();
  assert.equal(await order(""), "Beta,Delta,Gamma,alpha", "those with the latest version first"); assert.equal(await order("rating"), "alpha,Beta,Gamma,Delta", "one perfect rating doesn't beat four good ones, and none is better than a bad one");
  assert.equal(await order("downloads"), "alpha,Beta,Delta,Gamma"); assert.equal(await order("title"), "alpha,Beta,Delta,Gamma"); assert.equal(await order("toString"), "Beta,Delta,Gamma,alpha");
  assert.match((await guest.get(`/forum/${id}?sort=rating`)).text, /sort=rating" aria-current="page"/); db.run("UPDATE topics SET pinned = 1 WHERE id = ?", alpha.id); assert.match(await order(""), /^alpha/);
  assert.match((await guest.get(`/forum/${downloads}?by=${uid("Anna")}`)).text, /Tools by Anna/); assert.match((await guest.get(`/member/${uid("Anna")}`)).text, new RegExp(`forum/${downloads}[^"]*\\?by=${uid("Anna")}`));
});

test("Questions about a download get a topic that follows its name", async () => {
  const id = await area("downloads", "With support", { support: String(open), guests: "on" }); assert.equal(node(id).support_id, open);
  const t = await offer("Anna", "Saw [big]", { link: "https://a.example" }, id), help = () => topic(topic(t.id).support_topic_id);
  assert.deepEqual([help().title, help().forum_id, help().user_id], ["Saw [big]", open, uid("Anna")]);
  assert.match((await guest.get(`/topic/${help().id}`)).text, new RegExp(`<a href="/topic/${t.id}"[^>]*>Saw \\(big\\)</a>`)); assert.match((await guest.get(`/topic/${t.id}`)).text, new RegExp(`href="/topic/${help().id}[^"]*">Questions and answers`));
  const edit = (title: string) => b.Anna.post(`/post/${t.first_post_id}/edit`, { title, body: "What it does" });
  await edit("Saw $& two"); assert.equal(help().title, "Saw $& two"); assert.match(post(help().first_post_id).body, /\[Saw \$& two\]/);
  await b.Mod.post(`/post/${help().first_post_id}/edit`, { title: "Ask about saws", body: "Here" }); await edit("Saw 3"); assert.equal(help().title, "Ask about saws", "a name of its own stays");
  // Merged into another topic, the link goes along. Those who can't read it don't learn of it
  const all = F.createTopic(open, uid("Mod"), "All about saws", "Text"); F.mergeTopics(help(), topic(all)); assert.equal(topic(t.id).support_topic_id, all);
  const team = await area("", "Team support", {}, TEAM); F.moveTopic(topic(all), team);
  assert.doesNotMatch((await guest.get(`/topic/${t.id}`)).text, /Questions and answers/); assert.match((await b.Mod.get(`/topic/${t.id}`)).text, /Questions and answers/);
  // One that waits gets it when it appears
  const waiting = F.createTopic(id, uid("Ben"), "Waits", "Text", { pending: true, attached: { items: [], version: { name: "1", link: "https://a.example" } } });
  assert.equal(topic(waiting).support_topic_id, null); F.setTopicDeleted(topic(waiting), false); assert.ok(topic(waiting).support_topic_id);
});

test("Nothing about private downloads reaches the support forum", async () => {
  const id = await area("downloads", "Private", { support: String(open), private: "on", guests: "on" }), count = () => db.value("SELECT COUNT(*) FROM topics WHERE forum_id = ?", open), before = count();
  const zip = await file("Anna", "private.zip"), t = await offer("Anna", "Secret tool", { item: zip.key }, id); assert.equal(count(), before); assert.equal(topic(t.id).support_topic_id, null);
  assert.deepEqual([await status(guest, zip.href), await status(b.Ben, zip.href, `/download/${t.first_post_id}`), await status(b.Mod, zip.href), await status(b.Anna, zip.href)], [[404], [404, 404], [200], [200]]);
  // One that was public before keeps its support topic, but new names stay inside
  const pub = await offer("Anna", "Was public", { link: "https://a.example" }, titled("Saw 3").forum_id), help = topic(pub.id).support_topic_id; F.moveTopic(topic(pub.id), id);
  await b.Anna.post(`/post/${pub.first_post_id}/edit`, { title: "Now secret", body: "What it does" }); assert.equal(topic(pub.id).title, "Now secret"); assert.equal(topic(help).title, "Was public");
  // Where everybody sees only their own topics, others couldn't ask
  const alone = await area("", "Own only", { private: "on" }); assert.doesNotMatch((await admin.get(`/admin/forums/${id}`)).text, /In Own only/);
  await admin.post(`/admin/forums/${id}`, { type: "forum", kind: "downloads", title: "Private", private: "on", support: String(alone), ...rights(ALL) }); assert.equal(node(id).support_id, null);
});

test("The API uploads, makes albums and publishes versions", async () => {
  const body = new URLSearchParams([["name", "Test"], ["days", "0"], ["current", PW], ["scope", "write"]]).toString();
  const keyOf = async (who: Name) => /dnf_[\w-]+/.exec((await b[who].send("POST", "/account/keys", Buffer.from(body))).text)![0], anna = await keyOf("Anna"), ben = await keyOf("Ben");
  const call = async (method: string, path: string, x?: unknown, key = anna) => { const r = await new Browser().send(method, "/api/v1" + path, x === undefined ? undefined : x instanceof Buffer ? x : Buffer.from(JSON.stringify(x)), { authorization: `Bearer ${key}` }); return { status: r.status, json: r.text ? JSON.parse(r.text) : undefined }; };
  const up = async (name: string, data: Buffer) => (await call("POST", `/files?name=${name}`, data)).json.key as string;
  const sent = await call("POST", "/files?name=a.png", png()); assert.equal(sent.status, 201, JSON.stringify(sent.json)); assert.match(sent.json.url, /^http.*\/file\/[\w-]{22}\.png$/); assert.match(sent.json.text, /^!\[a\.png\]/); assert.equal((await call("POST", "/files?name=a.exe", Buffer.from("MZ"))).status, 422);
  const two = await up("b.png", png()), pictures = (t: any) => t.pictures.map((p: any) => [p.name, p.caption]);
  assert.equal((await call("POST", "/topics", { forum: gallery, title: "By program" })).status, 422);
  let t = (await call("POST", "/topics", { forum: gallery, title: "By program", files: [sent.json.key, two], captions: ["First"] })).json;
  assert.deepEqual(pictures(t), [["a.png", "First"], ["b.png", ""]]); assert.equal(t.versions, undefined);
  t = (await call("PATCH", `/topics/${t.id}`, { files: [two, sent.json.key] })).json; assert.deepEqual(pictures(t), [["b.png", ""], ["a.png", "First"]], "captions stay with their picture");
  t = (await call("PATCH", `/topics/${t.id}`, { title: "Renamed" })).json; assert.equal(t.pictures.length, 2); assert.equal((await call("PATCH", `/topics/${t.id}`, { files: [] })).status, 422);
  const zip = await up("tool.zip", Buffer.from("x")), zip2 = await up("tool2.zip", Buffer.from("y"));
  let d = await call("POST", "/topics", { forum: downloads, title: "Program", text: "Text", version: "1.0", files: [zip], summary: "Short" }); assert.equal(d.status, 201, JSON.stringify(d.json));
  assert.deepEqual([d.json.versions.map((v: any) => [v.name, v.link, v.files.length]), d.json.rating], [[["1.0", null, 1]], { average: 0, count: 0 }]);
  const versions = `/topics/${d.json.id}/versions`, posts = `/topics/${d.json.id}/posts`;
  assert.equal((await call("POST", versions, { version: "2.0", text: "New", files: [zip2] }, ben)).status, 403); assert.equal((await call("POST", versions, { version: "1.0", text: "New", files: [zip2] })).status, 422);
  const v = await call("POST", versions, { version: "2.0", text: "New", files: [zip2], link: "https://a.example/2" }); assert.equal(v.status, 201, JSON.stringify(v.json)); assert.equal(v.json.version, "2.0"); assert.equal(v.json.files[0].name, "tool2.zip");
  assert.equal((await call("POST", posts, { text: "Good", stars: 6 }, ben)).status, 422); assert.equal((await call("POST", posts, { text: "Good", stars: 5 }, ben)).json.stars, 5); assert.equal((await call("POST", posts, { text: "Good", stars: 5 }, ben)).status, 403);
  d = await call("PATCH", `/topics/${d.json.id}`, { version: "1.0.1" }); assert.deepEqual(d.json.versions.map((x: any) => [x.name, x.link]), [["2.0", "https://a.example/2"], ["1.0.1", null]]); assert.deepEqual(d.json.rating, { average: 5, count: 1 }); assert.equal(d.json.summary, "Short");
  assert.equal((await call("POST", "/topics", { forum: downloads, title: "Too many", text: "Text", version: "1", files: Array(101).fill(zip) })).status, 422);
});

test("An album can wait for its time, and its pictures wait with it", async () => {
  const f = await file("Mod", "later.png"), at = new Date(Date.now() + 20 * DAY).toISOString().slice(0, 16), when: Pairs = [["at", at], ["tz", "0"]];
  const r = await sendAlbum("Mod", "Later", [["item", f.key], [`note-${f.key}`, "Snow"], ...when]); assert.equal(r.location, "/drafts", r.text);
  const s = db.get("SELECT * FROM scheduled")!; assert.match((await b.Mod.get(`/scheduled/${s.id}`)).text, /value="Snow"/); assert.equal((await b.Ben.get(f.href)).status, 404);
  files.cleanUp(Date.now() + 10 * DAY); assert.ok(files.byKey(f.key), "needed later, so not cleaned up");
  const id = publish(s); assert.deepEqual(items(topic(id).first_post_id), [["later.png", "Snow"]]); assert.equal((await guest.get(f.href)).status, 200);
  // Without its pictures it can't appear
  const g = await file("Mod", "gone.png"); await sendAlbum("Mod", "Lost", [["item", g.key], ...when]);
  await b.Mod.post(`/file/${g.key}/delete`); assert.equal(publish(db.get("SELECT * FROM scheduled")!), 0); assert.notEqual(db.value("SELECT error FROM scheduled"), "");
});

test("Unused files are cleaned up, used ones stay", async () => {
  const lone = await file("Ben", "lone.png"), used = await file("Ben", "used.png"), out = await file("Ben", "out.png"); await upload(b.Ben, "s.png", png(640, 480), used.key); await upload(b.Ben, "s.png", png(640, 480), lone.key);
  const t = await album("Ben", "Kept", [used, out]); await form(b.Ben, `/post/${t.first_post_id}/edit`, [["title", "Kept"], ["body", ""], ["attached", "1"], ["item", used.key]]);
  files.cleanUp(Date.now() + 8 * DAY);
  assert.deepEqual([lone, used, out].map((f) => !!files.byKey(f.key)), [false, true, false]); assert.ok(X.itemsOf(t.first_post_id)[0].small, "with its small copy");
});

test("Areas can change their kind later", async () => {
  const id = await area("gallery", "Changing"), save = (kind: string) => admin.post(`/admin/forums/${id}`, { type: "forum", kind, title: "Changing", ...rights(ALL) });
  const f = await file("Dora", "pic.png"), t = await album("Dora", "Moves on", [f], [[`note-${f.key}`, "Still here"]], id), edit = (body: string) => b.Dora.post(`/post/${t.first_post_id}/edit`, { title: "Moves on", body, attached: "1" });
  for (const kind of ["", "articles", "data", "downloads"]) {
    await save(kind); assert.deepEqual(await status(guest, `/topic/${t.id}`, `/forum/${id}`, `/topic/${t.id}/print`), [200, 200, 200], kind);
    assert.match((await guest.get(`/topic/${t.id}`)).text, /Still here/); assert.equal((await b.Dora.get(`/post/${t.first_post_id}/edit`)).status, 200);
  }
  await save(""); assert.equal((await edit("Words instead")).status, 303, "a forum doesn't insist on pictures"); assert.equal(items(t.first_post_id).length, 0);
  await save("gallery"); assert.equal((await edit("Other words")).status, 303, "nor does a gallery for topics from before");
  const old = topic(F.createTopic(open, uid("Dora"), "Plain topic", "Text")); F.moveTopic(old, downloads); assert.match((await guest.get(`/topic/${old.id}`)).text, /No version is available/); assert.equal((await b.Dora.post(`/post/${old.first_post_id}/edit`, { title: "Plain topic", body: "Other" })).status, 303);
  assert.equal((await b.Dora.post(`/topic/${old.id}/version`, { version: "1", link: "https://a.example", body: "Here it is" })).status, 303); assert.match((await guest.get(`/topic/${old.id}`)).text, /<h2>Version 1</);
});

test("Feeds show albums, and rules against spam read captions, versions and links", async () => {
  const f = await file("Dora", "feed.png"), t = await album("Dora", "In the feed", [f], [[`note-${f.key}`, "A & B"]]), caption = (note: string): Pairs => [["item", f.key], [`note-${f.key}`, note]];
  const edit = (note: string) => form(b.Dora, `/post/${t.first_post_id}/edit`, [["title", "In the feed"], ["body", ""], ["attached", "1"], ...caption(note)]);
  const feed = (await guest.get(`/forum/${gallery}/feed`)).text; assert.ok(feed.includes(`/file/${f.key}.png`)); assert.match(feed, /figcaption&gt;A &amp;amp; B/);
  await admin.post("/admin/rules", { kind: "word", pattern: "casinoword", action: "refuse" });
  assert.equal((await sendAlbum("Dora", "Harmless", caption("Best casinoword"))).status, 422); assert.equal((await edit("Best casinoword")).status, 422);
  assert.equal((await b.Dora.post(`/topic/${titled("Plain topic").id}/version`, { version: "casinoword", link: "https://a.example", body: "New" })).status, 422);
  saveSettings({ holdLinks: "99" });
  await b.Dora.post("/new-topic", { forum: String(downloads), title: "Linked", body: "Text", attached: "1", version: "1", link: "https://spam.example" }); assert.equal(titled("Linked").pending, 1, "links of new members wait");
  assert.equal((await edit("https://spam.example")).status, 422, "and can't be added afterwards"); saveSettings({ holdLinks: "0" });
});

test("Export and deletion include albums, versions and ratings", async () => {
  const out = JSON.stringify(exportUser(user("Anna")).albums_and_versions);
  assert.match(out, /"version":"1\.0"/); assert.match(out, /"caption":"<b>Bold/); assert.match(JSON.stringify(exportUser(user("Ben")).albums_and_versions), /"stars":4/); assert.doesNotMatch(JSON.stringify(exportUser(user("Ben")).files), /"s\.png"/);
  const id = uid("Ben"), kept = titled("Kept"), before = X.ratingOf(tool).count, href = files.href(X.itemsOf(kept.first_post_id)[0]);
  await deleteUser(user("Ben"), true);
  for (const t of ["versions", "ratings", "attachments", "file_uses"]) assert.equal(db.value(`SELECT COUNT(*) FROM ${t} WHERE post_id IN (SELECT id FROM posts WHERE user_id = ?)`, id), 0, t);
  assert.equal((await b.Mod.get(href)).status, 404); assert.equal(X.ratingOf(tool).count, before - 1); assert.equal(db.value("SELECT COUNT(*) FROM files WHERE user_id = ?", id), 0);
  assert.deepEqual(await status(guest, `/topic/${kept.id}`, `/forum/${gallery}`, `/forum/${downloads}`, `/topic/${tool}`), [200, 200, 200, 200]);
  // Without that wish, an album stays under another name
  const t = titled("In the feed"); await deleteUser(user("Dora"), false); assert.equal(items(t.first_post_id).length, 1); assert.equal((await guest.get(`/topic/${t.id}`)).status, 200);
  assert.deepEqual(db.all("SELECT message, stack FROM errors").map((e) => ({ ...e })), []);
});
