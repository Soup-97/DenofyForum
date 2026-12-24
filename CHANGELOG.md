# Changes

What administrators should know before updating. How to update is in [docs/BACKUPS.md](docs/BACKUPS.md#updating). A forum of any version since 0.3 can be updated directly to the newest one.

The first two numbers name the version. The last one is for repairs. Until 1.0 is out, [the roadmap](ROADMAP.md) shows what is missing for it.

## 1.1, in the works

**New**

- **Articles:** areas for texts of the editors, with summary, picture, reading time and comments
- **Blogs:** members write under their own name, decide about comments below their entries, and have a page with everything they wrote
- **Databases:** entries with fields of your own, as a table or cards, to sort, search and narrow down
- **Own pages** put together from blocks: text, banner, latest topics or articles, links, forums, numbers. One of them can be the first page of the site
- All of it uses the groups, permissions, reactions, search, moderation, feeds, API and data export of the forum. Nothing appears until you create it

**Please check**

- Extensions that show something on the first page (`home.top` and so on) appear at `/forums` as soon as an own page is the first page
- Extensions with their own CSS for topics: articles have the class `article`, not `post`

## 0.9.0

**New**

- A new look with one set of symbols, cards for forums, a real footer, a picture and news on the first page. Five themes: Modern, Arcade, Classic, Night and Paper
- Themes as single files, a style editor, extensions through a stable interface, English and German
- Statistics for administrators, without tracking people
- Search filters: author, time, label, solved, order
- Much faster with large forums, see [docs/PERFORMANCE.md](docs/PERFORMANCE.md)
- Runs on Deno, too
- A [manual](docs/MANUAL.md)
- **Admin → System** shows the version

**Promises**

- The REST API, webhooks, extensions and themes are fixed from now on: a test stops every change that would remove something. See [docs/CONNECTING.md](docs/CONNECTING.md) and [docs/EXTENSIONS.md](docs/EXTENSIONS.md#what-stays-the-same)
- Another test updates a forum of each version since 0.3 with every change

**Please check**

- New team groups start with the rights of moderators. Team groups you created earlier can read and moderate forums on whose page nothing was saved since, even if they are closed to moderators. Open the forums that should be closed and look at the table of permissions
- Extensions from before 0.8 have to be adapted, see [docs/EXTENSIONS.md](docs/EXTENSIONS.md)
- Node.js 22.20 or newer is required

## Earlier

Versions 0.1 to 0.8 were built before this list began. The [roadmap](ROADMAP.md) shows what each of them brought.
