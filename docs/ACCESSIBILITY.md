# Accessibility

Denofy aims for [WCAG 2.2](https://www.w3.org/TR/WCAG22/), level AA. This page says what was checked and what was not, so that you can judge for yourself. It is not a certificate.

## Checked in December 2026

A script of our own opened 42 pages in the browser: 14 as a guest, 28 as an administrator. Each was shown 1280, 800 and 320 pixels wide, in light and dark, with the four themes of that time. That makes 1008 views. The last run found nothing in these areas, except where noted:

| What | Criterion |
| --- | --- |
| Contrast of text and placeholders, at least 4.5:1 (large text 3:1) | 1.4.3 |
| Contrast of field borders and the focus frame, at least 3:1 | 1.4.11 |
| No sideways scrolling at 320 pixels; tables scroll on their own | 1.4.10 |
| Buttons and links at least 24 by 24 pixels, or far enough apart | 2.5.8 |
| Every control shows a focus frame, which the fixed header and the quick menu on phones never hide. Walked with the Tab key through 4 pages in all themes | 2.4.7, 2.4.11 |
| Every field has a label, every button and link a name | 1.3.1, 4.1.2 |
| One main heading per page, no skipped levels, named navigation areas, table headings, language and title | 1.3.1, 2.4.2, 2.4.6, 3.1.1 |
| No duplicate IDs, no references to missing elements | 1.3.1, 4.1.2 |

By hand, with the keyboard, on a topic page, also before the new design: the link that skips to the content, and the way through the buttons.

By design: everything works without JavaScript, passwords and login codes can be pasted (3.3.8), notices and errors are announced (4.1.3), nothing moves on its own.

After the new look for 1.1, the tool [axe](https://github.com/dequelabs/axe-core) checked 53 pages, 1280 and 320 pixels wide, in light and dark, in blue and in green. It left one thing: under Moderation, the wide table of the team can be scrolled sideways on phones, but doesn't always get the focus. The walk with the Tab key was not repeated.

## Found and fixed

- The yellow focus frame was hardly visible on light pages
- Borders of fields were too faint in dark mode and in the search field
- Breadcrumbs, dates and post numbers were too small to hit reliably
- The admin area was wider than a small screen
- Some lists and tables had no headings

## Not checked

- Themes and CSS by others. For uploaded themes, the gallery warns about colours that are hard to read
- With a screen reader such as VoiceOver or NVDA
- With people who depend on assistive technology
- Voice control, increased text spacing, Windows contrast themes
- The editor that shows the finished text works with the keyboard alone, and Tab leaves it except in tables and lists. We haven't tried it with a screen reader. **Markdown** above it switches to an ordinary text field
- Content: members write their own posts. Pictures need a description, which the editor asks for but can't enforce

If something doesn't work for you, please open an issue. Tell us the page, your browser and the tools you use.
