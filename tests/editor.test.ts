/** The editor that shows the finished text must never change what somebody wrote. */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { Browser, listen } from "./browser.ts";
process.env.FORUM_DB = ":memory:"; // before anything of the forum is loaded
const { renderMarkdown } = await import("../src/markdown.ts");
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const F = await import("../src/forum.ts");
const { parse, serialize, lossless } = await import(new URL("../public/markdown.js", import.meta.url).href);

const PW = "a-long-test-password", admin = new Browser(), anna = new Browser(), guest = new Browser();
const uid = (n: string) => db.value("SELECT id FROM users WHERE username = ?", n) as number;
before(async () => {
  await listen(server);
  await admin.post("/setup", { username: "Boss", email: "boss@mail.example", password: PW });
  for (const n of ["Anna", "Andi", "An_dy", "Anton", "Anke"]) await (n === "Anna" ? anna : new Browser()).post("/register", { username: n, email: `${n}@mail.example`, password: PW });
  await admin.post("/admin/forums/new", { type: "forum", title: "Open", "r-1-view": "on", "r-2-view": "on", "r-2-topic": "on", "r-2-reply": "on" });
  await admin.post("/admin/forums/new", { type: "forum", title: "Secret" });
});
after(() => { server.close(); server.closeAllConnections(); });

const html = (s: string) => renderMarkdown(s, (n) => ({ id: 1, username: n })).html;
const again = (s: string) => serialize(parse(s)) as string;
const words = (s: string) => html(s).replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();

const SAMPLES = [
  "Hello **bold** and *italic*, _also_, ~~gone~~ and `code *here*`.\nSecond line", "**bold *with italic* inside**", "***both***", "a**b**c", "**a** *b*", "*a* **b**",
  "# One\n\n## Two\n\n#### Four", "- a\n- b\n    - c\n        - d\n- e", "1. a\n2. b", "4. four\n5. five", "- a\n  second line\n- b", "- a\n    1. b\n    2. c",
  "> quote\n>\n> - list\n>\n> > deeper", "> @Ben [wrote](/post/3):\n>\n> text", "```js\nconst a = '**x**';\n\n  indented\n```", "---", "text\n\n---\n\ntext",
  "::: spoiler My title\nhidden **text**\n\n::: spoiler\ninner\n:::\n:::", "| a | b |\n| --- | ---: |\n| **1** | x \\| y |\n| 2 | `c` |",
  "![A cat](/file/AAAAAAAAAAAAAAAAAAAAAA.png)", "![x](https://pics.example/a_b.png) and [a link](https://a.example/x_y_z?a=1&b=2)", "https://a.example/x_y*z", "See https://a.example/a_b_c.",
  "@Ben_the_2nd hello @ab", "\\*not italic\\* \\# \\_x\\_", "\\# no heading", "\\- no list", "1\\. no list", "\\+ no list", "\\::: spoiler", "a | b\n\\| - | - |", "2 * 3 * 4 = 24", "snake_case_name", "a*b*c", "<script>alert(1)</script> & <b>",
  "C:\\path\\*", "a\\\\b", "(a) [b] [c](d)", "**[link](https://a.example)**", "*[link](/topic/3)* after", "Ünïcödé **fëtt** 🎉", "- [ ] task", "**a** **b**", "**~~*all*~~**",
];

test("Writing it back gives the same post", () => {
  for (const s of SAMPLES) {
    assert.equal(html(again(s)), html(s), JSON.stringify([s, again(s)]));
    assert.ok(lossless(s), s);
    assert.equal(again(again(s)), again(s), s); // settles at once
  }
  assert.equal(again("~~**x** y~~"), "**~~x~~** ~~y~~"); // looks the same, only the order inside differs
});

test("Ordinary text stays as it was typed", () => {
  for (const s of ["Hello, how are you? (I'm fine!)", "It costs 5-10 euros, or 7.50.", "a_b_c and 2 * 3", "Mail me: x@y.example", "**Bold** and *italic*", "- a\n- b", "50% off! #sale", "C:\\path"]) assert.equal(again(s), s);
});

test("Words that look like Markdown survive when typed into the finished text", () => {
  const typed = (s: string) => serialize([{ t: "p", l: s.split("\n").map((x) => [{ s: x }]) }]) as string;
  for (const s of ["# no heading", "- no list", "+ no list", "* no list", "1. no list", "2) no list", "> no quote", "--- ", "***", "___", "```", "::: spoiler x", "**stars** and _lines_", "`ticks`", "[a](https://b.example)", "a | b\n--- | ---", "a | b\n| - | - |",
    "\\*", "\\", "~~x~~", "a\n:::", "![x](https://a.example/b.png)", "**", "*a", "https://a.example/_x_ *y*", "@Ben_ *x*"]) {
    const md = typed(s), out = html(md);
    assert.doesNotMatch(out, /<(h\d|ul|ol|blockquote|hr|pre|details|strong|em|del|code|table|img)/, JSON.stringify([s, md, out]));
    assert.equal(words(md), s.replace(/&/g, "&amp;").replace(/>/g, "&gt;").replace(/\s+/g, " ").trim(), JSON.stringify([s, md]));
  }
});

test("Bold signs that would become something else lose their looks, not their words", () => {
  for (const [s, looks] of [["*", { b: true }], ["_", { b: true }], ["-", { b: true }], ["*", { i: true, b: true }], ["---", { d: true }]] as const) {
    const md = serialize([{ t: "p", l: [[{ s, ...looks }]] }]);
    assert.equal(words(md), s, md);
    assert.ok(lossless(md) && lossless(again(md)), md);
  }
});

test("Thousands of random texts keep their words, and the two readers agree", () => {
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  const BITS = ["**", "*", "_", "~~", "`", " ", " ", "\n", "\n\n", "a", "b c", "word", "- ", "    ", "1. ", "> ", "# ", "| ", " | ", "---", "```", "\\", "[x](/y)", "![p](/file/AAAAAAAAAAAAAAAAAAAAAA.png)", "https://a.example/_b", "@Ben", ":::", "::: spoiler t", "ü", "!", "(", "]", "\n- ", "\n  ", "\n| - | - |\n"];
  let kept = 0;
  const N = 6000;
  for (let n = 0; n < N; n++) {
    const s = Array.from({ length: 2 + rnd(14) }, () => BITS[rnd(BITS.length)]).join("");
    if (!lossless(s)) continue; // the editor then stays with the plain text
    kept++;
    assert.equal(words(again(s)), words(s), JSON.stringify([s, again(s)]));
  }
  assert.ok(kept / N > 0.9, `${kept} of ${N}`);
});

test("Long and hostile texts don't make the editor hang", () => {
  for (const s of ["*a ".repeat(6000), "**".repeat(9000), "[".repeat(18000), "_a".repeat(9000), "> ".repeat(9000), "- a\n".repeat(4500), "`a".repeat(9000)]) {
    const t = performance.now();
    lossless(s);
    assert.ok(performance.now() - t < 3000, s.slice(0, 6) + (performance.now() - t));
  }
});

test("Names after @: members only, people from the topic first, nobody who is gone, banned or blocked", async () => {
  const names = async (q: string, b = anna) => (JSON.parse((await b.get(`/api/members?q=${encodeURIComponent(q)}`)).text) as { name: string }[]).map((x) => x.name);
  assert.notEqual((await guest.get("/api/members?q=an")).status, 200);
  assert.deepEqual((await names("an")).sort(), ["An_dy", "Andi", "Anke", "Anton"], "not oneself");
  assert.deepEqual(await names("AN_"), ["An_dy"], "_ is a letter, not a wildcard");
  assert.deepEqual(await names("%"), []); assert.deepEqual(await names(""), []);
  const open = F.createTopic(1, uid("Anton"), "Hello", "Text"), secret = F.createTopic(2, uid("Boss"), "Secret", "Text");
  db.run("UPDATE users SET last_seen_at = 5 WHERE username = 'Anton'");
  const inTopic = async (id: number) => (JSON.parse((await anna.get(`/api/members?q=an&topic=${id}`)).text) as { name: string }[])[0].name;
  assert.equal(await inTopic(open), "Anton");
  F.createReply(db.get("SELECT * FROM topics WHERE id = ?", secret)!, uid("Anton"), "Text");
  assert.notEqual(await inTopic(secret), "Anton", "says nothing about topics one can't see");
  db.run("UPDATE users SET last_seen_at = 9e12, see_online = 'nobody' WHERE username = 'Anke'"); db.run("UPDATE users SET last_seen_at = 8e12 WHERE username = 'Andi'");
  assert.equal((await names("an"))[0], "Andi", "the order doesn't tell who is online but hides it");
  db.run("INSERT INTO blocks (user_id, blocked_id) VALUES (?, ?)", uid("Anna"), uid("Andi"));
  db.run("UPDATE users SET banned_at = 1 WHERE username = 'Anke'"); db.run("UPDATE users SET deleted_at = 1 WHERE username = 'Anton'");
  assert.deepEqual(await names("an"), ["An_dy"]);
  for (let i = 0; i < 130; i++) await anna.get("/api/members?q=x");
  assert.equal((await anna.get("/api/members?q=x")).status, 429);
});

test("The page still has an ordinary text field, and the scripts come from the forum itself", async () => {
  const page = await anna.get("/new-topic?forum=1");
  assert.match(page.text, /<textarea id="f-body" name="body"[^>]*required/);
  assert.match(page.text, /data-editor="mentions"/);
  for (const f of ["rich.js", "markdown.js", "suggest.js"]) { const r = await guest.get(`/static/${f}`); assert.equal(r.status, 200); assert.doesNotMatch(r.text, /https?:\/\/(?![[\\"`\/])[a-z]+\.[a-z]/i); }
});
