<div align="center">

<img src="public/icon.svg" width="76" height="76" alt="">

# Denofy

**The forum software for communities that want to keep what they know.**

Fast, calm and complete. One process, one SQLite file, no dependencies, no build step.

[![Tests](https://github.com/Soup-97/DenofyForum/actions/workflows/test.yml/badge.svg)](https://github.com/Soup-97/DenofyForum/actions/workflows/test.yml)

[Try it](#try-it-in-a-minute) · [Install](docs/INSTALL.md) · [Manual](docs/MANUAL.md) · [Themes](docs/THEMES.md) · [Extensions](docs/EXTENSIONS.md) · [API](docs/CONNECTING.md) · [Roadmap](ROADMAP.md) · [Changes](CHANGELOG.md)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/forum-dark.webp">
  <img src="docs/images/forum.webp" alt="First page of the forum: menu at the top, forums as tables with their latest posts, the community at the right">
</picture>

## Why Denofy

- **It is all there.** Forums, articles, blogs, a gallery, downloads, small databases and your own pages use the same members, permissions, search and moderation. What you don't need never appears.
- **It is easy to run.** Your whole forum is one file and a folder with uploads. No database server, no cache, no packages from strangers. Backups are made and checked every day.
- **It respects people.** No trackers, no cookies except for the login and notices, nothing loaded from other servers by the forum itself. Members can take their data with them, or have it deleted.
- **It is fair.** Whoever is moderated sees why, and can object. Even while banned.
- **It works for everyone.** On a phone, with a keyboard, with a screen reader, and without JavaScript.

> **Where it stands:** version 0.9, for trying out. Everything described here is built and covered by automated tests, but no real community has used it yet, nobody independent has reviewed its security, and neither the installer nor the Docker image has been tried on a public server. [What's missing](#whats-missing)

## A look around

| | |
| --- | --- |
| ![A solved question with its answers](docs/images/topic.webp) **Topics** with solutions, reactions and quotes. Members stand beside their posts, with picture, rank and numbers | ![Albums with large pictures](docs/images/gallery.webp) **Gallery** with albums. Place, time and camera are removed from photos |
| ![Overview of the administration](docs/images/admin.webp) **Administration** that tells you what waits for you, with a search across all settings | ![A download with version and rating](docs/images/download.webp) **Downloads** with versions, notes about what is new, and ratings |
| ![A start page with articles](docs/images/home.webp) **Your own start page,** put together from blocks | ![Three pages on a phone](docs/images/phone.webp) **On the phone** it feels like an app, and can be installed like one |

## Try it in a minute

You need [Node.js](https://nodejs.org) 22.20 or later.

```bash
git clone https://github.com/Soup-97/DenofyForum
cd DenofyForum
npm run seed     # optional: sample content
npm start
```

Open the address in the terminal. Without sample content, you create the first account there, and it administers the forum. The demo accounts are listed in [src/seed.ts](src/seed.ts). Their password is public, so never use them on a real server.

[Deno](https://deno.com) 2.9 or later works, too: `deno task start`. All tests run on both.

## Put it online

On a Linux server with a domain:

```bash
git clone https://github.com/Soup-97/DenofyForum
sudo sh DenofyForum/install.sh
```

The installer asks a few questions and shows what it will do before it does it. For Docker, add `--docker`. [docs/INSTALL.md](docs/INSTALL.md) explains both, and how to do it by hand. Everything you can set is in [docs/SETTINGS.md](docs/SETTINGS.md), including [email](docs/SETTINGS.md#email).

**Moving from another forum?** Denofy imports phpBB, MyBB, Flarum, Discourse and XenForo, with passwords and old links. See [docs/IMPORT.md](docs/IMPORT.md).

## What it can do

<details open>
<summary><b>Writing and reading</b></summary>

- An editor that shows the finished text, stored as Markdown. Mentions, quotes, tables, spoilers, coloured code, emoji
- Polls, solutions, votes for answers, several labels, scheduled topics, drafts on all devices, edit history
- Similar topics while typing a title, hints and questions per forum
- Files by dragging, pasting or choosing. Only people who can read a post can open its files
- New replies appear without reloading. Continue where you stopped on another device
- Search across every forum a person may see, unanswered topics, highlights, filters
</details>

<details>
<summary><b>More than a forum</b></summary>

- **Articles** by the editors and **blogs** by members, with comments
- **Gallery** with albums and captions, **downloads** with versions, ratings and a topic for questions
- **Databases** with your own fields, as a table or cards
- **Own pages** from blocks, one of them as the first page of your site
</details>

<details>
<summary><b>Members</b></summary>

- Profiles with your own fields and a cover, badges and ranks, reactions, private messages
- Follow or mute forums, labels and members. Bookmarks with reminders, an optional weekly letter
- For every kind of notification: here, by email, on the device, or not at all
- Groups that people join openly, on request, or automatically by rules everyone can read
- First steps for newcomers, invitations, and a hint to the team when a first topic stays unanswered
</details>

<details>
<summary><b>Moderation</b></summary>

- Pin, lock, move, split and merge, many at once. Slow mode, reports, approval, warnings with points, bans, log
- Cases the team shares and discusses where only it can read
- Trusted members can improve wiki posts, and their reports hide a post until a moderator decides
- Against spam: questions at sign-up, rules for words, links, names and address ranges, a spammer removed in one step
</details>

<details>
<summary><b>Administration</b></summary>

- Permissions per group and forum, with an explanation of why somebody may do something
- Limited administrators, who look after the design but don't see the members, for example
- Five themes, a style editor for colours, fonts, logo and CSS, and [your own themes](docs/THEMES.md) as a single file
- Statistics without tracking: how fast questions get replies, whether new members stay
- Rules with consent, privacy policy, imprint, reports of illegal content without an account
- Updates with one click that go back by themselves if the new version doesn't start. Works as soon as releases are signed
</details>

<details>
<summary><b>Security and other software</b></summary>

- Two-factor login, passkeys, list of devices, email on new logins, accounts from other services (OpenID Connect)
- REST API with personal keys, signed webhooks, Discord and Slack, Atom feeds. See [docs/CONNECTING.md](docs/CONNECTING.md)
- [Extensions](docs/EXTENSIONS.md) through a stable interface, switched on without a restart
- English and German, [more can be added](docs/TRANSLATING.md)
- Checked against WCAG 2.2 AA by ourselves, see [docs/ACCESSIBILITY.md](docs/ACCESSIBILITY.md)
</details>

How it compares with Flarum, WoltLab, XenForo and Invision Community is in [docs/COMPARISON.md](docs/COMPARISON.md), how fast it is in [docs/PERFORMANCE.md](docs/PERFORMANCE.md).

## Commands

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

## What's missing

An independent security review and a trial run with a real community, among others. [ROADMAP.md](ROADMAP.md) lists everything with its order and the reasons behind it.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Please report vulnerabilities as described in [SECURITY.md](SECURITY.md).

[MIT license](LICENSE)
