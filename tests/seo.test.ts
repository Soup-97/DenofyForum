import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { Browser, listen } from "./browser.ts";

Object.assign(process.env, { FORUM_DB: ":memory:", BASE_URL: "https://forum.example/" });
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const F = await import("../src/forum.ts");
const { plain, shorten } = await import("../src/seo.ts");

const PW = "a-long-test-password";
const guest = new Browser(), admin = new Browser();
let open = 0, hidden = 0, t = 0, secret = 0;
const post = (b: Browser, path: string, body: Record<string, string>) => b.post(path, body, { origin: "https://forum.example" });
const data = (page: string) => [...page.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map((m) => JSON.parse(m[1]));

before(async () => {
  await listen(server);
  await post(admin, "/setup", { username: "Boss", email: "boss@mail.example", password: PW });
  for (const [title, view] of [["Open & <free>", "on"], ["Hidden", ""]]) await post(admin, "/admin/forums/new", { type: "forum", title, description: "All about it", ...(view ? { "r-1-view": "on", "r-2-view": "on" } : {}) });
  [open, hidden] = db.all("SELECT id FROM nodes ORDER BY id").map((n) => n.id);
  t = F.createTopic(open, 1, "Fish & <chips>", "Look: ![pan](https://img.example/a.png?x=1&y=2) </script><script>alert(1)</script> and [home](/rules) \u0007");
  F.createReply(db.get("SELECT * FROM topics WHERE id = ?", t)!, 1, "> old quote\n\nThe answer");
  secret = F.createTopic(hidden, 1, "Secret plan", "Hush");
});
test("With https, browsers never ask without encryption again", async () => {
  assert.match((await guest.get("/")).headers["strict-transport-security"], /^max-age=\d+$/);
});
after(() => { server.close(); server.closeAllConnections(); });

test("Text for descriptions", () => {
  assert.equal(plain("<blockquote><p>old</p></blockquote><p>a &lt;b&gt;</p><p>c</p>"), "a <b> c");
  assert.equal(shorten("word ".repeat(60).trim()).length <= 160, true);
  assert.doesNotMatch(shorten("word ".repeat(60).trim()), /wor…|\s…/);
});

test("Topics: description, address, preview and structured data", async () => {
  const { text } = await guest.get(`/topic/${t}?new=1`);
  assert.match(text, /<link rel="canonical" href="https:\/\/forum\.example\/topic\/1-fish-chips">/);
  assert.match(text, /og:title" content="Fish &amp; &lt;chips&gt;"/);
  assert.match(text, /og:image" content="https:\/\/img\.example\/a\.png\?x=1&amp;y=2"/);
  assert.doesNotMatch(text, /noindex|<script>alert/);
  const [d, trail] = data(text);
  assert.equal(d["@type"], "DiscussionForumPosting");
  assert.match(d.text, /<\/script><script>alert/); // intact, but harmless
  assert.equal(d.author.name, "Boss");
  assert.ok(d.datePublished);
  assert.equal(d.comment.length, 1);
  assert.equal(d.comment[0].text, "The answer");
  assert.equal(trail.itemListElement.at(-1).name, "Fish & <chips>");
});

test("Only public content is listed", async () => {
  for (const path of ["/login", "/search?q=x", "/members", "/member/1", `/forum/${open}?label=9`]) assert.match((await guest.get(path)).text, path.includes("label") ? /canonical/ : /noindex/, path);
  assert.match((await admin.get(`/topic/${secret}`)).text, /noindex/);
  assert.match((await admin.get(`/forum/${hidden}`)).text, /noindex/);
  assert.equal(data((await admin.get(`/topic/${secret}`)).text).length, 0);
  const index = (await guest.get("/sitemap.xml")).text;
  assert.deepEqual([...index.matchAll(/<loc>(.*?)</g)].map((m) => m[1]), ["https://forum.example/sitemap/0", "https://forum.example/sitemap/1"]);
  for (const b of [guest, admin]) {
    const all = (await b.get("/sitemap/0")).text + (await b.get("/sitemap/1")).text;
    assert.match(all, /topic\/1-fish-chips<\/loc><lastmod>/);
    assert.doesNotMatch(all, /secret|hidden/);
  }
  assert.equal((await guest.get("/sitemap/2")).status, 404);
});

test("Feeds show what guests may see, even to administrators", async () => {
  for (const path of ["/feed", `/forum/${open}/feed`, `/topic/${t}/feed`]) {
    const r = await admin.get(path);
    assert.equal(r.status, 200, path);
    assert.match(r.headers["content-type"], /atom/);
    assert.match(r.text, /Fish &amp; &lt;chips&gt;/);
    assert.doesNotMatch(r.text, /Secret|\u0007/);
    assert.equal((await guest.send("GET", path, undefined, { "if-none-match": r.headers.etag })).status, 304);
  }
  assert.match((await guest.get("/feed")).text, /href=&quot;https:\/\/forum\.example\/rules&quot;/);
  for (const path of [`/forum/${hidden}/feed`, `/topic/${secret}/feed`, "/topic/999/feed"]) assert.equal((await admin.get(path)).status, 404, path);
  F.setTopicDeleted(db.get("SELECT * FROM topics WHERE id = ?", t)!, true);
  assert.equal((await admin.get(`/topic/${t}/feed`)).status, 404);
  assert.doesNotMatch((await guest.get("/feed")).text, /Fish/);
  F.setTopicDeleted(db.get("SELECT * FROM topics WHERE id = ?", t)!, false);
});

test("robots.txt and the switch for search engines", async () => {
  const robots = (await guest.get("/robots.txt")).text;
  assert.match(robots, /User-agent: GPTBot[\s\S]*Disallow: \/\n/);
  assert.match(robots, /Sitemap: https:\/\/forum\.example\/sitemap\.xml/);
  assert.equal((await post(admin, "/admin", { name: "F", indexing: "0", blockAi: "0" })).status, 303);
  assert.equal((await guest.get("/robots.txt")).text, "User-agent: *\nDisallow: /\n");
  assert.equal((await guest.get("/sitemap.xml")).status, 404);
  assert.match((await guest.get(`/topic/${t}`)).text, /noindex/);
});
