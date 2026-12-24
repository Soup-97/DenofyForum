/** Topics from RSS and Atom feeds. */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { Browser, listen } from "./browser.ts";

process.env.FORUM_DB = ":memory:";
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const I = await import("../src/incoming.ts");
const { readFeed, toMarkdown, plainText } = await import("../src/feed-reader.ts");
const { render } = await import("../src/forum.ts");
const { signups } = await import("../src/auth.ts");

const PW = "a-long-test-password", admin = new Browser(), anna = new Browser(), guest = new Browser(), MIN = 60_000;
let answer: { status?: number; type?: string; body?: string | Buffer; headers?: Record<string, string> } = {}, asked: IncomingMessage[] = [], site = "";
const other = createServer((q, r) => { asked.push(q); r.writeHead(answer.status ?? 200, { "Content-Type": answer.type ?? "application/rss+xml", ...answer.headers }); r.end(answer.body ?? ""); });
const item = (n: number | string, extra = "") => `<item><title>Entry ${n}</title><link>https://news.example/${n}</link><guid>id-${n}</guid><description>Text ${n}</description>${extra}</item>`;
const rss = (...items: string[]) => `<?xml version="1.0"?><rss version="2.0"><channel><title>News</title><link>https://news.example/</link>${items.join("")}</channel></rss>`;
const uid = (n: string) => db.value("SELECT id FROM users WHERE username = ?", n) as number, feed = () => db.get("SELECT * FROM feeds ORDER BY id DESC")!;
const titles = () => db.all("SELECT title FROM topics ORDER BY id").map((t) => t.title);
const add = (x: Record<string, string> = {}) => admin.post("/admin/feeds/new", { url: site, forum: "2", name: "Boss", prefix: "", minutes: "60", first: "3", ...x });

before(async () => {
  await listen(server);
  await new Promise<void>((ok) => other.listen(0, "127.0.0.1", ok)); site = `http://127.0.0.1:${(other.address() as any).port}/feed`;
  await admin.post("/setup", { username: "Boss", email: "boss@x.example", password: PW }); await anna.post("/register", { username: "Anna", email: "anna@x.example", password: PW }); signups.clear("127.0.0.1");
  db.run("DELETE FROM topics"); db.run("DELETE FROM nodes"); db.run("INSERT INTO nodes (id, type, title, position) VALUES (1, 'category', 'C', 1)"); db.run("INSERT INTO nodes (id, parent_id, type, title, position) VALUES (2, 1, 'forum', 'News', 1), (3, 1, 'forum', 'Team', 2)"); db.run("INSERT INTO permissions (group_id, node_id, view, topic, reply, moderate) SELECT id, 3, 1, 0, 0, 0 FROM groups WHERE is_admin = 0");
});
after(() => { for (const s of [server, other]) { s.close(); s.closeAllConnections(); } });

test("Only administrators, and never into the own network", async () => {
  for (const path of ["/admin/feeds", "/admin/feeds/new"]) { assert.equal((await guest.get(path)).status, 303); assert.equal((await anna.get(path)).status, 403); }
  assert.equal((await anna.post("/admin/feeds/new", { url: site })).status, 403);
  answer = { body: rss(item(1)) }; asked = [];
  for (const url of [site, "http://localhost/feed", "http://[::1]/feed", "http://169.254.169.254/latest", "file:///etc/passwd", "ftp://x.example/", "nonsense"]) assert.equal((await add({ url })).status, 422, url);
  assert.equal(asked.length, 0); assert.equal(db.value("SELECT COUNT(*) FROM feeds"), 0);
  // A public address must not lead inside either: every step is checked
  const { fetchFile } = await import("../src/fetch.ts"); const port = new URL(site).port; answer = { status: 302, headers: { Location: "http://127.0.0.2:1/" } };
  await assert.rejects(fetchFile(site, { max: 1000, allowed: (ip) => ip === "127.0.0.1", ports: [port] }), /not allowed/);
  answer = { status: 302, headers: { Location: site } }; await assert.rejects(fetchFile(site, { max: 1000, allowed: () => true, ports: [port] }), /Too many redirects/);
  answer = { body: "x".repeat(5000) }; await assert.rejects(fetchFile(site, { max: 1000, allowed: () => true, ports: [port] }), /too large/);
  Object.assign(I.rules, { allowed: () => true, ports: [port] });
});

test("New entries become topics, once", async () => {
  answer = { body: rss(...[9, 8, 7, 6, 5].map((n) => item(n))), headers: { ETag: '"a"' } };
  const look = await add({ try: "1" }); assert.equal(look.status, 200); assert.match(look.text, /has 5 entries/); assert.match(look.text, /Entry 9/); assert.equal(db.value("SELECT COUNT(*) FROM feeds"), 0);
  assert.match((await add({ name: "Nobody" })).text, /no member with this name/); assert.match((await add({ name: "Anna", forum: "3" })).text, /may not start topics/);
  assert.equal((await add({ prefix: "News:" })).status, 303); assert.deepEqual(titles(), ["News: Entry 7", "News: Entry 8", "News: Entry 9"], "the newest three, oldest first");
  assert.match((await add()).text, /already leads/);
  const f = feed(); assert.equal(f.etag, '"a"'); assert.ok(f.next_at > Date.now() + 59 * MIN);
  const page = (await guest.get(`/topic/${db.value("SELECT MAX(id) FROM topics")}`)).text; assert.match(page, /Text 9/); assert.match(page, /Source: <a href="https:\/\/news\.example\/9" rel="nofollow ugc noopener"/);
  // Not due yet, then due, with the question whether anything is new
  asked = []; await I.readDue(); assert.equal(asked.length, 0);
  await I.readDue(Date.now() + 61 * MIN); assert.equal(asked[0].headers["if-none-match"], '"a"'); assert.equal(titles().length, 3);
  // Another number for a known entry, a changed text, and the same entry twice in one feed
  answer = { body: rss(item(10), item(10), item(9).replace("id-9", "id-999"), item(8).replace("Text 8", "Better text")) };
  assert.equal(await I.readNow(f.id), 1); assert.equal(titles().at(-1), "News: Entry 10"); assert.equal(await I.readNow(f.id), 0);
  db.run("UPDATE topics SET deleted_at = 1 WHERE title = 'News: Entry 10'"); assert.equal(await I.readNow(f.id), 0, "a deleted topic doesn't come back");
  answer = { status: 304 }; assert.equal(await I.readNow(f.id), 0);
  // A flood arrives in portions
  answer = { body: rss(...Array.from({ length: 25 }, (_, i) => item(100 - i))), headers: { ETag: '"b"' } }; const n = titles().length;
  assert.deepEqual([await I.readNow(f.id), feed().etag, await I.readNow(f.id), await I.readNow(f.id), feed().etag, await I.readNow(f.id)], [10, "", 10, 5, '"b"', 0]); assert.equal(titles().length, n + 25);
  assert.match((await admin.get("/admin/feeds")).text, /Works/); assert.match((await admin.get(`/admin/feeds/${f.id}`)).text, /Entry 100/);
});

test("Errors are shown and slow the feed down", async () => {
  const f = feed();
  for (const [a, text] of [[{ status: 500 }, /answered with the error 500/], [{ body: "Hello" }, /not an RSS or Atom feed/], [{ type: "text/html", body: "<html><body>Nothing" }, /web page, not a feed/]] as const) { answer = a; await admin.post(`/admin/feeds/${f.id}/read`); assert.match((await admin.get(`/admin/feeds/${f.id}`)).text, text); assert.match((await admin.get("/admin/feeds")).text, /Failing/); }
  assert.equal(feed().fails, 3); assert.ok(feed().next_at > Date.now() + 200 * MIN);
  // The author loses the right to write there
  db.run("UPDATE feeds SET user_id = ?, forum_id = 3", uid("Anna")); answer = { body: rss(item(500)) }; await assert.rejects(I.readNow(f.id), /may not start topics/); db.run("UPDATE feeds SET user_id = ?, forum_id = 2", uid("Boss"));
  assert.equal(await I.readNow(f.id), 1); assert.equal(feed().error, ""); assert.equal(feed().fails, 0);
  // Off is possible even when it is broken
  answer = { status: 404 }; const same = { url: site, forum: "2", name: "Boss", minutes: "60" };
  assert.equal((await admin.post(`/admin/feeds/${f.id}`, { ...same, active: "on" })).status, 422); assert.equal((await admin.post(`/admin/feeds/${f.id}`, same)).status, 303); assert.equal(feed().active, 0);
  asked = []; await I.readDue(Date.now() + 90 * 86400_000); assert.equal(asked.length, 0);
  // A page that offers a feed
  answer = { type: "text/html", body: `<html><head><link rel="alternate" type="application/rss+xml" href="/rss.xml"></head>` }; assert.match((await add()).text, new RegExp(`value="${new URL("/rss.xml", site).href}"`));
  const n = titles().length; await admin.post(`/admin/feeds/${f.id}/delete`); assert.equal(db.value("SELECT COUNT(*) FROM feed_entries"), 0); assert.equal(titles().length, n);
});

test("Dialects of RSS and Atom", () => {
  const atom = readFeed(`<feed xmlns="http://www.w3.org/2005/Atom" xml:base="https://a.example/"><title type="html">A &amp;amp; B</title><link rel="self" href="https://a.example/feed"/><link href="https://a.example/"/>
    <entry><title>Old</title><id>1</id><updated>2020-01-01T00:00:00Z</updated><link rel="alternate" href="/old"/><content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml">With <b>bold</b> words</div></content></entry>
    <entry><title type="html">&lt;b&gt;New&lt;/b&gt; &amp;amp; shiny</title><id>2</id><updated>2024-01-01T00:00:00Z</updated><link href="https://a.example/new"/><summary>1 &lt; 2</summary></entry></feed>`, "https://a.example/feed");
  assert.equal(atom.title, "A & B"); assert.deepEqual(atom.entries.map((e) => [e.title, e.link]), [["New & shiny", "https://a.example/new"], ["Old", "https://a.example/old"]]); assert.equal(toMarkdown(atom.entries[1].html), "With **bold** words");
  const rdf = readFeed(`<rdf:RDF><channel><title>R</title></channel><item rdf:about="x"><title>One</title><link>https://r.example/1</link><content:encoded><![CDATA[<p>Hi</p>]]></content:encoded></item></rdf:RDF>`, ""); assert.deepEqual([rdf.title, rdf.entries[0].title, rdf.entries[0].html], ["R", "One", "<p>Hi</p>"]);
  // Not quite right: tags that aren't closed, HTML that isn't packed, a stray <
  const bad = readFeed(`<rss><channel><title>B</title><item><title>a < b</title><description>One<br>two <img src="/p.png"></p></description><guid isPermaLink="true">https://b.example/x</guid></item><item><title></title><description>No title here</description></item>`, "https://b.example/");
  assert.deepEqual(bad.entries.map((e) => e.title), ["a < b", "No title here"]); assert.equal(bad.entries[0].link, "https://b.example/x"); assert.equal(toMarkdown(bad.entries[0].html, "https://b.example/"), "One\ntwo ![](https://b.example/p.png)");
  assert.throws(() => readFeed("<html><body>x</body></html>", ""), /not an RSS/); assert.throws(() => readFeed("", ""), /not an RSS/);
});

test("HTML becomes Markdown, and nothing dangerous comes through", () => {
  const md = (s: string) => toMarkdown(s, "https://n.example/dir/");
  assert.equal(md("<h2>Head</h2><p>One <em>two</em></p><ul><li>a</li><li>b<ol><li>c</li></ol></li></ul><blockquote><p>q</p></blockquote><pre><code>x  = 1\ny</code></pre><hr><a href='x.html'>link</a>"),
    "### Head\n\nOne *two*\n\n- a\n- b\n  1. c\n\n> q\n\n```\nx  = 1\ny\n```\n\n---\n\n[link](https://n.example/dir/x.html)");
  assert.equal(md(`<img src="/a.png" alt="A [cat]"><img src="https://t.example/pixel.gif" width="1" height="1">`), "![A cat](https://n.example/a.png)");
  assert.equal(md(`<iframe src="https://www.youtube.com/embed/abcdefghijk"></iframe>`), "https://www.youtube.com/watch?v=abcdefghijk");
  for (const s of [`<script>alert(1)</script>ok`, `<style>p{}</style>ok`, `<a href="javascript:alert(1)">ok</a>`, `<a href="data:text/html,x">ok</a>`, `<svg onload=alert(1)><p>no</p></svg>ok`, `<p onclick="alert(1)">ok</p>`]) assert.equal(md(s), "ok", s);
  for (const s of [`&lt;img src=x onerror=alert(1)&gt;`, `<img src="https://x.example/&quot; onerror=&quot;alert(1)">`, `[x](javascript:alert(1))`, `<a href="https://x.example/)<script>">a](b</a>`]) assert.doesNotMatch(render(md(s)).html, /<script|<img[^>]*\sonerror=|href="javascript/i, s);
  // Nobody here is called by a name in a text from elsewhere
  assert.deepEqual(render(md("Hello @Anna and <b>@Anna</b>, write to anna@x.example or see https://x.example/@Anna")).mentions, []); assert.doesNotMatch(render(md("Hello @Anna")).html, /\\/); assert.match(md("<pre>@Anna</pre>"), /\n@Anna\n/);
  assert.doesNotMatch(render(md("::: spoiler<br>x")).html, /<details/); assert.equal(plainText("<b>a</b> &amp; <script>x</script>b"), "a & b");
});

test("Hostile feeds cost neither time nor memory", () => {
  const start = performance.now(), big = 300_000;
  const bomb = readFeed(`<!DOCTYPE lolz [<!ENTITY a "ha"><!ENTITY b "&a;&a;&a;"><!ENTITY x SYSTEM "file:///etc/passwd">]><rss><channel><item><title>&b; &x;</title></item></channel></rss>`, ""); assert.equal(bomb.entries[0].title, "&b; &x;", "own entities are not resolved");
  for (const s of ["<a ".repeat(big), "<!--".repeat(big), "<![CDATA[".repeat(big), "<b>".repeat(big), "<rss><item>".repeat(big), `<a "`.repeat(big), "<".repeat(big), "&#".repeat(big), "<!doctype x[".repeat(big), `<rss>${"<item><title>x</title>".repeat(big)}`, `<rss ${"a".repeat(big)}`, `<rss><item><link ${"x= ".repeat(big)}></item></rss>`])
    for (const f of [() => { try { readFeed(s, ""); } catch { /* no feed */ } }, () => toMarkdown(s), () => plainText(s)]) f();
  for (const s of ["<br>".repeat(50_000), " ".repeat(big) + "x", "<pre>" + " ".repeat(90_000) + "x</pre>", "<b><i>".repeat(20_000) + "x", "@".repeat(100_000), "http://@".repeat(12_000), "`".repeat(100_000), "- ".repeat(50_000), "<table><tr><td>".repeat(7000), "*_~".repeat(33_000), "<li>".repeat(25_000), "<p>a</p>".repeat(12_000), "\n".repeat(100_000)]) toMarkdown(s);
  assert.ok(performance.now() - start < 15_000, `${performance.now() - start} ms`);
});
