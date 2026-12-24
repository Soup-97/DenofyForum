import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { Browser, listen } from "./browser.ts";

process.env.FORUM_DB = ":memory:";
process.env.MAIL_DIR = mkdtempSync(`${tmpdir()}/denofy-`);
process.env.MAIL_FROM = "forum@mail.example";
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const F = await import("../src/forum.ts");
const M = await import("../src/moderation.ts");
const C = await import("../src/community.ts");
const I = await import("../src/i18n.ts");
const { html } = await import("../src/html.ts");
const { allTexts, review } = await import("../src/texts.ts");
const { signups } = await import("../src/auth.ts");
const { queueDigests } = await import("../src/mails.ts");
const { ago, fmt, fullDate, plural } = await import("../src/util.ts");
const { saveSettings } = await import("../src/settings.ts");

const PW = "a-long-test-password";
const guest = new Browser(), admin = new Browser(), anna = new Browser(), ben = new Browser();
const uid = (n: string) => db.value("SELECT id FROM users WHERE username = ?", n) as number;

/** A made-up language in which every translated text stands between ⟦ and ⟧. Whatever is outside was forgotten. */
const { texts, counted } = allTexts();
for (const x of (await import("../src/extension.ts")).listExtensions()) for (const t of [x.name, x.description, x.author]) texts.set(t, "extension");
const wrap = (t: string) => `⟦${t.replace(/\{\d+\}/g, "⟧$&⟦")}⟧`;
I.languages.set("xx", { code: "xx", name: "zz", words: Object.fromEntries([...texts.keys(), ...counted.keys(), ...counted.values()].map((t) => [t, wrap(t)])) });

before(async () => {
  await listen(server);
  await admin.post("/setup", { username: "zzBoss", email: "zz@mail.example", password: PW });
  for (const [n, x] of [["zzAnna", anna], ["zzBen", ben]] as const) { await x.post("/register", { username: n, email: `${n}@mail.example`, password: PW }); ["127.0.0.1", "::ffff:127.0.0.1", "::1"].forEach((k) => signups.clear(k)); }
  db.run("UPDATE users SET email_verified_at = 1");
  const all = Object.fromEntries(["1-view", "2-view", "2-topic", "2-reply"].map((r) => [`r-${r}`, "on"]));
  await admin.post("/admin/forums/new", { type: "category", title: "zzCategory" });
  await admin.post("/admin/forums/new", { type: "forum", title: "zzForum", parent: "1", voting: "1", ...all });
  saveSettings({ name: "zzName", tagline: "zzLine", welcomeText: "zzWelcome", ranks: "", language: "xx" });
});
after(() => { server.close(); server.closeAllConnections(); });

test("Templates are translated with holes, links and attributes in any order", () => {
  I.languages.set("yy", { code: "yy", name: "yy", words: {
    "Written by {0}, <1>see {1}</1> now": "Jetzt <1>{1} ansehen</1>, von {0}", "Close “{0}”": "„{0}“ schließen", "Save": "<script>\"", "Hello {0}": "{0}, hallo", "days": { one: "Tag", other: "Tage" } } });
  const page = (a: string, b: string) => String(html`<p>Written by ${a}, <a href="/x/${b}">see ${b}</a> now</p><button title="Close “${a}”">Save</button>`);
  assert.equal(page("<A>", "B"), '<p>Written by &lt;A&gt;, <a href="/x/B">see B</a> now</p><button title="Close “&lt;A&gt;”">Save</button>');
  assert.equal(I.inLanguage("yy", () => page("<A>", "B")), '<p>Jetzt <a href="/x/B">B ansehen</a>, von &lt;A&gt;</p><button title="„&lt;A&gt;“ schließen">&lt;script>&quot;</button>');
  assert.equal(I.inLanguage("yy", () => I.tr`Hello ${"$& {0}"}`), "$& {0}, hallo");
  assert.equal(I.inLanguage("yy", () => I.tr("constructor") + I.tr("Unknown")), "constructorUnknown");
  assert.deepEqual([1, 2].map((n) => I.inLanguage("yy", () => plural(n, "day", "days"))), ["1 Tag", "2 Tage"]);
  assert.equal(I.language(), "en");
});

test("Browsers say which language they want", () => {
  I.languages.set("yy", { code: "yy", name: "yy", words: {} });
  assert.deepEqual(["yy-AT,yy;q=0.9,en;q=0.8", "fr, en;q=0.5, yy;q=0.7", "fr", "", "yy;q=0", "en-US"].map(I.fromBrowser), ["yy", "yy", "", "", "", "en"]);
});

const forgotten = (page: string): string[] => {
  const attributes = [...page.matchAll(/\s(?:aria-label|title|placeholder|alt|data-confirm)="([^"]*)"/g)].map((m) => m[1]);
  const body = page.replace(/<(script|style|svg|pre|code|time|textarea)\b[\s\S]*?<\/\1>/g, " ").replace(/<[^>]*\blang="[^"]*"[^>]*>[^<]*/g, " ").replace(/<\/?(?:a|b|strong|em|i|br|q|mark|abbr)\b[^>]*>/g, "").replace(/<[^>]+>/g, "\n");
  return [...body.split("\n"), ...attributes].map((t) => t.replace(/⟦[^⟦⟧]*⟧/g, " ").replace(/&#?\w+;/g, " ").replace(/\S*zz\S*|English|Deutsch|\byy\b|\bDenofy\b|\d+\.\d+\.\d+|https?:\/\/\S*|pdf, .*ods|\b\d+ [kM]B\b|Discord|OpenID|(?:\p{L}+ )?\d{1,2},? \d{4}( at [\d: APM]+)?/giu, " ").trim())
    .filter((t) => /\p{L}{2}/u.test(t) && !/^\/[a-z]+$/.test(t) && !/^\d{1,2}\.? \p{L}+\.? \d{4}\W*$/u.test(t));
};

test("No page has a text that can't be translated", async () => {
  const topic = F.createTopic(2, uid("zzAnna"), "zzTopic", "zzText", { poll: { question: "zzQ", options: ["zz1", "zz2"], multi: false, days: 3 } } as any);
  const post = F.createReply(db.get("SELECT * FROM topics WHERE id = ?", topic)!, uid("zzBen"), "zzReply");
  await admin.post("/admin/groups", { name: "zzGroup" }); await admin.post("/admin/labels", { name: "zzLabel", color: "1" });
  await ben.post(`/post/${post}/report`, { reason: "zzReason" }); await anna.post(`/post/${post}/report`, { reason: "zzReason" });
  await anna.post(`/post/${post}/bookmark`, { note: "zzNote", remind: "keep" }); await anna.post(`/post/${post}/react`, { type: "thanks" });
  await anna.post("/messages/new", { to: "zzBen", title: "zzSubject", body: "zzBody" });
  await admin.post(`/member/${uid("zzBen")}/warn`, { type: "1", reason: "zzReason" });
  await admin.post("/admin/warnings", {}); await admin.post("/admin/pages/rules", { body: "zzRules" }); await admin.post("/admin/pages/privacy", { body: "zzPrivacy" });
  C.alert(uid("zzAnna"), () => I.tr`You are now in the group “${"zz"}”`, "/groups");
  await guest.post("/contact", { name: "zzGuest", email: "zz@mail.example", text: "zzText zzText" });
  assert.ok(M && post);
  for (const [i, kind] of ["articles", "blogs", "data"].entries()) await admin.post("/admin/forums/new", { type: "forum", kind, title: `zzArea${i}`, "r-1-view": "on", "r-2-view": "on", "r-2-topic": "on", "r-2-reply": "on", menu: "on" });
  const [data, blogs, news] = db.all("SELECT id FROM nodes ORDER BY id DESC LIMIT 3").map((n) => n.id as number);
  for (const [t, type] of [["zzNumber", "number"], ["zzCheck", "check"], ["zzChoice", "choice"]]) await admin.post(`/admin/forums/${data}/fields`, { title: t, type, options: "zz1\nzz2", listed: "on" });
  for (const n of [news, news, blogs, blogs]) F.createReply(db.get("SELECT * FROM topics WHERE id = ?", F.createTopic(n, uid("zzAnna"), "zzArticle", "zzText", { summary: "zzSummary" }))!, uid("zzBen"), "zzComment");
  for (let i = 0; i < 5; i++) F.createTopic(data, uid("zzAnna"), "zzEntry", "zzText", { values: { 1: "7", 2: "1" } });
  const blocks = Object.fromEntries(["text", "banner", "topics", "links", "forums", "numbers", "online"].flatMap((t, i) => [[`b${i}-type`, t], [`b${i}-title`, "zzTitle"]]));
  await admin.post("/admin/pages/own/new", { title: "zzPage", live: "on", menu: "on", first: "on", ...blocks }); await admin.post("/admin/pages/own/new", { title: "zzDraft" });
  const found = new Map<string, string>();
  for (const [who, b] of [["guest", guest], ["admin", admin], ["anna", anna], ["ben", ben]] as const) {
    const queue = ["/", "/login", "/register", "/search?q=zz", "/nothing-here"], seen = new Map<string, number>();
    while (queue.length) {
      const path = queue.shift()!, kind = path.replace(/\d+[^/?&]*/g, "#").replace(/=[^&]*/g, "=");
      if ((seen.get(kind) ?? 0) >= 2 || /^\/(?:developers|static|files?\/|feed|words|export|avatar|cover)|\/feed|openapi|robots|sitemap/.test(path)) continue;
      seen.set(kind, (seen.get(kind) ?? 0) + 1);
      const r = await b.get(path);
      if (r.location.startsWith("/")) queue.push(r.location);
      if (!String(r.headers["content-type"]).startsWith("text/html")) continue;
      for (const t of forgotten(r.text)) if (!found.has(t)) found.set(t, `${who} ${path}`);
      for (const m of r.text.matchAll(/href="(\/[^"#]*)/g)) queue.push(m[1].replace(/&amp;/g, "&"));
    }
    if (process.env.SHOW) console.log(who, seen.size, "kinds of pages");
  }
  assert.deepEqual([...found].map(([t, at]) => `${t}   (${at})`), []);
});

test("German is complete", () => {
  const { missing, broken, unused } = review("de");
  assert.deepEqual({ missing, broken, unused }, { missing: [], broken: [], unused: [] });
});

test("Everyone reads the forum in their own language", async () => {
  saveSettings({ language: "en" });
  const german = { "accept-language": "de-AT,de;q=0.9,en;q=0.5" };
  const page = await guest.send("GET", "/login", undefined, german);
  assert.match(page.text, /<html lang="de"/); assert.match(page.text, /<h1>Anmelden<\/h1>/); assert.match(page.text, /\/words\/de\.js/);
  assert.match((await guest.get("/login")).text, /<html lang="en"[\s\S]*<h1>Log in<\/h1>/);
  assert.equal((await guest.post("/language", { language: "de", back: "/login" })).location, "/login");
  assert.match((await guest.get("/login")).text, /<h1>Anmelden/);
  await guest.post("/language", { language: "../x", back: "//evil.example" });
  assert.match((await guest.get("/login")).text, /<h1>Anmelden/);
  assert.match((await guest.post("/login", { name: "x", password: "y" })).text, /Name oder Passwort ist falsch\./);
  assert.match((await guest.get("/no-page")).text, /Diese Seite gibt es nicht\./);
  assert.match((await guest.get("/words/de.js")).text, /^window\.words = \{.*"Draft saved":"Entwurf gespeichert"/);
  assert.equal((await guest.get("/words/fr.js")).status, 404);
  // Members choose in their settings; the browser no longer matters.
  assert.match((await anna.send("GET", "/account", undefined, german)).text, /<h1>Settings/);
  await anna.post("/account", { language: "de", theme: "auto" });
  assert.match((await anna.get("/account")).text, /<h1>Einstellungen/); assert.match((await anna.get("/account")).text, /Profil gespeichert|Einstellungen/);
  assert.match((await ben.get("/account")).text, /<h1>Settings/);
  await anna.post("/account", { language: "zz", theme: "auto" });
  assert.equal(db.value("SELECT language FROM users WHERE username = 'zzAnna'"), "de");
  assert.match(JSON.stringify((await anna.get("/account/data")).text), /language/);
});

test("What others cause arrives in the reader's language", async () => {
  C.alert(uid("zzAnna"), () => I.tr`You are now in the group “${"zz"}”`, "/groups"); C.alert(uid("zzBen"), () => I.tr`You are now in the group “${"zz"}”`, "/groups");
  const last = (n: string) => db.value("SELECT text FROM alerts WHERE user_id = ? ORDER BY id DESC LIMIT 1", uid(n));
  assert.deepEqual([last("zzAnna"), last("zzBen")], ["Du bist jetzt in der Gruppe „zz“", "You are now in the group “zz”"]);
  db.run("DELETE FROM mail_queue"); db.run("UPDATE notifications SET read_at = 1"); db.run("UPDATE alerts SET read_at = 1"); db.run("UPDATE conversation_members SET mailed_id = 1e9, last_read_id = 1e9");
  F.createReply(db.get("SELECT * FROM topics WHERE id = 1")!, uid("zzBen"), "@zzAnna zzHello");
  queueDigests(Date.now() + 3 * 60_000);
  assert.match(JSON.stringify(db.get("SELECT * FROM mail_queue WHERE user_id = ?", uid("zzAnna"))), /zzBen hat dich in zzTopic erwähnt.*Hallo zzAnna,/);
});

test("Dates and numbers follow the language", () => {
  const t = Date.UTC(2024, 4, 3, 12);
  assert.equal(I.inLanguage("de", () => fmt(12345)), "12.345"); assert.equal(fmt(12345), "12,345");
  assert.match(I.inLanguage("de", () => fullDate(t)), /^3\. Mai 2024 um /); assert.equal(ago(t), "3 May 2024");
  assert.equal(I.inLanguage("de", () => ago(Date.now())), "gerade eben");
  assert.deepEqual([1, 2].map((n) => I.inLanguage("de", () => plural(n, "topic", "topics"))), ["1 Thema", "2 Themen"]);
});
