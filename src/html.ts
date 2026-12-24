import { translated } from "./i18n.ts";

/** Markup that is already safe and won't be escaped again. */
export class Raw {
  readonly s: string;
  constructor(s: string) { this.s = s; }
  toString() { return this.s; }
}
export const raw = (s: string) => new Raw(s);

const MAP: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => MAP[c]);

function render(v: unknown): string {
  if (v === null || v === undefined || v === false || v === true) return "";
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(render).join("");
  return esc(v);
}

/** Template tag: every interpolated value is escaped automatically, except Raw. The text around them appears in the language of the reader. */
export function html(strings: TemplateStringsArray, ...values: unknown[]): Raw {
  const t = translated(strings);
  if (t) return new Raw(t.strings.reduce((out, s, i) => out + render(values[t.order[i - 1]]) + s));
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += render(values[i]) + strings[i + 1];
  return new Raw(out);
}
