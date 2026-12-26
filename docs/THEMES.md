# Themes

A theme sets the look of the whole forum: colours, fonts, corners, layout and CSS. It contains no programs and can't load anything from other sites.

One comes with Denofy: Standard, in blue and in green, both light and dark. It is in the folder `themes/modern/`. Under Admin, Themes you choose its colour with one click and add other themes. You can try those out first, which only you see. If you allow it there, members can choose their own.

Small changes don't need a theme. Under Admin, Style you change colours, fonts, corners, logo and icon, and add your own CSS. “Download my style as a theme” makes one file of it for other forums.

## Your own theme

`npm run denofy -- theme:new my-theme` copies the theme in use to `own/themes/my-theme/`, or to `themes/my-theme/` if there is no folder `own/`. Then open Admin, Themes and try it out. Reload that page after every change.

```
themes/my-theme/
  theme.json
  theme.css    optional, comes after the forum's own style sheet
```

```json
{
  "denofy": 1,
  "name": "My theme",
  "description": "What is special about it",
  "author": "You",
  "version": "1.0.0",
  "layout": "side",
  "header": "plain",
  "posts": "flow",
  "scheme": "both",
  "corners": 12,
  "font": "",
  "fontHeads": "",
  "light": { "accent": "#0f6b4c", "btn": "#0f6b4c" },
  "dark": { "accent": "#74d3ad", "btn": "#74d3ad" }
}
```

To share it, press “Download” in the gallery. That makes a single file, with the CSS in the field `css`, which others add under Admin, Themes.

| Field | Values |
| --- | --- |
| `denofy` | Version of this format, currently `1` |
| `layout` | `side`: menu and forums at the side. `top`: menu in the header |
| `header` | `plain`: like the panels. `color`: in the colour `bar`, with white text |
| `posts` | Who wrote a post. `flow`: above the text. `column`: in a column beside it, with a large picture and the rank |
| `scheme` | `both`, or only `light` or `dark` |
| `corners` | Radius in pixels, 0 to 32 |
| `font`, `fontHeads` | `standard`, `system`, `classic`, `wide`, `book` or `round`, or empty for the default. Nothing is loaded, the fonts come from the device |

## Colours

Every colour is written as `#rrggbb`. What you leave out comes from Standard.

| Name | Use | Has to be readable on |
| --- | --- | --- |
| `bg` | Background of the page | |
| `panel` | Boxes, posts, menus | |
| `sunk` | Quotes, code, areas inside boxes | |
| `ink` | Text | `bg`, `panel`, `sunk` |
| `soft` | Less important text | `bg`, `panel`, `sunk` |
| `line` | Lines | |
| `accent` | Links and what is selected | `bg`, `panel`, `wash` |
| `wash` | Background of what is selected | |
| `btn`, `btnink` | Buttons and their text | each other |
| `mark` | Yellow marks | |
| `tally` | “new” | `bg`, `panel` |
| `bad`, `badwash` | Errors, and their background | each other |
| `bar` | Header with `"header": "color"` | white |

For uploaded themes, the gallery says where text would be hard to read, measured with the 4.5:1 of WCAG 2.2 AA.

### Variants

A theme can bring the same look in other colours. Each shows up under Admin, Themes with a button of its own, and under Admin, Style in the list of colours. A variant names only what is different:

```json
"variants": {
  "green": { "light": { "accent": "#17694a", "btn": "#1a7550" }, "dark": { "accent": "#86d8b0", "btn": "#1c7a54" } }
}
```

The names are those of the colours under Admin, Style: `green`, `blue`, `red`, `slate`, `violet` and `orange`. For colours without a variant, Denofy works out header, links and buttons itself.

## CSS

In CSS, the colours are called `var(--bg)`, `var(--panel)` and so on, and fit light and dark by themselves. There are also:

| Variable | Meaning |
| --- | --- |
| `--top`, `--topink` | Header and its text |
| `--edge` | Borders of fields |
| `--radius`, `--small` | Corners of boxes, and of buttons and fields |
| `--shadow`, `--lift` | Shadows of boxes and menus |
| `--cap` | Strips above forums, topics and boxes |
| `--stuck` | Height of the header that stays while scrolling |
| `--font`, `--heads` | Fonts for text and headings |

These names stay as long as `denofy` is 1. The names of classes can change with updates, so prefer the variables where you can.

If a theme makes the forum unusable, start the server with `SAFE_MODE=1` and choose another one.
