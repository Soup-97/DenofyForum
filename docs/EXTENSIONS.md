# Writing extensions

An extension adds functions to the forum. It is a folder in `own/extensions/`, which updates never touch. Older forums may have theirs in `extensions/`, beside those of Denofy. That still works, and with Deno it is the only way:

```
own/extensions/my-extension/
  extension.json     who it is
  index.ts           what it does
  public/            files for browsers: styles, scripts, pictures (optional)
  languages/de.json  translations of its texts (optional)
```

Start with `npm run denofy -- extension:new my-extension`, then switch it on under Admin, Extensions. No restart is needed. After changing the code, restart the forum.

> Extensions have full access to the server and the database. Only switch on code from a source you trust. The code of extensions that are off is never read.

If you only want to change how the forum looks, write a [theme](THEMES.md). Themes contain no programs.

## An example

`extension.json`:

```json
{ "denofy": 1, "name": "Rules reminder", "description": "Greets people above the forums.", "version": "1.0.0", "author": "You" }
```

`index.ts`:

```ts
import { html, type Extension } from "../../src/extension.ts";

export default {
  setup(api) {
    api.settings([{ name: "text", label: "Greeting", value: "Be kind to each other." }]);
    api.block("home.top", () => html`<p class="note">${api.option("text")}</p>`);
    api.on("post.created", ({ postId, pending }) => console.log("New post", postId, pending));
  },
} satisfies Extension;
```

`html` escapes every value you put in. Use `raw()` only for text that is safe already.

Three small extensions come with Denofy:

| Extension | Shows |
| --- | --- |
| [word-filter](../extensions/word-filter/index.ts) | Changing texts before they are saved |
| [info-box](../extensions/info-box/index.ts) | Settings and blocks |
| [copy-code](../extensions/copy-code/index.ts) | Your own script and style sheet |

## extension.json

| Field | Meaning |
| --- | --- |
| `denofy` | Version of this interface, currently `1` |
| `name`, `description` | Shown in the admin area |
| `version`, `author`, `homepage` | Optional. `homepage` has to begin with `https://` |
| `needs` | Folders of other extensions that have to run first, e.g. `["word-filter"]` |

## What `api` offers

| Function | Purpose |
| --- | --- |
| `settings(list)` | Questions for administrators. The forum builds the page and checks the answers |
| `option(name)` | The current answer, always as text. Yes is `"1"` |
| `block(place, fn, order?)` | Show something in a place of a page, see below. A lower `order` comes first |
| `on(event, fn)` | React to an event, see below |
| `filterText(fn)` | Change titles, posts, polls and messages before they are saved |
| `check(fn)` | Refuse a post: return the reason, which the member sees |
| `get(path, fn)`, `post(path, fn)` | Your own addresses. **Check permissions yourself** with `c.need()`, `c.needAdmin()` or `c.access.can(…)`. Forms are protected against forged requests |
| `page(c, title, body)` | Show content as a page of the forum. Below `/admin/`, the menu of the administration stands beside it |
| `nav(href, label)` | An entry in the main menu |
| `admin(href, label)` | An entry in the menu of the administration, under “From extensions”. Use it for your own pages below `/admin/`. Only full administrators see it. Your page still has to call `c.needAdmin()` |
| `style(file)`, `script(file)` | Load a file from `public/` on every page. Other scripts, also inside the page, are blocked by the browser |
| `every(minutes, fn)` | Regular work |
| `tables(steps)` | Your own tables, as a list of SQL. Every step runs once, so only add new ones at the end |
| `alert(userId, text, link)` | Tell a member something. `text` is a function, called in their language |
| `theme(id, theme)` | Bring a [theme](THEMES.md) along |
| `load(key)`, `save(key, value)` | Remember something that isn't a setting |
| `db` | The database. Its tables can change with any update; your own don't |
| `stop(fn)` | Clean up when the extension is switched off. Everything registered through `api` ends by itself |

Types of settings: `text`, `long`, `number` (with `min` and `max`), `yesno`, `choice` (with `choices`) and `forum`.

## What you can import

From `../../src/extension.ts`:

| Name | Purpose |
| --- | --- |
| `html`, `raw` | Text for pages. `html` escapes every value, `raw` marks text that is safe already |
| `tr` | Translate a text |
| `render(markdown)` | Turn Markdown into safe HTML |
| `HttpError` | Stop with an error page: `throw new HttpError(404, "This doesn't exist.")` |
| `field`, `select`, `editor`, `problem` | Parts of forms: a line of text, a choice, the editor for posts, the box with an error |
| `avatar`, `userLink`, `when`, `icon` | A member's picture, a link to a member, a time, a symbol |
| `API` | The version of this interface as a number |

The types `Extension`, `Api`, `Ctx`, `Events`, `Slots` and `Setting` help your editor.

## Places for blocks

| Place | Where | Data |
| --- | --- | --- |
| `page.top`, `page.bottom` | Above and below the content of every page | |
| `side` | Below the forums at the side. With the menu at the top, beside the forums on the first page | |
| `menu` | In the member's own menu | |
| `footer` | Among the links at the bottom | |
| `home.top`, `home.aside`, `home.bottom` | First page | |
| `forum.top` | Forum | `forum` |
| `topic.top`, `topic.bottom` | Topic | `topic` |
| `post.author`, `post.bottom` | Beside the author, below the text | `post`, `topic` |
| `member.bottom` | Profile | `member` |

The function gets the request (`c`, with `c.user`) and the data. Return nothing to show nothing. On a page of posts, `post.bottom` runs for each of them, so keep it quick.

## Events

| Event | When |
| --- | --- |
| `topic.created`, `post.created` | Somebody wrote a topic or a reply, perhaps still waiting for approval |
| `topic.published`, `post.published` | Others can see it now |
| `post.edited`, `topic.solved` | A post was changed, a solution was chosen |
| `report.created` | A post was reported |
| `user.registered` | There is a new member |

## Texts

Write them in English and add `languages/de.json` with the English text as the key. Texts directly in `html` and all names of settings are translated by themselves, others through `tr("…")`. See [TRANSLATING.md](TRANSLATING.md).

## When something goes wrong

- An error in a block, event or regular work is noted under Admin, System. The rest of the page still appears.
- An extension that fails while starting is shown with its error and leaves nothing behind.
- If one takes the server down while starting, it stays off at the next start.
- With `SAFE_MODE=1`, the forum starts without extensions, themes and own CSS. Switch the guilty one off, then restart without it.

## What stays the same

Everything on this page keeps working as long as `denofy` stays at 1. A test compares it with [the list of promises](../tests/contract.json) at every change. New functions can be added at any time. If something has to be removed or work differently, the number goes up, and older extensions are refused with a clear message instead of failing somewhere.

Other files in `src/`, the names of CSS classes and the tables of the forum are not part of this promise.
