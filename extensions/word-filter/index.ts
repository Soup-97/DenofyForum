import type { Extension } from "../../src/extension.ts";

/** Replaces unwanted words with asterisks when saving. */
export default {
  setup(api) {
    api.settings([{ name: "words", label: "Unwanted words, one per line", type: "long", hint: "Applies to everything saved from now on. Matches whole words, upper or lower case." }]);

    let from = "", words: RegExp | undefined;
    api.filterText((text) => {
      const now = api.option("words");
      if (now !== from) {
        from = now;
        const list = now.split("\n").map((w) => w.trim()).filter(Boolean).slice(0, 500).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        words = list.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${list.join("|")})(?![\\p{L}\\p{N}])`, "giu") : undefined;
      }
      return words ? text.replace(words, (w) => "＊".repeat(w.length)) : text;
    });
  },
} satisfies Extension;
