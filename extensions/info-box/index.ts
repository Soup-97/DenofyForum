import { html, raw, render, type Extension } from "../../src/extension.ts";

/** A text by the administrators. Shows how settings and blocks work together. */
export default {
  setup(api) {
    api.settings([
      { name: "title", label: "Heading", value: "", max: 60 },
      { name: "text", label: "Text", type: "long", max: 5000, hint: "You can use Markdown." },
      { name: "place", label: "Place", type: "choice", value: "aside", choices: [["top", "Above the forums"], ["aside", "Beside the forums"]] },
      { name: "guests", label: "Only show it to guests", type: "yesno", value: "0" },
    ]);
    const box = (place: string) => (c: { user: unknown }) => {
      const text = api.option("text"), title = api.option("title");
      if (!text || api.option("place") !== place || (c.user && api.option("guests") === "1")) return;
      return html`<section class="panel form">${title && html`<h2>${title}</h2>`}<div class="prose">${raw(render(text).html)}</div></section>`;
    };
    api.block("home.top", box("top"));
    api.block("home.aside", box("aside"));
  },
} satisfies Extension;
