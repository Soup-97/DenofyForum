import { html, tr, type Extension } from "../../src/extension.ts";

/** Replaces unwanted words with asterisks when saving. Doubles as the example for writing your own extension. */
export default {
  name: "Word filter",
  description: "Replaces unwanted words in titles, posts and messages with asterisks.",
  settingsPath: "/admin/word-filter",
  setup(api) {
    let words: string[] = [];
    const parse = (text: string) => { words = text.split("\n").map((w) => w.trim()).filter(Boolean).slice(0, 500); };
    parse(api.load("words"));

    api.filterText((text) => {
      if (!words.length) return text;
      const list = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
      return text.replace(new RegExp(`(?<![\\p{L}\\p{N}])(?:${list})(?![\\p{L}\\p{N}])`, "giu"), (w) => "＊".repeat(w.length));
    });
    api.get("/admin/word-filter", (c) => {
      c.needAdmin();
      return api.page(c, tr("Word filter"), html`<h1>Word filter</h1><form method="post" class="panel form"><div class="field">
        <label for="w">Unwanted words, one per line</label><textarea id="w" name="words" rows="10">${"\n"}${words.join("\n")}</textarea>
        <small>Applies to everything saved from now on. Matches whole words, upper or lower case.</small></div><button class="btn">Save</button></form>`);
    });
    api.post("/admin/word-filter", async (c) => {
      c.needAdmin();
      const text = (await c.form()).text("words").slice(0, 20_000);
      api.save("words", text);
      parse(text);
      return c.redirect("/admin/word-filter", "Word list saved.");
    });
  },
} satisfies Extension;
