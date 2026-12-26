import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Browser, listen } from "./browser.ts";

const folder = mkdtempSync(join(tmpdir(), "denofy-ext-"));
const API = pathToFileURL(join(import.meta.dirname, "../src/extension.ts")).href;
function extension(id: string, code: string, more: object = {}, files: Record<string, string> = {}) {
  mkdirSync(join(folder, id, "public"), { recursive: true });
  writeFileSync(join(folder, id, "extension.json"), JSON.stringify({ denofy: 1, name: `The ${id}`, description: "For tests", version: "1.2.3", author: "Somebody", ...more }));
  writeFileSync(join(folder, id, "index.ts"), `import { html, raw, tr } from ${JSON.stringify(API)};\nexport default { ${code} };\n`);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, id, "public", name), text);
}
extension("full", `setup(api) {
  api.settings([{ name: "greeting", label: "Greeting", value: "Hello <you>" }, { name: "many", label: "How many", type: "number", value: "3", min: 1, max: 5 }, { name: "loud", label: "Loud", type: "yesno", value: "0" }, { name: "how", label: "How", type: "choice", value: "a", choices: [["a", "Like this"], ["b", "Like that"]] }]);
  api.tables(["CREATE TABLE x_full (id INTEGER PRIMARY KEY, text TEXT)", "ALTER TABLE x_full ADD COLUMN more TEXT"]);
  api.block("home.top", () => html\`<p id="first">\${api.option("greeting")}</p>\`, 1);
  api.block("home.top", () => html\`<p id="zero"></p>\`, 0);
  api.block("home.top", () => { throw new Error("Broken block"); });
  api.block("post.bottom", (c, { post }) => html\`<i data-of="\${post.id}"></i>\`);
  api.nav("/hello", "Say hello");
  api.get("/hello", (c) => api.page(c, "Hello", html\`<h1>A page</h1>\`));
  api.post("/hello", (c) => { c.needAdmin(); return c.json({ ok: true }); });
  api.check((text) => text.includes("forbidden thing") && "Not that, please.");
  api.on("post.created", ({ postId }) => { api.db.run("INSERT INTO x_full (text, more) VALUES ('post', ?)", String(postId)); });
  api.every(5, () => { globalThis.ran = (globalThis.ran ?? 0) + 1; });
  api.style("look.css"); api.script("act.js");
  api.theme("pink", { denofy: 1, name: "Pink", light: { accent: "#aa1155" } });
  api.stop(() => { globalThis.stopped = true; });
}`, {}, { "look.css": "p { color: red }", "act.js": "1", "secret.txt": "no" });
extension("child", `setup(api) { api.nav("/child", "Child"); }`, { needs: ["full"] });
extension("broken", `setup(api) { api.nav("/broken", "Broken entry"); throw new Error("Doesn't want to"); }`);
extension("future", `setup() {}`, { denofy: 99 });
extension("loud", `setup() {} }; globalThis.wasRead = true; const x = {`);
mkdirSync(join(folder, "damaged")); writeFileSync(join(folder, "damaged", "extension.json"), "{"); writeFileSync(join(folder, "damaged", "index.ts"), "");

process.env.FORUM_DB = ":memory:";
process.env.FORUM_EXTENSIONS = folder;
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const F = await import("../src/forum.ts");
const E = await import("../src/extension.ts");
const T = await import("../src/themes.ts");
const S = await import("../src/style.ts");
const { runJobs } = await import("../src/hooks.ts");
const { saveSettings, settings } = await import("../src/settings.ts");

const PW = "a-long-test-password", world = globalThis as any;
const guest = new Browser(), admin = new Browser(), anna = new Browser();
const uid = (n: string) => db.value("SELECT id FROM users WHERE username = ?", n) as number;
const css = async (b: Browser, path = "/") => (await b.get(/href="(\/style\.css[^"]*)"/.exec((await b.get(path)).text)?.[1].replaceAll("&amp;", "&") ?? "/style.css")).text;

before(async () => {
  await listen(server);
  await admin.post("/setup", { username: "Boss", email: "boss@mail.example", password: PW });
  await anna.post("/register", { username: "Anna", email: "anna@mail.example", password: PW });
  const all = Object.fromEntries(["1-view", "2-view", "2-topic", "2-reply"].map((r) => [`r-${r}`, "on"]));
  await admin.post("/admin/forums/new", { type: "forum", title: "Kitchen", icon: "🍳🍕", ...all });
});
after(() => { server.close(); server.closeAllConnections(); });

/* ---------- Extensions ---------- */

test("An extension works without a restart, and leaves nothing behind", async () => {
  assert.doesNotMatch((await guest.get("/")).text, /Say hello|id="first"/);
  assert.equal((await guest.get("/ext/full/look.css")).status, 404);
  assert.equal((await admin.post("/admin/extensions/full", { on: "1" })).location, "/admin/extensions/full");
  const home = (await guest.get("/")).text;
  assert.match(home, /id="zero"[\s\S]*id="first">Hello &lt;you&gt;</); assert.match(home, /href="\/hello"[^>]*>[\s\S]*?Say hello/);
  assert.match(home, /<link rel="stylesheet" href="\/ext\/full\/look\.css\?v=\w+">/); assert.match(home, /<script src="\/ext\/full\/act\.js\?v=\w+" defer>/);
  const file = await guest.get("/ext/full/look.css");
  assert.equal(file.text, "p { color: red }"); assert.match(file.headers["content-type"], /text\/css/);
  for (const bad of ["secret.txt", "..%2findex.ts", "%2e%2e%2fextension.json", "index.ts"]) assert.equal((await guest.get(`/ext/full/${bad}`)).status, 404, bad);
  assert.match((await guest.get("/hello")).text, /<h1>A page<\/h1>/); assert.equal((await anna.post("/hello")).status, 403); assert.equal((await admin.post("/hello")).status, 200);
  assert.ok(T.hasTheme("full-pink"));
  assert.match(JSON.stringify(db.all("SELECT * FROM errors")), /Broken block/);

  assert.match((await anna.post("/new-topic", { forum: "1", title: "Good title", body: "A forbidden thing" })).text, /Not that, please\./);
  const t = /\/topic\/(\d+)/.exec((await anna.post("/new-topic", { forum: "1", title: "Good title", body: "Fine" })).location)![1];
  await anna.post(`/topic/${t}/reply`, { body: "A reply" });
  assert.equal(db.value("SELECT COUNT(*) FROM x_full WHERE text = 'post'"), 1);
  assert.equal((await guest.get(`/topic/${t}`)).text.match(/data-of="/g)?.length, 2);
  await runJobs(); assert.equal(world.ran, undefined);
  await runJobs(Date.now() + 6 * 60_000); assert.equal(world.ran, 1);

  assert.equal((await admin.post("/admin/extensions/full", { on: "0" })).status, 303);
  assert.equal(world.stopped, true);
  assert.doesNotMatch((await guest.get("/")).text, /Say hello|id="first"|\/ext\//);
  assert.equal((await guest.get("/hello")).status, 404); assert.equal((await guest.get("/ext/full/look.css")).status, 404); assert.equal(T.hasTheme("full-pink"), false);
  await runJobs(Date.now() + 60 * 60_000); assert.equal(world.ran, 1);
  assert.notEqual((await anna.post("/new-topic", { forum: "1", title: "Good title", body: "A forbidden thing" })).status, 422);
  // On again: the tables stay as they are
  assert.equal(await E.setEnabled("full", true), "");
  assert.equal(db.value("SELECT COUNT(*) FROM x_full"), 1);
});

test("Settings of extensions are checked and only for administrators", async () => {
  assert.equal((await anna.get("/admin/extensions/full")).status, 403);
  assert.equal((await anna.post("/admin/extensions/full/settings", { "s-greeting": "x" })).status, 403);
  assert.match((await admin.get("/admin/extensions/full")).text, /name="s-greeting"[^>]*value="Hello &lt;you&gt;"/);
  assert.equal((await admin.post("/admin/extensions/full/settings", { "s-greeting": "x", "s-many": "9", "s-how": "a" })).status, 422);
  await admin.post("/admin/extensions/full/settings", { "s-greeting": "Hi", "s-many": "4", "s-loud": "1", "s-how": "evil", other: "x" });
  assert.deepEqual(db.all("SELECT key, value FROM settings WHERE key LIKE 'ext.full.%' ORDER BY key").map((r) => `${r.key.slice(9)}=${r.value}`), ["greeting=Hi", "how=a", "loud=1", "many=4", "tables=2"]);
  assert.match((await guest.get("/")).text, /id="first">Hi</);
  assert.equal((await admin.get("/admin/extensions/child")).status, 404);
});

test("Extensions that need others, fail, or are too new", async () => {
  assert.equal((await admin.post("/admin/extensions/child", { on: "1" })).status, 303);
  assert.match((await admin.post("/admin/extensions/full", { on: "0" })).text, /Switch these off first, they need it: child\./);
  await E.setEnabled("child", false); await E.setEnabled("full", false);
  assert.match(await E.setEnabled("child", true), /needs these extensions first: full/);
  const r = await admin.post("/admin/extensions/broken", { on: "1" });
  assert.equal(r.status, 422); assert.match(r.text, /Doesn&#39;t want to/); assert.doesNotMatch(r.text, /Broken entry/);
  assert.match(await E.setEnabled("future", true), /version 99/);
  assert.deepEqual(E.enabledIds(), []);
  const page = (await admin.get("/admin/extensions")).text;
  assert.match(page, /damaged[\s\S]*extension\.json:/); assert.equal(world.wasRead, undefined, "code of extensions that are off is never read");
  assert.equal((await anna.post("/admin/extensions/full", { on: "1" })).status, 403);
});

test("Start: those that are needed come first, and one that took the server down stays off", async () => {
  saveSettings({ extensions: '["child","full","broken"]' });
  await E.loadExtensions();
  assert.deepEqual(E.listExtensions().filter((x) => x.running).map((x) => x.id), ["child", "full"]);
  await E.setEnabled("child", false); await E.setEnabled("full", false);
  saveSettings({ extensions: '["full"]', "ext.starting": "full" });
  await E.loadExtensions();
  assert.deepEqual(E.enabledIds(), []); assert.match((await admin.get("/admin/extensions")).text, /It stopped the server while starting/);
  saveSettings({ extensions: "[]" });
});

/* ---------- Themes ---------- */

test("Themes that come with Denofy are complete and easy to read", () => {
  const all = T.themes().filter((x) => x.source === "folder");
  assert.deepEqual(all.map((x) => x.id), ["modern"]);
  assert.deepEqual(Object.keys(T.theme("modern").variants), ["green"]);
  for (const { id, theme } of all) {
    assert.deepEqual(S.weakSpots(theme), [], id); assert.ok(theme.description && theme.version, id);
    assert.ok(!theme.font || S.FONTS[theme.font], id);
    for (const accent of Object.keys(S.accents())) {
      const c = S.lookCss({ ...settings(), accent }, theme).match(/--accent: light-dark\((#\w+), (#\w+)\)/); assert.ok(c || !accent, accent);
      if (c && theme.scheme !== "dark") assert.ok(S.contrast(c[1], theme.light.panel!) >= 4.5 && S.contrast(c[1], theme.light.bg!) >= 4.5, `${id} ${accent}`);
      if (c) assert.ok(S.contrast(c[2], theme.dark.panel!) >= 4.5 && S.contrast(c[2], theme.dark.bg!) >= 4.5, `${id} ${accent} dark`);
    }
  }
});

test("A theme can't smuggle in anything", () => {
  const base = { denofy: 1, name: "X" };
  for (const bad of [null, [], {}, { name: "X" }, { denofy: 2, name: "X" }, { ...base, light: { bg: "red" } }, { ...base, dark: { ink: "#fff;}" } }, { ...base, css: "a {" }, { ...base, css: "} a {" }, { ...base, css: "/* a" },
    { ...base, css: "a { background: url(https://evil.example/x.png) }" }, { ...base, css: "a { background: url(//evil.example) }" }, { ...base, css: '@import "x.css";' }, { ...base, css: "a { background: url(\\2f\\2f evil.example) }" }, { ...base, css: "a { background: url('/\\\\evil.example') }" }, { ...base, css: "a { background: url(https:evil.example) }" }, { ...base, css: "@\\69mport 'x'; a {}" },
    { ...base, css: 'a::before { content: "/*"; background: url(//evil.example); content: "*/" }' }, { ...base, css: "a { background: url(x/*); color: red; background: url(//evil.example) /* */ }" }, { ...base, css: "a { background: url('/\\a /evil.example') }" }, { ...base, css: "x".repeat(T.MAX_CSS + 1) }]) assert.throws(() => T.parseTheme(bad), JSON.stringify(bad)?.slice(0, 80));
  const t = T.parseTheme({ ...base, light: { bg: "#ABCDEF", other: "x" }, corners: 900, layout: "x", css: "a::before { content: \"}\"; } /* // } */" });
  assert.deepEqual([t.light, t.corners, t.layout], [{ bg: "#abcdef" }, 12, "side"]);
});

const up = (b: Browser, x: unknown) => b.send("POST", "/admin/themes/upload", Buffer.from(typeof x === "string" ? x : JSON.stringify(x)), { accept: "application/json" });
test("The colours a theme brings along are chosen with one click", async () => {
  const use = (variant?: string) => admin.post("/admin/themes/modern", { do: "use", ...(variant && { variant }) }), used = async () => /<h3[^>]*>([^<]+) <span class="tag good">/.exec((await admin.get("/admin/themes")).text)?.[1];
  assert.equal(await used(), "Standard");
  assert.equal((await anna.post("/admin/themes/modern", { do: "use", variant: "green" })).status, 403);
  assert.equal((await use("violet")).status, 404); assert.equal((await use("constructor")).status, 404);
  await use("green"); assert.equal(settings().accent, "green"); assert.equal(await used(), "Standard: Green");
  const v = T.theme("modern").variants.green, last = (n: string, s: string) => [...s.matchAll(new RegExp(`--${n}: ([^;]+);`, "g"))].at(-1)![1], s = await css(guest);
  assert.equal(last("btn", s), `light-dark(${v.light.btn}, ${v.dark.btn})`); assert.equal(last("bg", s), `light-dark(${v.light.bg}, ${v.dark.bg})`); assert.equal(last("bar", s), `light-dark(${v.light.bar}, ${v.dark.bar})`);
  assert.match((await guest.get("/")).text, new RegExp(`name="theme-color" content="${v.light.bar}"`));
  assert.deepEqual([S.lookAsTheme().light.btn, S.lookAsTheme().variants], [v.light.btn, {}], "shared as a theme of its own");
  await use(); assert.equal(settings().accent, ""); assert.equal(await used(), "Standard");
  saveSettings({ accent: "red" }); await use(); assert.equal(settings().accent, "red", "other colours stay"); saveSettings({ accent: "" });
  assert.throws(() => T.parseTheme({ denofy: 1, name: "X", variants: { green: { light: { bg: "red;}" } } } })); assert.deepEqual(T.parseTheme({ denofy: 1, name: "X", variants: { nothing: {}, green: 1 } }).variants, {});
});

test("A forum whose theme is gone gets the standard one", async () => {
  saveSettings({ theme: "arcade" });
  assert.match((await guest.get("/")).text, /data-layout="top"[\s\S]*style\.css\?theme=modern|style\.css\?theme=modern[\s\S]*data-layout="top"/); assert.match((await admin.get("/admin/themes")).text, /<h3[^>]*>Standard <span class="tag good">/);
  saveSettings({ theme: "modern" });
});

test("Choosing, trying out, uploading and deleting themes", async () => {
  assert.match((await guest.get("/")).text, /data-layout="top" data-posts="column"/); assert.match(await css(guest), /--top: var\(--bar\)/);
  await up(admin, { denofy: 1, name: "Night", layout: "side", header: "plain", scheme: "dark" }); await up(admin, { denofy: 1, name: "Classic", layout: "top", header: "color", posts: "column" });
  assert.equal((await anna.get("/admin/themes")).status, 403); assert.equal((await anna.post("/admin/themes/own-classic", { do: "use" })).status, 403);
  await admin.post("/admin/themes/own-night", { do: "try" });
  assert.match((await admin.get("/")).text, /data-layout="side"[\s\S]*trying out the theme/); assert.match((await guest.get("/")).text, /data-layout="top"/);
  anna.jar.set("try", "own-night"); assert.match((await anna.get("/")).text, /data-layout="top"/); anna.jar.delete("try");
  await admin.post("/admin/themes/own-night", { do: "use" });
  assert.match((await guest.get("/")).text, /data-layout="side"[\s\S]*class="side"/); assert.doesNotMatch((await admin.get("/")).text, /trying out/); assert.doesNotMatch(await css(guest), /--top: var\(--bar\)/);
  await admin.post("/admin/themes/own-classic", { do: "use" }); assert.match(await css(guest), /--top: var\(--bar\)/); assert.match((await guest.get("/")).text, /data-posts="column"/);
  assert.equal((await admin.post("/admin/themes/nothing", { do: "use" })).status, 404);

  const mine = { denofy: 1, name: "Sea & <Sky>", light: { ink: "#999999", panel: "#ffffff" }, css: ".x { color: red }" };
  assert.equal((await up(anna, mine)).status, 403); assert.equal((await up(admin, "{")).status, 422); assert.equal((await up(admin, { denofy: 1 })).status, 422);
  const id = JSON.parse((await up(admin, mine)).text).id;
  const gallery = (await admin.get("/admin/themes")).text;
  assert.equal(id, "own-sea-sky"); assert.match(gallery, /Sea &amp; &lt;Sky&gt;/); assert.match(gallery, /Hard to read in/);
  await up(admin, mine); assert.equal(db.value("SELECT COUNT(*) FROM themes"), 3);
  const shared = await admin.get(`/admin/themes/${id}/file`);
  assert.match(shared.headers["content-disposition"], /own-sea-sky\.theme\.json/); assert.equal(T.parseTheme(JSON.parse(shared.text)).css, mine.css);
  await admin.post(`/admin/themes/${id}`, { do: "use" }); assert.match(await css(guest), /--ink: #999999[\s\S]*\.x \{ color: red \}/);
  assert.equal((await admin.post(`/admin/themes/${id}`, { do: "delete" })).status, 404, "not while it is in use");
  await admin.post("/admin/themes/modern", { do: "use" });
  assert.equal((await admin.post(`/admin/themes/${id}`, { do: "delete" })).status, 303); assert.equal(T.hasTheme(id), false);
  assert.equal((await admin.post("/admin/themes/own-classic", { do: "use" })).status, 303); assert.equal((await admin.post("/admin/themes/modern", { do: "delete" })).status, 404, "themes from the folder stay"); await admin.post("/admin/themes/modern", { do: "use" });
});

test("Members choose their own theme if they may", async () => {
  await anna.post("/account", { theme: "auto", skin: "own-night" });
  assert.equal(db.value("SELECT skin FROM users WHERE id = ?", uid("Anna")), "");
  await admin.post("/admin/themes", { choice: "on" });
  assert.match((await anna.get("/account")).text, /name="skin"/);
  await anna.post("/account", { theme: "auto", skin: "nothing" }); assert.equal(db.value("SELECT skin FROM users WHERE id = ?", uid("Anna")), "");
  await anna.post("/account", { theme: "auto", skin: "own-night" });
  assert.match((await anna.get("/")).text, /style\.css\?theme=own-night/); assert.match((await guest.get("/")).text, /style\.css\?theme=modern/);
  await admin.post("/admin/themes", {}); assert.match((await anna.get("/")).text, /style\.css\?theme=modern/);
});

test("Style editor: colours, fonts, own CSS, logo", async () => {
  assert.equal((await anna.get("/admin/style")).status, 403); assert.equal((await anna.post("/admin/style/css", { css: "x" })).status, 403);
  await admin.post("/admin/style", { accent: "own", colorBar: "#ffff00", colorAccent: "#ffff00", font: "book", fontHeads: "nonsense", corners: "0", header: "color" });
  const s = await css(guest), day = [...s.matchAll(/--accent: light-dark\((#\w+)/g)].at(-1)![1]; // the last one wins
  assert.ok(S.contrast(day, "#ffffff") >= 4.5, "yellow is made darker"); assert.match(s, /--font: Charter/); assert.match(s, /--radius: 0px/); assert.match(s, /--top: var\(--bar\)/);
  assert.match((await admin.get("/admin/style/preview.css?accent=blue&corners=16")).text, /--radius: 16px/); assert.match(await css(guest), /--radius: 0px/);
  assert.equal((await admin.post("/admin/style", { font: "own" })).status, 422, "no font uploaded yet");
  assert.equal((await admin.post("/admin/style/css", { css: "a { color: red" })).status, 422);
  await admin.post("/admin/style/css", { css: ".mine { top: 0 }" });
  assert.match(await css(guest), /\.mine/); assert.doesNotMatch(await css(admin, "/admin/style"), /\.mine/);
  const mine = T.parseTheme(JSON.parse((await admin.get("/admin/style/file")).text));
  assert.deepEqual([mine.header, mine.corners, mine.light.accent, mine.css.endsWith("\n.mine { top: 0 }")], ["color", 0, day, true]);
  const send = (name: string, data: Buffer) => admin.send("POST", `/admin/style/${name}`, data, { accept: "application/json" });
  assert.equal((await send("logo", Buffer.from("<html><svg></svg></html>"))).status, 422);
  assert.equal((await send("logo", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'))).status, 200);
  const logo = /src="(\/asset\/logo\?v=\d+)"/.exec((await guest.get("/")).text)![1];
  assert.match((await guest.get(logo)).headers["content-security-policy"], /default-src 'none'.*sandbox/);
  assert.equal((await admin.post("/admin/style/logo/remove")).status, 303); assert.equal((await guest.get(logo)).status, 404);
  const place = async () => /<body data-layout="(\w+)"/.exec((await guest.get("/")).text)?.[1], usual = await place(), other = usual === "side" ? "top" : "side";
  await admin.post("/admin/style", { menu: other }); assert.equal(await place(), other, "the menu goes where the administrator wants it");
  await admin.post("/admin/style", { menu: "nonsense" }); assert.equal(await place(), usual);
  await admin.post("/admin/style", { posts: "column" }); assert.match((await guest.get("/")).text, /data-posts="column"/, "so does the author of a post"); await admin.post("/admin/style", { posts: "flow" }); assert.match((await guest.get("/")).text, /data-posts="flow"/);
  await admin.post("/admin/style", {}); await admin.post("/admin/style/css", { css: "" });
});

test("Forums have a symbol, and an earlier emoji stays until another is chosen", async () => {
  const id = db.value("SELECT id FROM nodes WHERE title = 'Kitchen'"), icon = () => db.value("SELECT icon FROM nodes WHERE id = ?", id);
  db.run("UPDATE nodes SET icon = '🍳' WHERE id = ?", id);
  await admin.post(`/admin/forums/${id}`, { type: "forum", title: "Kitchen", icon: "🍳", "r-1-view": "on", "r-2-view": "on", "r-2-topic": "on", "r-2-reply": "on" }); assert.equal(icon(), "🍳");
  assert.match((await guest.get("/")).text, /class="sign-f fc\d"[^>]*>🍳<\/span>/); assert.match((await admin.get(`/admin/forums/${id}`)).text, /value="🍳" checked/);
  await admin.post("/admin/forums/new", { type: "forum", title: "<b>", icon: "<script>", "r-1-view": "on" }); assert.equal(db.value("SELECT icon FROM nodes WHERE title = '<b>'"), "");
  await admin.post(`/admin/forums/${id}`, { type: "forum", title: "Kitchen", icon: "coffee", "r-1-view": "on", "r-2-view": "on", "r-2-topic": "on", "r-2-reply": "on" }); assert.equal(icon(), "coffee");
  assert.match((await guest.get("/")).text, /class="sign-f fc\d" aria-hidden="true"><svg class="icon"/);
});

test("First page: picture, news, own menu entries, colours of groups", async () => {
  assert.equal((await anna.get("/admin/home")).status, 403); assert.equal((await anna.post("/admin/home", { tagline: "x" })).status, 403);
  const save = (more: Record<string, string>) => admin.post("/admin/home", { tagline: "Hello", bannerText: "Come in", newsForum: "1", menuLinks: "", ...more });
  for (const bad of ["Play", "Play | javascript:alert(1)", "Play | //evil.example", "Play | data:text/html,x", "| /rules", "Play | /\\\\evil.example", "Play | /x | nosuch"]) assert.equal((await save({ menuLinks: bad })).status, 422, bad);
  assert.equal((await save({ menuLinks: "Play <b> | https://play.example | game\nRules | /rules", footerText: "Made <by> us", footerLinks: "Wiki | https://wiki.example", socialLinks: "https://discord.gg/abc\nhttps://social.example/@us" })).status, 303);
  await anna.post("/new-topic", { forum: "1", title: "With <picture>", body: "![A view](https://pics.example/a.png?x=1&y=2)" });
  const home = (await guest.get("/")).text;
  assert.match(home, /<a href="https:\/\/play\.example">Play &lt;b&gt;<\/a>[^]*<a href="https:\/\/play\.example"><svg class="icon"[^]*?<\/svg>Play &lt;b&gt;/); assert.match(home, /Made &lt;by&gt; us[^]*href="https:\/\/discord\.gg\/abc" rel="me noopener" aria-label="Discord"[^]*aria-label="social\.example"[^]*href="https:\/\/wiki\.example">Wiki</); assert.equal((await save({ socialLinks: "javascript:alert(1)" })).status, 422); assert.match(home, /class="tiles"><li><img src="https:\/\/pics\.example\/a\.png\?x=1&amp;y=2" alt="" loading="lazy"><div><h3><a [^>]*>With &lt;picture&gt;/); assert.match(home, /Come in/); assert.doesNotMatch(home, /class="intro hero"/);
  await anna.post("/new-topic", { forum: "1", title: "Secret ending", body: "Look:\n\n:::spoiler End\n![x](https://pics.example/spoiler.png)\n:::" }); assert.doesNotMatch((await guest.get("/")).text, /spoiler\.png/);
  const secret = (await admin.post("/admin/forums/new", { type: "forum", title: "Hidden" })).status; assert.equal(secret, 303);
  const id = db.value("SELECT id FROM nodes WHERE title = 'Hidden'"); await admin.post("/new-topic", { forum: String(id), title: "Only for us", body: "Text" });
  await save({ newsForum: String(id) }); assert.doesNotMatch((await guest.get("/")).text, /Only for us|class="tiles"/); assert.match((await admin.get("/")).text, /class="tiles"/);
  const png = Buffer.from("89504e470d0a1a0a0000", "hex");
  assert.equal((await anna.send("POST", "/admin/style/banner", png)).status, 403);
  assert.equal((await admin.send("POST", "/admin/style/banner", png, { accept: "application/json" })).status, 200); assert.match((await guest.get("/")).text, /class="intro hero"><img src="\/asset\/banner\?v=\d+" alt="">/);
  assert.equal((await admin.post("/admin/style/banner/remove")).location, "/admin/home");
  const group = db.value("SELECT group_id FROM users WHERE id = ?", uid("Boss")); await admin.post(`/admin/groups/${group}/limits`, { file: "8", quota: "200", color: "5" });
  assert.match((await guest.get("/")).text, /class="user gc-5"[^>]*>Boss/); await admin.post(`/admin/groups/${group}/limits`, { file: "8", quota: "200", color: "99" }); assert.equal(db.value("SELECT color FROM groups WHERE id = ?", group), 6);
});

test("Safe mode starts without extensions, themes and own CSS", () => {
  const code = `const { loadExtensions, listExtensions, setEnabled } = await import(${JSON.stringify(API)}); const { saveSettings } = await import(${JSON.stringify(new URL("../src/settings.ts", import.meta.url).href)}); const { styleSheet } = await import(${JSON.stringify(new URL("../src/style.ts", import.meta.url).href)});
    saveSettings({ extensions: '["full"]', css: "x{}", theme: "modern" }); await loadExtensions(); console.log(JSON.stringify([listExtensions().some((x) => x.running), styleSheet(), (await setEnabled("full", true)).slice(0, 13), await setEnabled("full", false), listExtensions().some((x) => x.enabled)]));`;
  const file = join(mkdtempSync(join(tmpdir(), "denofy-safe-")), "safe.mjs");
  writeFileSync(file, code);
  const out = execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", file], { env: { ...process.env, SAFE_MODE: "1", FORUM_DB: ":memory:" }, encoding: "utf8" });
  assert.equal(out.trim().split("\n").at(-1), '[false,"","The forum run","",false]');
  assert.ok(F);
});

test("Published steps of the database never change", async () => {
  // Forums that already took these steps would miss whatever is added to them. Add a new step instead, and raise the number here with the next release.
  const { migrations } = await import("../src/migrations.ts");
  assert.equal(createHash("sha256").update(migrations.slice(0, 13).join("\n--\n")).digest("hex").slice(0, 16), "2085a1b0027797b5");
});

test("A chosen theme is part of the personal data, and goes with the account", async () => {
  const { deleteUser, exportUser } = await import("../src/privacy.ts");
  db.run("UPDATE users SET skin = 'night' WHERE id = ?", uid("Anna"));
  const u = db.get("SELECT * FROM users WHERE id = ?", uid("Anna"))!;
  assert.equal(exportUser(u).account.theme, "night");
  await deleteUser(u, false); assert.equal(db.value("SELECT skin FROM users WHERE id = ?", u.id), "");
});
