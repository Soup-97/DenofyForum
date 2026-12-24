# Translating

The forum comes in English and German. English lives in the code, every other language is one file in `languages/`, named after its [language code](https://www.w3.org/International/articles/language-tags/), for example `fr.json` or `pt-BR.json`. On your server, use the folder `own/languages/`: updates leave it alone, and a file there can also change single texts of a language that is included.

```bash
npm run denofy -- language fr "Français"
```

This creates the file with all texts still empty, or updates it after a new version: new texts are added, unused ones removed, and what you translated stays. It also says what is missing or broken. Restart the forum to see your work. Empty texts appear in English.

```json
{ "name": "Français", "words": { "Save": "Enregistrer", "Log in to {0}?": "Se connecter à {0} ?", "topics": { "one": "sujet", "other": "sujets" } } }
```

- `{0}`, `{1}` are names, numbers or other values. Put them wherever your language needs them, but keep all of them.
- `<1>…</1>` is a link or bold text. Keep the pairs, translate what is between them.
- Spaces at the start or end belong to the text.
- Words that depend on a number have one form per category of your language, for example `one`, `few`, `many` and `other`. The number itself stands before the word.
- Markup of your own has no effect, it is shown as text.

## Which language people see

Members choose in their settings, guests at the bottom of the page. Without a choice, guests get the language of their browser if there is one, and everybody else the forum's language under Admin, General. Emails and notifications arrive in the language of whoever reads them. Posts, forum names and pages with your rules stay as you wrote them. The description of the API and the command line are in English.

## In the code

Text inside `` html`…` `` is found by itself. Everywhere else, write `tr("Save")` or `` tr`Log in to ${name}?` ``, and `plural(n, "topic", "topics")` for numbers. Write whole sentences, not pieces glued together. `tests/language.test.ts` opens every page in a made-up language and fails if it finds a text that can't be translated, or one that is missing in German.
