# Denofy

Free forum software, written from scratch in TypeScript. One process, one SQLite file, no dependencies, no build step.

**Status:** version 0.9, and 1.1 is in the works. It has what a public forum needs, but no real community has used it yet, and neither the installer nor the Docker image has been tried on a public server. See [What's missing](#whats-missing).

## Getting started

**On a server** with Linux and a domain:

```bash
git clone https://github.com/Soup-97/DenofyForum
```

```bash
sudo sh DenofyForum/install.sh
```

It asks a few questions and shows what it will do before it does it. With Docker: `sh DenofyForum/install.sh --docker`. More in [docs/INSTALL.md](docs/INSTALL.md).

**On your own computer**, to try it: you need [Node.js](https://nodejs.org) 22.20 or later. In the folder with the source code:

```bash
npm start
```

Open the address that appears in the terminal and create the first account. It administers the forum. The code in the address keeps others from being faster than you.

Want sample content first? Run `npm run seed` before the first start. The demo accounts are listed in [src/seed.ts](src/seed.ts). Their password is public, so never use them on a real server.

| Command | Purpose |
| --- | --- |
| `npm start` | Start the forum |
| `npm run dev` | Start and reload on changes |
| `npm run seed` | Fill an empty database with samples |
| `npm run backup` | Make a backup now, also while the forum is running |
| `npm run restore -- <file>` | Restore a backup, see [docs/BACKUPS.md](docs/BACKUPS.md) |
| `npm run reset-2fa -- <name>` | Turn off two-factor login for a locked-out account |
| `npm run denofy` | Members, settings, import and more, see [docs/COMMAND-LINE.md](docs/COMMAND-LINE.md) |
| `npm test` | Run the tests |

Denofy also runs on [Deno](https://deno.com) 2.9 or later: `deno task start`, and more in [deno.json](deno.json). All tests run on both. Node.js is what the forum is developed and measured with.

**[Manual](docs/MANUAL.md)** for members, moderators and administrators · [Changes](CHANGELOG.md) · [Roadmap](ROADMAP.md)

## Features

- **Forums:** categories, forums and subforums, permissions per group and forum
- **Topics:** Markdown with preview, quotes, mentions, several labels, polls, solutions, tables, spoilers, coloured code, emoji, drafts on all devices, scheduled topics, edit history
- **Articles, blogs, databases:** areas for texts of the editors, for members under their own name, and for entries with fields of your own, with the same permissions and moderation as forums
- **Gallery and downloads:** albums with captions, files with versions, ratings and a topic for questions
- **Own pages:** put together from blocks, also as the first page of your site
- **Files:** drag, paste or choose; limits per group; place, time and camera are removed from photos; only people who can read a post can open its files
- **Links and videos:** previews are fetched by the server, videos load after a click
- **Better questions:** hints and questions per forum, similar topics while typing a title
- **Members:** profiles with your own fields and a cover, avatars, badges and ranks, reactions, private messages, notifications, unread tracking
- **You decide what reaches you:** follow or mute forums, labels and members, bookmarks with reminders, an optional weekly letter
- **Live:** new replies and notifications appear without reloading; messages from the browser even when the forum is closed, sent without any content
- **Groups:** members can be in several, join openly or on request, or get in automatically by rules everyone can read
- **Newcomers:** first steps, a marker beside their posts, a hint to the team when a first topic stays unanswered, invitations and invite-only sign-up
- **Good reading:** continue where you stopped on another device, only the author's posts, print view, text size
- **Lists:** unanswered topics, highlights by how many different people took part, voting for ideas
- **Email:** confirmed addresses, self-service password reset, bundled notifications with one-click unsubscribe
- **Search:** full text across every forum a person is allowed to see
- **Moderation:** pin, lock, move, split and merge topics, many at once, slow mode, reports, approval for new members, warnings with points, private topics, bans, log
- **Teamwork:** take on cases, discuss them where only the team can read, notes about members, how the work is shared
- **Trust levels:** members who take part can improve wiki posts, and their reports hide a post until a moderator decides
- **Announcements:** short messages on every page until someone closes them
- **Fairness:** members see why something was removed and can object, even while banned
- **Security:** two-factor login with recovery codes, mandatory for the team if you want, list of devices, email on new logins
- **Against spam:** question at sign-up, links from new members are reviewed, remove a spammer in one step, rules for words, links, email domains, names and address ranges, optional check with stopforumspam.com (off by default)
- **Privacy:** data export, account deletion, cookies only for login and notices, no fonts or scripts from other servers
- **Statistics:** how fast questions get replies, whether new members stay, activity over time. Page views only as totals per day, nobody is tracked
- **Legal pages:** rules with consent, privacy policy and imprint with starting texts, contact form, reports of illegal content without an account
- **Findable:** descriptions, sitemap, structured data and link previews for public topics, Atom feeds for the forum, every forum and every topic
- **Operation:** installer, updates from the administration, daily backups that are checked, maintenance mode, error log, health check, limits for crawlers
- **Accessible:** checked against WCAG 2.2 AA, see [docs/ACCESSIBILITY.md](docs/ACCESSIBILITY.md)
- **Open to other software:** documented REST API with personal keys, signed webhooks for programs, Discord and Slack, see [docs/CONNECTING.md](docs/CONNECTING.md)
- **Logging in:** passkeys, accounts from other services (OpenID Connect), and this forum as the login for your other sites
- **Moving here:** import from phpBB, MyBB, Flarum, Discourse and XenForo with passwords and old links, see [docs/IMPORT.md](docs/IMPORT.md)
- **Themes:** five included, your own as a single file, plus a style editor for colours, fonts, logo and CSS, see [docs/THEMES.md](docs/THEMES.md)
- **Extensions:** settings, blocks, pages, filters and events through a stable interface, switched on without a restart, see [docs/EXTENSIONS.md](docs/EXTENSIONS.md)
- **Your language:** English and German, more can be added, see [docs/TRANSLATING.md](docs/TRANSLATING.md)

## Server settings

| Variable | Meaning | Default |
| --- | --- | --- |
| `PORT`, `HOST` | Address Denofy listens on | `8000`, `127.0.0.1` |
| `BASE_URL` | Public address. With `https://`, cookies are only sent encrypted | empty |
| `SMTP_URL` | Mail server, see [Email](#email) | empty |
| `MAIL_FROM` | Sender address, e.g. `forum@example.org` | empty |
| `MAIL_DIR` | For development: write emails to this folder instead of sending them | empty |
| `TRUST_PROXY` | `1` if your own proxy sets `X-Forwarded-For` | off |
| `FORUM_DB` | Path of the database | `data/forum.db` |
| `FILES_DIR` | Folder for uploaded files | `files/` next to the database |
| `FORUM_OWN` | Folder for your own `extensions/`, `themes/` and `languages/`. Updates leave it alone | `own/` |
| `FORUM_EXTENSIONS` | Folder with extensions | `extensions/` |
| `FORUM_THEMES` | Folder with themes | `themes/` |
| `SAFE_MODE` | `1` starts without extensions, themes and own CSS, to repair something | off |
| `BACKUP_DIR` | Folder for the daily backups, `off` for none | `backups/` next to the database |
| `PRIVATE_NETWORK` | `1` lets webhooks, login services and feeds reach addresses on your internal network | off |
| `GUEST_LIMIT` | Pages per minute for a visitor without an account, `0` for no limit | `120` |
| `RELEASES_URL`, `RELEASE_KEY` | For your own releases, see [docs/RELEASING.md](docs/RELEASING.md) | those of Denofy |
| `NODE_ENV` | `production` disables sample data and enables caching | empty |

For a real server, follow [docs/INSTALL.md](docs/INSTALL.md): with the installer, with Docker, or by hand. Backups and updates are described in [docs/BACKUPS.md](docs/BACKUPS.md).

### Email

Email is optional. Without it, the forum works, but administrators have to hand out password reset links themselves.

```bash
SMTP_URL="smtp://user:password@mail.example.org:587" MAIL_FROM="forum@example.org" BASE_URL="https://forum.example.org" npm start
```

- `smtp://` uses STARTTLS (port 587), `smtps://` is encrypted from the start (port 465). Denofy refuses to send unencrypted, except to a mail server on the same machine.
- Special characters in the user name or password must be URL-encoded, for example `%40` for `@`.
- Check the setup with the test email in the admin area. Emails that can't be delivered are retried for about 15 hours.
- Members have to confirm their address before they can post. This also applies to existing accounts once you turn email on. Administrators are exempt, and you can switch it off in the admin area.
- To try it without a mail server: `MAIL_DIR=data/mails npm start`

## What's missing

An independent security review and a trial run with a real community, among others. [ROADMAP.md](ROADMAP.md) lists everything with its order and the reasons behind it. [docs/COMPARISON.md](docs/COMPARISON.md) compares Denofy with other forums.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Please report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
