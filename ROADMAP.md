# Roadmap

Where Denofy is going, and in which order. Each release is finished before the next one starts.

**What "finished" means:** every box is ticked, automated tests cover the feature including who is *not* allowed to use it, it works on a phone and with a keyboard, member data is part of export and deletion, and the documentation is up to date.

**How the order came about:** first what protects people and the operator, then what a public forum can't do without, then comfort, then growth. The research behind it is at the [end of this page](#research).

## What members can rely on

These promises apply to every release and settle arguments about new features.

- **Real pages, no endless scrolling.** You always know where you are, the browser's search works, and every post has an address that stays.
- **Knowledge stays findable.** Public topics can be read and found by search engines without an account.
- **You decide what reaches you.** Every kind of message can be turned off, and nothing is sorted by a hidden algorithm.
- **Your posts are yours.** Export and deletion without asking anyone. No tracking, no data to third parties.
- **Fair treatment.** Whoever is restricted learns why and can object.
- **Fast on an old phone.** Pages work without JavaScript, and scripts only add comfort.

## 0.1 Foundation (done)

- [x] Forums, topics, replies, permissions per group and forum
- [x] Markdown editor with preview, mentions, quotes, polls, labels, solutions, reactions
- [x] Private messages, notifications, unread tracking, search
- [x] Reports, bans, approval of new members' posts, moderation log
- [x] Data export and account deletion
- [x] Extensions
- [x] Email: confirmed addresses, password reset, bundled notifications

## 0.2 Safe accounts, fair moderation (done)

- [x] Two-factor login with authenticator apps and recovery codes
- [x] Two-factor login can be made mandatory for the team
- [x] List of logged-in devices, log out remotely, email on login from a new device
- [x] Password (and code) needed again before sensitive changes
- [x] Warnings with points that expire, automatic bans from a set number of points
- [x] Members are told what was decided and why, and can object
- [x] Block members
- [x] Spam defence: question at sign-up, links from new members are reviewed, remove a spammer in one step
- [x] Moderators see at a glance how much is waiting for them

## 0.3 Ready for the public

- [x] Pages for rules, privacy, imprint and contact, linked in the footer; consent to the rules at sign-up
- [x] Report illegal content without an account, with confirmation of receipt and an answer
- [x] People who report something learn the outcome
- [x] Found by search engines: descriptions, canonical addresses, sitemap, `robots.txt`, structured data for discussions, link previews
- [x] RSS feeds for forums and topics
- [x] Automatic backups with a tested way to restore them
- [x] Maintenance mode, health check, error log in the admin area
- [x] Limits for crawlers that ignore the rules
- [x] Guides for Docker, systemd, Caddy and nginx; guide for backups and updates
- [ ] Build the Docker image and follow the guides once on a fresh server (written, but not tried there yet)
- [ ] Automated tests on every change (GitHub Actions; the workflow is written and starts with the first push)
- [x] Accessibility check against WCAG 2.2 AA, see [docs/ACCESSIBILITY.md](docs/ACCESSIBILITY.md)
- [ ] Accessibility check with a screen reader

## 0.4 Writing and files

- [x] Images and files: drag, paste or choose; limits per group; previews
- [x] Remove location data from uploaded photos
- [x] Quote selected text, quote several posts
- [x] Emoji picker, spoilers, tables, code highlighting
- [x] Previews for pasted links; videos load only after a click
- [x] Drafts stored on the server, available on every device
- [x] Time limit for editing, scheduled topics
- [x] Similar topics are suggested while writing a title
- [x] Hints and question forms per forum, for example "Which device? What have you tried?"

## 0.5 Moderation for larger forums (done)

- [x] Split and merge topics, move single posts, act on many topics at once
- [x] Trust levels: members gain abilities through taking part
- [x] Posts are hidden automatically after several trusted reports
- [x] Notes about members, shared cases with discussion in the team
- [x] Team members take on cases, so nobody works on the same one and nobody carries everything alone
- [x] Rules for words, links, email domains, reserved names and address ranges
- [x] Optional connection to spam databases, off by default because data leaves the server
- [x] Wiki posts, announcements across the forum, slow mode

## 0.6 Community (done)

- [x] A good start for newcomers: a short introduction, a marker so others are kind, a hint to the team when a first post stays unanswered
- [x] List of unanswered topics, highlights of the week
- [x] Reading comfort: keep the position on every device, only show the author's posts, print view, font size
- [x] Several groups per member, joining groups on request, automatic promotion by clear rules
- [x] Follow or mute forums, labels and members
- [x] Bookmarks with reminders
- [x] Badges and ranks
- [x] Own profile fields, profile cover
- [x] Invitations, invite-only forums
- [x] Live updates without reloading, browser push notifications, weekly digest
- [x] More than one label per topic, voting for ideas

## 0.7 Open to other software (done)

- [x] Documented REST API with personal keys and fine-grained rights
- [x] Webhooks
- [x] Passkeys
- [x] Log in with other accounts (OpenID Connect), Denofy as a login for other sites
- [x] Import from phpBB, MyBB, Flarum, Discourse and XenForo, with working old links and passwords where possible
- [x] Command line for administration

## 0.8 Looks and languages

- [x] Translations, starting with German; language per member
- [x] Style editor: colours, fonts, logo, own CSS
- [x] A modern look with all forums at the side, and a quick menu on phones
- [x] Themes: gallery, trying out, sharing as a file, choice for members
- [x] Extensions can add settings, blocks and themes, with a stable, versioned interface. Switched on and off without a restart; safe mode for emergencies
- [x] Install as an app on the phone
- [x] A new base design with one set of symbols and its own font, delivered by the forum itself
- [x] First page with a picture and news, own menu entries, a real footer with links and profiles elsewhere, colours for group names

## 0.9 Hardening

- [x] Measured with one million posts, with [published results](docs/PERFORMANCE.md)
- [x] Search filters: author, date, label, solved, sort order
- [x] Statistics for administrators, without tracking people
- [x] Our own security review of all code, with fixes and tests. See [SECURITY.md](SECURITY.md)
- [ ] Independent security review
- [x] Tested on Deno, with every change
- [ ] Trial run with a real community

## 1.0

- [x] Stable interfaces for extensions, themes, webhooks and the API. A test stops every change that would break them
- [x] Updates from every version since 0.3, tested with every change
- [x] Complete [manual](docs/MANUAL.md)
- [ ] What is open under 0.9: the independent security review and the trial run

## After 1.0: more than a forum

Built-in areas, as people know them from Invision Community. Each can be switched off, uses the same groups, rights, reactions, search, moderation and data export as the forum, and appears only where it is wanted. In this order:

- **1.1 Articles and pages** (built, waiting for 1.0): editorial articles, blogs of members, own pages put together from blocks, simple databases with own fields
- **1.2 Comfort and control** (proposed, see below): what people miss when they come from XenForo or WoltLab
- **1.3 Gallery and downloads** (built, waiting for 1.0): albums; files with versions, change notes, ratings and support topic
- **1.4 Paid memberships:** groups for money through a payment provider, with invoices and cancelling. Needs legal advice first

### 1.2 in detail

We worked through a demo of XenForo 2.3 and of WoltLab Suite 6.2 as administrator, XenForo also as an ordinary member. This is what they have and we don't, the most useful first.

**Writing**
- [x] An editor that shows the finished text. Typing `**bold**` or `- list` formats at once, as in WoltLab. Posts stay Markdown, the plain field stays for everyone who prefers it or has no JavaScript
- [x] Suggestions while typing `@name` and `:emoji:`

**Administration**
- [x] Grouped side menu and a search across all settings, instead of 19 tabs in a row
- [x] Ask for the password again before entering the administration
- [x] First steps after setting up: name, email, first forums
- [x] Administrators who may only do some things, such as looks but not members
- [x] Finer rights: own posts (edit, delete, for how long), files, polls, reactions, private messages
- [x] Explain a right: why may this member do that here, and which group decides
- [x] Copy the rights of one forum to others

**Members**
- [x] Card with the most important facts when pointing at a name
- [x] Change your own name, with a waiting time and a visible old name
- [x] Choose for every kind of notification: here, by email, on the device
- [x] Privacy: who may see your profile details, write to you and see that you are online
- [x] Filters for topic lists: time, author, unanswered, order

**Forums and moderation**
- [x] Private topics: only the author and the team see them, for support and applications
- [x] Votes for answers to questions, the best on top
- [x] More kinds of questions when starting a topic: choices, numbers, checkboxes
- [x] Prepared texts for warnings
- [x] Stop one member from replying in one topic
- [x] Message or email to chosen members, only with their consent for news
- [x] Topics from RSS feeds
- [x] Pictures from other sites through our server, so those sites don't see who reads

**Running it**
- [x] An installer that asks a few questions, for Linux with systemd and for Docker
- [x] Updates from the administration, signed, with a backup and a way back
- [ ] The first signed release. The owner of the project has to make the key, see [docs/RELEASING.md](docs/RELEASING.md)

**Not planned:** making disliked members' pages slow or broken on purpose (XenForo's "discouragement"). It contradicts what we promise: whoever is restricted learns why.

## Later, or as an extension

Chat, shop for goods, advertising, federation (ActivityPub), reply by email, automatic translation and summaries. All useful for some forums, none needed by every forum.

## Research

As of December 2026. "Documented" means we read it on a public page of the product. Not every page was read, so a feature missing here may still exist.

| What we learned | Source | Leads to |
| --- | --- | --- |
| Rules for two-factor login: require it for the team, single-use recovery codes, ask again before sensitive changes, tell people about changes | [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html) | 0.2 |
| Warnings with points and expiry, bans at set thresholds | [WoltLab manual](https://manual.woltlab.com/en/warnings/) | 0.2 |
| Hosting services in the EU need contact points, a way to report illegal content, and must give reasons for removals. The exemption for small companies does not cover these articles. We read an unofficial copy of the text, and this is not legal advice | [DSA Art. 16](https://www.eu-digital-services-act.com/Digital_Services_Act_Article_16.html), [Art. 17](https://www.eu-digital-services-act.com/Digital_Services_Act_Article_17.html), [Art. 19](https://www.eu-digital-services-act.com/Digital_Services_Act_Article_19.html) | 0.2, 0.3 |
| Automated accounts get past captchas and email confirmation, then add links later | [Discourse Meta](https://meta.discourse.org/t/strategies-for-filtering-spam-ai-user-accounts/356631) | 0.2, 0.5 |
| AI crawlers can overload a forum | [XenForo community](https://xenforo.com/community/threads/ai-crawlers-causing-xf_session_activity-table-to-reach-limit.232895/latest) | 0.3 |
| Structured data for discussions: author, date and text are required | [Google](https://developers.google.com/search/docs/appearance/structured-data/discussion-forum) | 0.3 |
| Minimum size for buttons, visible focus, login without memory tests | [W3C](https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/) | 0.3 |
| Maintenance and safe modes, installing as an app, colours and own CSS | [Flarum](https://docs.flarum.org/admin/) | 0.3, 0.8 |
| Drafts, link previews, spoilers, wiki posts, split and merge, notification levels, badges | [Discourse features](https://www.discourse.org/features), [user guide](https://meta.discourse.org/t/discourse-new-user-guide/96331) | 0.4 to 0.6 |
| Trust levels and what they unlock | [Discourse blog](https://blog.discourse.org/2018/06/understanding-discourse-trust-levels/) | 0.5 |
| Trophies, ranks, profile fields, feeds, privacy-friendly embeds | [WoltLab features](https://www.woltlab.com/en/features/) | 0.3 to 0.6 |
| Members miss page numbers, orientation and the browser's search where topics scroll endlessly. Others like it, so this is a decision, not a proof | [Discourse Meta](https://meta.discourse.org/t/infinite-scrolling-is-a-total-pain/225532), [Hacker News](https://news.ycombinator.com/item?id=14248405) | promises |
| People stay with forums because answers can be found from outside and stay available | [Hacker News](https://news.ycombinator.com/item?id=28549739&p=2) | promises, 0.3 |
| Many read without writing: they have what they need, first want to learn the customs, or fear being wrong | [Study by Preece and others, 2004](https://www.dhi.ac.uk/san/waysofbeing/data/communities-murphy-preece-2004b.pdf) | 0.6 |
| Volunteer moderators give up because of conflicts in the team and lack of time | [University of Michigan](https://news.umich.edu/online-content-moderators-likely-to-experience-burnout-u-m-study-suggests/) | 0.5 |
| Assigning topics to people in the team, points and quests, sub-communities | [Invision Community](https://invisioncommunity.com/news/) (through search results only) | 0.5, 0.6 |
| Sign-up questions, removing spammers in one step, reserved names, blocked address ranges and email domains | [MyBB manual](https://docs.mybb.com/1.8/administration/spam/) | 0.2, 0.5 |
| Forms and hints when starting a topic | [WoltLab](https://manual.woltlab.com/en/thread-forms/), [XenForo](https://docs.xenforo.com/manual/forums/threads) | 0.4 |
| Automatic promotion into groups; API keys with rights per area | [XenForo groups](https://docs.xenforo.com/manual/access-privileges/groups-permissions), [XenForo API](https://docs.xenforo.com/api) | 0.6, 0.7 |
| REST API, live updates, federation | [NodeBB](https://docs.nodebb.org/) | 0.6, 0.7, later |
| Moving a forum is hard: images, groups and old links get lost | [Discourse Meta](https://meta.discourse.org/t/migrate-from-another-forum-to-discourse/16616) | 0.7 |

phpbb.com, xenforo.com and invisioncommunity.com reject automated requests, so their product pages are not covered. For XenForo we used the public manual. Most statements about what members want come from discussions, not representative surveys. The older table is in [docs/COMPARISON.md](docs/COMPARISON.md).
