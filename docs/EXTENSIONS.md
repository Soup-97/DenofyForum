# Writing extensions

An extension is a folder `extensions/<id>/` with an `index.ts`. Enable it under Admin > Extensions; it becomes active after the next restart.

> Extensions run with all privileges of the server. Only enable code you trust.

```ts
import { html, type Extension } from "../../src/extension.ts";

export default {
  name: "Rules",
  description: "Shows a page with the forum rules.",
  setup(api) {
    api.nav("/rules", "Rules");
    api.get("/rules", (c) => api.page(c, "Rules", html`<h1>Rules</h1><p>Be kind to each other.</p>`));
    api.on("post.created", ({ postId, pending }) => console.log("New post", postId, pending));
  },
} satisfies Extension;
```

| Function | Purpose |
| --- | --- |
| `api.on(event, fn)` | React to an event, see below |
| `api.filterText(fn)` | Change the text of titles, posts, polls and messages before saving |
| `api.get`, `api.post` | Your own addresses. Check permissions yourself with `c.need()`, `c.needAdmin()` or `c.access.can(...)` |
| `api.page(c, title, body)` | Render content inside the forum layout |
| `api.nav(href, label)` | Add an entry to the main menu |
| `api.load`, `api.save` | Store your own settings |
| `api.db` | Direct access to the database |

| Event | When |
| --- | --- |
| `topic.created`, `post.created` | Somebody wrote a topic or a reply, perhaps still waiting for approval |
| `topic.published`, `post.published` | Others can see it now |
| `post.edited`, `topic.solved` | A post was changed, a solution was chosen |
| `report.created` | A post was reported |
| `user.registered` | There is a new member |

For a complete example with a settings page, see [the word filter](../extensions/word-filter/index.ts).
