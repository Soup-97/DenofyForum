/** The look: a theme, changed by what the administrators chose: colours, fonts, corners, logo and own CSS. */
import { createHash } from "node:crypto";
import { config } from "./config.ts";
import { db } from "./db.ts";
import { ACCENTS, settings, type Settings } from "./settings.ts";
import { COLORS, DEFAULT_THEME, theme, type Colors, type Theme } from "./themes.ts";

/* ---------- Colours that stay readable ---------- */

type Rgb = [number, number, number];
export const isColor = (s: string) => /^#[0-9a-f]{6}$/i.test(s);
const parse = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const text = (c: Rgb) => "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
const mix = (a: Rgb, b: Rgb, part: number) => a.map((v, i) => v * part + b[i] * (1 - part)) as Rgb;
function light(c: Rgb) {
  const [r, g, b] = c.map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** Contrast as defined by WCAG, from 1 to 21. */
export const contrast = (a: string, b: string) => { const x = light(parse(a)), y = light(parse(b)); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
/** Moves a colour towards black or white in small steps until it passes. */
function until(c: Rgb, goal: Rgb, passes: (hex: string) => boolean): string {
  for (let step = 0; step < 60 && !passes(text(c)); step++) c = mix(c, goal, 0.94);
  return text(c);
}
const BLACK: Rgb = [0, 0, 0], WHITE: Rgb = [255, 255, 255];
const LIGHT = { bg: "#f4f6f5", panel: "#ffffff" }, DARK = { bg: "#101413", panel: "#181d1c" };

/** Any two colours become a set that can be read in light and dark on the panels of the theme. */
export function palette(bar: string, accent: string, t?: Pick<Theme, "light" | "dark">) {
  const on = { light: { ...LIGHT, ...t?.light }, dark: { ...DARK, ...t?.dark } };
  const washOf = (hex: string, dark: boolean) => text(mix(parse(hex), parse(dark ? on.dark.panel : on.light.panel), dark ? 0.16 : 0.12));
  const day = until(parse(accent), BLACK, (h) => contrast(h, "#ffffff") >= 4.7 && contrast(h, washOf(h, false)) >= 4.7 && contrast(h, on.light.bg) >= 4.7);
  const night = until(parse(accent), WHITE, (h) => contrast(h, washOf(h, true)) >= 4.7 && contrast(h, on.dark.panel) >= 7);
  return { bar: until(parse(bar), BLACK, (h) => contrast(h, "#ffffff") >= 7), day, night, washDay: washOf(day, false), washNight: washOf(night, true) };
}

/* ---------- Fonts ---------- */

/** Fonts that devices bring along, so nothing has to be loaded from anywhere. */
export const FONTS: Record<string, [label: string, stack: string]> = {
  "": ["As the theme has it", ""],
  standard: ["Standard", 'Geist, "Segoe UI", system-ui, sans-serif'],
  system: ["The device's own", "system-ui, sans-serif"],
  classic: ["Classic", 'Helvetica, Arial, "Liberation Sans", sans-serif'],
  wide: ["Wide", 'Verdana, "DejaVu Sans", sans-serif'],
  book: ["Like a book", 'Charter, "Bitstream Charter", "Sitka Text", Cambria, Georgia, serif'],
  round: ["Round", 'ui-rounded, "SF Pro Rounded", Quicksand, "Arial Rounded MT Bold", Calibri, sans-serif'],
  own: ["Your own, uploaded below", '"Forum font", system-ui, sans-serif'],
};
export const CORNERS: Record<string, string> = { "": "As the theme has them", "0": "Square", "4": "Slightly round", "8": "Round", "12": "Rounder", "16": "Very round" };

/* ---------- Logo, icon and font file ---------- */

export const ASSETS: Record<string, { max: number; types: string[] }> = {
  logo: { max: 300_000, types: ["image/png", "image/jpeg", "image/webp", "image/svg+xml"] },
  icon: { max: 1_500_000, types: ["image/png"] },
  banner: { max: 2_000_000, types: ["image/jpeg", "image/png", "image/webp"] },
  font: { max: 1_000_000, types: ["font/woff2"] },
};
export function kindOf(b: Buffer): string {
  if (b.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  if (b.toString("latin1", 0, 4) === "wOF2") return "font/woff2";
  if (/^\uFEFF?\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*|<!DOCTYPE svg[^>]*>\s*)*<svg[\s>]/i.test(b.toString("utf8", 0, 4000))) return "image/svg+xml";
  return "";
}
/** Address of an uploaded file, or "" if there is none. */
export function asset(name: string): string {
  const at = db.value("SELECT updated_at FROM assets WHERE name = ?", name);
  return at ? `/asset/${name}?v=${at}` : "";
}

/* ---------- The style sheet ---------- */

export type Look = Pick<Settings, "accent" | "colorBar" | "colorAccent" | "font" | "fontHeads" | "corners" | "header" | "menu" | "posts">;
/** Bar and accent of the choices offered. */
const SEEDS: Record<string, [bar: string, accent: string]> = { green: ["#174a38", "#17634a"], blue: ["#1d3a66", "#23539c"], red: ["#6b1f33", "#8f2743"], slate: ["#2c3440", "#3a4a60"], violet: ["#3d2a6b", "#6442b8"], orange: ["#6e3210", "#a8480c"] };
/** The theme in the colours that were chosen, if it brings them along. */
export const dressed = (t: Theme, accent = settings().accent): Theme => { const v = Object.hasOwn(t.variants, accent) && t.variants[accent]; return v ? { ...t, light: { ...t.light, ...v.light }, dark: { ...t.dark, ...v.dark } } : t; };
const paletteFor = (s: Look, t: Theme) => {
  if (Object.hasOwn(t.variants, s.accent)) return;
  const seed = s.accent === "own" ? [isColor(s.colorBar) ? s.colorBar : "#174a38", isColor(s.colorAccent) ? s.colorAccent : "#17634a"] : SEEDS[s.accent];
  return seed && palette(seed[0], seed[1], t);
};
const headerOf = (s: Look, t: Theme) => s.header === "color" || s.header === "plain" ? s.header : t.header;

/** Menu at the top or at the side. */
export const layoutOf = (t: Theme, s: Pick<Look, "menu"> = settings()): Theme["layout"] => s.menu === "top" || s.menu === "side" ? s.menu : t.layout;

/** Who wrote a post: above the text, or in a column of its own. */
export const postsOf = (t: Theme, s: Pick<Look, "posts"> = settings()): Theme["posts"] => s.posts === "flow" || s.posts === "column" ? s.posts : t.posts;

const colorsCss = (t: Pick<Theme, "light" | "dark">) => {
  const pair = (n: keyof Colors) => { const a = t.light[n] ?? t.dark[n], b = t.dark[n] ?? a; return a === b ? a : `light-dark(${a}, ${b})`; };
  const colors = COLORS.filter((n) => t.light[n] || t.dark[n]).map((n) => `--${n}: ${pair(n)};`);
  return colors.length ? `:root { ${colors.join(" ")} }\n` : "";
};
/** The theme as CSS. */
export function themeCss(t: Theme): string {
  let css = colorsCss(t);
  if (t.scheme !== "both") css += `:root:root { color-scheme: ${t.scheme}; }\n`;
  return css + t.css;
}
/** What the administrators changed about a theme. */
export function lookCss(s: Look, t: Theme): string {
  let css = "";
  const p = paletteFor(s, t), v = dressed(t, s.accent);
  if (v !== t) css += ":root" + colorsCss(v);
  if (p) css += `:root:root { --bar: ${p.bar}; --accent: light-dark(${p.day}, ${p.night}); --btn: light-dark(${p.day}, ${p.night}); --btnink: light-dark(#ffffff, #0d1a15); --wash: light-dark(${p.washDay}, ${p.washNight}); }\n`;
  if (headerOf(s, t) === "color") css += `:root:root { --top: var(--bar); --topink: #fff; }\n`;
  const font = asset("font"), body = FONTS[s.font || t.font]?.[1], heads = FONTS[s.fontHeads || t.fontHeads]?.[1];
  if (font && (s.font === "own" || s.fontHeads === "own")) css += `@font-face { font-family: "Forum font"; src: url("${font}") format("woff2"); font-weight: 100 900; font-display: swap; }\n`;
  if (body) css += `:root:root { --font: ${body}; }\n`;
  if (heads) css += `:root:root { --heads: ${heads}; }\n`;
  const corners = Object.hasOwn(CORNERS, s.corners) && s.corners !== "" ? Number(s.corners) : t.corners;
  if (corners !== 12) css += `:root:root { --radius: ${corners}px; }\n`;
  return css;
}
/** Without `own`, the administrators' CSS is left out, so that they can repair it. */
export function styleSheet(id = settings().theme, own = true): string {
  if (config.safeMode) return "";
  const s = settings(), t = theme(id);
  return [themeCss(t), lookCss(s, t), own ? s.css : ""].filter(Boolean).join("\n");
}
const versions = new Map<string, string>();
export function styleLink(id: string, own = true): string {
  const css = styleSheet(id, own);
  if (!css) return "";
  let v = versions.get(css);
  if (!v) { if (versions.size > 50) versions.clear(); versions.set(css, v = createHash("sha256").update(css).digest("base64url").slice(0, 10)); }
  return `/style.css?theme=${id}${own ? "" : "&plain=1"}&v=${v}`;
}
/** Colour of the header, for the frame around the app on phones. */
export function barColor(id = settings().theme) {
  const s = settings(), t = dressed(theme(id));
  return headerOf(s, t) === "color" ? paletteFor(s, t)?.bar ?? t.light.bar ?? t.dark.bar ?? "#174a38" : t.scheme === "dark" ? t.dark.panel ?? DARK.panel : t.light.panel ?? LIGHT.panel;
}
/** Text on this theme that is hard to read. For whoever makes or uploads one. */
export function weakSpots(t: Theme): string[] {
  const pairs: [keyof Colors, keyof Colors][] = [["ink", "bg"], ["ink", "panel"], ["ink", "sunk"], ["ink", "wash"], ["soft", "bg"], ["soft", "panel"], ["soft", "sunk"], ["accent", "bg"], ["accent", "panel"], ["accent", "wash"], ["btnink", "btn"], ["tally", "panel"], ["bad", "panel"], ["bad", "badwash"]];
  const out: string[] = Object.keys(t.variants).flatMap((k) => weakSpots({ ...dressed(t, k), variants: {} }).map((x) => `${k}: ${x}`)), base = theme(DEFAULT_THEME);
  for (const scheme of ["light", "dark"] as const) {
    if (t.scheme !== "both" && t.scheme !== scheme) continue;
    const c = { ...base[scheme], ...t[scheme] };
    for (const [a, b] of pairs) if (c[a] && c[b] && contrast(c[a], c[b]) < 4.5) out.push(`${a} / ${b} (${scheme}) ${contrast(c[a], c[b]).toFixed(1)}`);
  }
  return out;
}
export const accents = () => ({ "": "As the theme has them", ...ACCENTS, own: "Your own" });

/** The theme in use together with everything that was changed about it, as a theme of its own. */
export function lookAsTheme(): Theme {
  const s = settings(), t = dressed(theme(s.theme)), p = paletteFor(s, t);
  const corners = s.corners !== "" && Object.hasOwn(CORNERS, s.corners) ? Number(s.corners) : t.corners, own = (chosen: string, other: string) => chosen && chosen !== "own" ? chosen : other;
  return { ...t, variants: {}, name: s.name.slice(0, 40), description: "", author: "", version: "", layout: layoutOf(t, s), header: headerOf(s, t), posts: postsOf(t, s), corners, font: own(s.font, t.font), fontHeads: own(s.fontHeads, t.fontHeads),
    light: { ...t.light, ...(p ? { bar: p.bar, accent: p.day, btn: p.day, btnink: "#ffffff", wash: p.washDay } : {}) }, dark: { ...t.dark, ...(p ? { bar: p.bar, accent: p.night, btn: p.night, btnink: "#0d1a15", wash: p.washNight } : {}) },
    css: [t.css, s.css].filter(Boolean).join("\n") };
}
