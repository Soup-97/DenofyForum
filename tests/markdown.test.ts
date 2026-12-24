import test from "node:test";
import assert from "node:assert/strict";
import { renderMarkdown } from "../src/markdown.ts";

const known = (n: string) => (n.toLowerCase() === "mara" ? { id: 7, username: "Mara" } : undefined);
const md = (s: string) => renderMarkdown(s, known).html.trim();

test("Basic formatting", () => {
  assert.equal(md("**bold** and *italic* and `a<b`"), "<p><strong>bold</strong> and <em>italic</em> and <code>a&lt;b</code></p>");
  assert.equal(md("snake_case_name"), "<p>snake_case_name</p>");
  assert.equal(md(String.raw`\*not italic\*`), "<p>*not italic*</p>");
  assert.equal(md("- a\n- b"), "<ul><li>a</li><li>b</li></ul>");
  assert.equal(md("3. a\n4. b"), '<ol start="3"><li>a</li><li>b</li></ol>');
  assert.equal(md("- a\n  - b"), "<ul><li>a\n<ul><li>b</li></ul></li></ul>");
  assert.equal(md("```js\n<x>\n```"), '<pre><code data-lang="js">&lt;x&gt;</code></pre>');
  assert.match(md("> outer\n> > inner"), /<blockquote><p>outer<\/p>\n<blockquote><p>inner<\/p>/);
});

test("Mentions only for existing members, not inside code", () => {
  const r = renderMarkdown("Hello @mara and @nobody, `@mara`", known);
  assert.deepEqual(r.mentions, [7]);
  assert.equal((r.html.match(/class="mention"/g) ?? []).length, 1);
  assert.deepEqual(renderMarkdown("mail@mara.example", known).mentions, []);
});

test("Injected HTML and script links have no effect", () => {
  const evil = [
    "<script>alert(1)</script>", '<img src=x onerror="alert(1)">', "[x](javascript:alert(1))", "[x](//evil.example)", "[x](/\\evil.example)",
    '![" onerror="alert(1)](https://a.example/x.png)', '[x](https://a.example/"onmouseover="alert(1))', "**<b onclick=x>**", "> <svg onload=x>",
    "```\"><script>x\n</code><script>\n```", '![x](https://a.example/`"onerror=x`)', "https://a.example/<script>",
  ];
  for (const s of evil) {
    const out = md(s);
    // Strip everything the renderer may create itself; no tag may be left over.
    const rest = out.replace(/<\/?(?:p|strong|em|del|code|pre|ul|ol|li|blockquote|h[3-6]|br|hr)>/g, "")
      .replace(/<a href="(?:https?:\/\/|\/(?![\/\\]))[^"<>]*"(?: rel="nofollow ugc noopener" target="_blank")?>|<\/a>/g, "")
      .replace(/<img src="https:\/\/[^"<>]*" alt="[^"<>]*" loading="lazy" referrerpolicy="no-referrer">/g, "");
    assert.doesNotMatch(rest, /[<>]/, `${s} => ${out}`);
  }
});

test("Long, malicious input stays fast", () => {
  for (const s of ["*", "**a", "_a ", "[", "[a](", "`", "> ", "@aaa", "~~a", "- ", "https://", "  - a\n", "![a](https://"]) {
    const t = performance.now();
    renderMarkdown(s.repeat(Math.floor(20_000 / s.length)), known);
    const ms = performance.now() - t;
    assert.ok(ms < 500, `${JSON.stringify(s)}: ${ms.toFixed(0)} ms`);
  }
});
