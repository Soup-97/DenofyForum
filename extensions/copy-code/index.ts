import { html, tr, type Extension } from "../../src/extension.ts";

/** Shows how an extension brings its own script and style sheet. */
export default {
  setup(api) {
    api.style("copy.css");
    api.script("copy.js");
    // The script takes its words from here, in the language of the reader.
    api.block("page.bottom", () => html`<template id="copy-code" data-copy="${tr("Copy")}" data-done="${tr("Copied")}"></template>`);
  },
} satisfies Extension;
