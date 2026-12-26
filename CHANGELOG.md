# Changes

What administrators should know before updating. How to update is in [docs/BACKUPS.md](docs/BACKUPS.md#updating). A forum of any version since 0.3 can be updated directly to the newest one.

The first two numbers name the version. The last one is for repairs. Until 1.0 is out, [the roadmap](ROADMAP.md) shows what is missing for it.

## 1.1, in the works

**New**

- **A new look**, as classic forums have it, but up to date: a header in colour with the menu below, forums and topics as tables with replies, views and last post, and members with picture, rank and numbers in a column beside their posts. Long topics link to their last pages right in the list, and a green dot shows who is online. It fits phones, tablets and wide screens
- **One theme, in blue and green**, each light and dark. **Admin → Themes** changes the colour with one click. Themes can bring colours of their own with `variants`
- **Who wrote a post** stands in a column beside the text, or above it: **Admin → Style**. Themes can say so with `posts`
- **A new icon** for forums that haven't uploaded their own
- **Administration:** it opens with an overview of members, posts, what waits for you and all its parts. The settings moved to their own page, with the name of each at the left
- **Managing members:** the list filters by group and status and sorts; every member has a page with group, name, login, two-factor login and ban in one place; administrators can add a member
- **Managing forums:** move forums up and down, add a subforum and open or edit a forum right in its row, or drag it to its place
- **More for administrators:** act on several members at once, change a member's email address, delete an account, groups in a tidy list with a page for colour and uploads, and logs of what the team did, which emails wait and what went wrong
- **Articles:** areas for texts of the editors, with summary, picture, reading time and comments
- **Blogs:** members write under their own name, decide about comments below their entries, and have a page with everything they wrote
- **Databases:** entries with fields of your own, as a table or cards, to sort, search and narrow down
- **Gallery:** albums with captions in the order you like, and a page for every picture
- **Downloads:** files or links with versions, notes about what is new, ratings, and on request a topic for questions in a forum. You decide whether guests may download
- **Own pages** put together from blocks: text, banner, latest topics or articles, links, forums, numbers. One of them can be the first page of the site
- All of these use the groups, permissions, reactions, search, moderation, feeds, API and data export of the forum. Nothing appears until you create it

- **The editor shows the finished text.** Typing `**bold**` or `- list` formats at once. Posts are still stored as Markdown, and the plain field is one click away
- **Suggestions while typing** `@name` and `:emoji:`
- **Members:** a card with the most important facts when pointing at a name, choices for every kind of notification (here, by email, on the device), and privacy settings for the profile, being online and private messages. Everybody's choices about emails stay as they were
- **Names** can be changed by administrators, and by members if you allow it under **Admin → General**. Old names stay reserved
- **Filters** for the topics of a forum: last post, author, unanswered or solved, order
- **Menu at the top or at the left**, whatever the theme has: **Admin → Style**. What doesn't fit at the top is under “More”
- **Administration:** a menu sorted by topic, a search across all settings, and first steps after setting up
- **Limited administrators** who only look after some areas, for example the design but not the members
- **Finer permissions** for own posts, files, polls, votes, reactions and private messages, per group and per forum. Copy the permissions of a forum to others, and see why somebody may do something or not
- **Private topics:** a forum where members see only their own topics, for support and applications
- **Votes for answers**, with the best on top, and more kinds of questions when starting a topic: numbers, choices, boxes to tick
- **Moderation:** prepared texts for warnings, and stopping one member from replying in one topic
- **Messages to members** by private message or email. News by email only go to members who agreed, and end with one click
- **Topics from RSS and Atom feeds**
- **Pictures from other sites** can come through your server, so those sites don't learn who reads here. Off at first
- **Installer** for Linux servers and Docker: one command, a few questions. It also takes over a forum installed by hand. See [docs/INSTALL.md](docs/INSTALL.md)
- **Updates in the administration:** what is new, one click, and the old version comes back if the new one doesn't start. Works as soon as releases are signed
- A folder `own/` for your extensions, themes and languages, which updates leave alone

**Please check**

- The administration asks for your password again, and after an hour without activity
- Extensions that show something on the first page (`home.top` and so on) appear at `/forums` as soon as an own page is the first page
- Extensions that change the text field of the editor by script: send the event `filled` to it afterwards, so that the finished text follows
- Extensions that use `alert()` can give the kind of news as the fourth parameter, for example `"badge"`. Without it, the news counts as “everything else”
- Extensions with their own CSS for topics: articles have the class `article`, not `post`
- Your own CSS and themes: look at your forum after the update. Many class names of the page changed with the new look, the colours and variables in [docs/THEMES.md](docs/THEMES.md) didn't
- If you turn on pictures through your server: extensions that load pictures from other sites in their own scripts can use `/picture?url=…`
- With an https address, browsers now use only HTTPS for your domain. See [docs/INSTALL.md](docs/INSTALL.md) if something else runs there without it

**Security**

We went through all code and found no way to read or change what somebody has no right to. These weak spots are fixed:

- A new forum could be taken over by whoever opened it first. Setting it up now needs a code that only the server shows
- With IPv6, limits for logins, sign-ups and messages could be avoided by changing the address
- Guessing the password of one member from many addresses had no limit. Browsers a member already used still get in, so nobody can lock others out
- A new password left passkeys and connected accounts in place. Now you can remove them in the same step, and resetting it suggests that
- Checking passwords imported from other software could stop the whole server for a moment, up to 2.7 seconds in the worst case we measured
- Profile pictures and covers uploaded without our script kept the place where a photo was taken. Pictures uploaded before are not changed
- Previews of texts now have a limit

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
