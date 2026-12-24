/** The look chosen by the administrators: colours, fonts, corners, logo and own CSS. */
import { createHash } from "node:crypto";
import { db } from "./db.ts";
import { ACCENTS, settings, type Settings } from "./settings.ts";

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
const BLACK: Rgb = [0, 0, 0], WHITE: Rgb = [255, 255, 255], PANEL = "#1a1f1e", BACK = "#eef1f0";
const washOf = (hex: string, dark: boolean) => text(mix(parse(hex), dark ? parse(PANEL) : WHITE, dark ? 0.16 : 0.12));

/** Any two colours become a set that can be read in light and dark. */
export function palette(bar: string, accent: string) {
  const day = until(parse(accent), BLACK, (h) => contrast(h, washOf(h, false)) >= 4.7 && contrast(h, BACK) >= 4.7);
  const night = until(parse(accent), WHITE, (h) => contrast(h, washOf(h, true)) >= 4.7 && contrast(h, PANEL) >= 7);
  return { bar: until(parse(bar), BLACK, (h) => contrast(h, "#ffffff") >= 7), day, night, washDay: washOf(day, false), washNight: washOf(night, true) };
}

/* ---------- Fonts ---------- */

/** Fonts that devices bring along, so nothing has to be loaded from anywhere. */
export const FONTS: Record<string, [label: string, stack: string]> = {
  "": ["Standard", ""],
  system: ["The device's own", "system-ui, sans-serif"],
  classic: ["Classic", 'Helvetica, Arial, "Liberation Sans", sans-serif'],
  wide: ["Wide", 'Verdana, "DejaVu Sans", sans-serif'],
  book: ["Like a book", 'Charter, "Bitstream Charter", "Sitka Text", Cambria, Georgia, serif'],
  round: ["Round", 'ui-rounded, "SF Pro Rounded", Quicksand, "Arial Rounded MT Bold", Calibri, sans-serif'],
  own: ["Your own, uploaded below", '"Forum font", system-ui, sans-serif'],
};
export const CORNERS: Record<string, string> = { "0": "Square", "4": "Slightly round", "8": "Round", "16": "Very round" };

/* ---------- Logo, icon and font file ---------- */

export const ASSETS: Record<string, { max: number; types: string[] }> = {
  logo: { max: 300_000, types: ["image/png", "image/jpeg", "image/webp", "image/svg+xml"] },
  icon: { max: 1_500_000, types: ["image/png"] },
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

/** Added by extensions, before the administrators' own CSS. */
export const extensionStyles: string[] = [];

export type Look = Pick<Settings, "accent" | "colorBar" | "colorAccent" | "font" | "fontHeads" | "corners">;
/** Only settings that differ from the standard produce CSS. */
export function lookCss(s: Look): string {
  let css = "";
  if (s.accent === "own") {
    const p = palette(isColor(s.colorBar) ? s.colorBar : "#174a38", isColor(s.colorAccent) ? s.colorAccent : "#17634a");
    css += `:root[data-accent] { --bar: ${p.bar}; --accent: light-dark(${p.day}, ${p.night}); --btn: light-dark(${p.day}, ${p.night}); --wash: light-dark(${p.washDay}, ${p.washNight}); }\n`;
  }
  const font = asset("font");
  if (font && (s.font === "own" || s.fontHeads === "own")) css += `@font-face { font-family: "Forum font"; src: url("${font}") format("woff2"); font-weight: 100 900; font-display: swap; }\n`;
  if (FONTS[s.font]?.[1]) css += `:root { --font: ${FONTS[s.font][1]}; }\n`;
  if (FONTS[s.fontHeads]?.[1]) css += `h1, h2, h3, .brand { font-family: ${FONTS[s.fontHeads][1]}; }\n`;
  if (s.corners !== "8" && Object.hasOwn(CORNERS, s.corners)) css += `:root { --radius: ${Number(s.corners)}px; }\n`;
  return css;
}
/** Without `own`, the administrators' CSS is left out, so that they can repair it. */
export const styleSheet = (own = true): string => { const s = settings(); return [lookCss(s), ...extensionStyles, own ? s.css : ""].filter(Boolean).join("\n"); };
export function styleLink(own = true): string {
  const css = styleSheet(own);
  return css && `/style.css?${own ? "" : "plain=1&"}v=${createHash("sha256").update(css).digest("base64url").slice(0, 10)}`;
}
const BARS: Record<string, string> = { green: "#174a38", blue: "#1d3a66", red: "#6b1f33", slate: "#2c3440" };
/** Colour of the header, for the frame around the app on phones. */
export const barColor = (s = settings()) => s.accent === "own" && isColor(s.colorBar) ? palette(s.colorBar, "#17634a").bar : BARS[s.accent] ?? BARS.green;
export const accents = () => ({ ...ACCENTS, own: "Your own" });
