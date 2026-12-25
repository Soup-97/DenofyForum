# Manual

For everyone who uses, looks after or runs a forum with Denofy. The names in **bold** are those you see on the pages.

- [Members](#members)
- [Moderators](#moderators)
- [Administrators](#administrators)
- [All other documents](#all-other-documents)

## Members

### Reading

- **New** lists what you haven't read, **Unanswered** the topics without a reply, **Highlights** those in which many different people took part.
- The forum remembers how far you have read in a topic, on every device you are logged in with.
- Above a topic, **View** shows only the posts of its author, or a version for printing.
- **Follow** a topic, forum, label or member to hear about new things. Forums, labels and members can also be left out: their topics then disappear from your lists.
- **Bookmark** below a post keeps it for you, with a reminder if you like.
- The search understands “exact phrases” in quotes and a minus in front of words you don't want. **Filters** limit it to a forum, an author, a label, a time or solved topics.
- **Filter and order** above the topics of a forum narrows them down by the last post, the author and whether they are answered or solved, and sorts them. The address of the page contains the choice, so you can share or bookmark it.
- Point at a name or a picture to see the most important facts about a member. With the keyboard, stay on a name for a moment: Tab leads into the card, Escape closes it. On a phone, a tap opens the profile.

### Writing

- **New topic** starts a topic. Some forums ask questions or give hints first, and similar topics appear while you type the title.
- In a forum with a lock, topics are private: only you and the team see yours.
- While you write, you see the finished text. Use the buttons above it, or type Markdown: `**bold**`, `*italic*`, `> quote`, `- list`, `# heading` and `` `code` `` turn into the finished form at once. Ctrl+Z gives you the signs back.
- **Markdown** above the text shows it with all signs, for everyone who prefers that. Your browser remembers the choice. **Preview** then shows the result.
- Click a picture to describe it for people who can't see it. Click a table for more rows and columns, or a link to change its address.
- Type `@` and the start of a name, or `:` and two letters for an emoji, and choose with the arrow keys and Enter.
- Mention somebody with `@name`. Select text in a post to quote only that part.
- Images and files can be dragged, pasted or chosen. Place, time and camera are removed from photos.
- What you type is kept as a draft, also for your other devices, for 90 days.
- In your own topic, **Mark as solution** shows others which reply helped. Some forums also let you vote for answers with the arrow below them. The best ones then come first; **By date** shows the usual order.
- **Report** tells the team about a post. If a moderator removed something of yours or warned you, you read the reason and can object once within half a year, even while banned.

### Levels

Nobody has to apply for these. They follow from what you do:

| Level | Reached with | Allows |
| --- | --- | --- |
| New | signing up | writing, with a lower limit for new private messages |
| Member | 3 posts, one day | the usual limits |
| Regular | 15 posts, 14 days, reactions from 3 different people, no active warning | improving wiki posts and making own posts wiki posts; reports count towards hiding a post; rules for words no longer hold posts back |

### Your account

Under **Settings**:

- picture, cover, profile, text size, light or dark, language, and a theme if the forum offers a choice
- **Notifications:** for every kind of news, whether you hear about it here, by email or as a message on your device. There is also an optional weekly letter
- news from the forum by email, if it offers them. You only get them if you tick the box, and one click in the email ends them
- **Privacy:** who sees the details on your profile, who sees when you are online, and who may write private messages to you. The team always sees everything, and the page says what else can't be hidden
- **Name:** change it, if the administrators allow that. Your old name stays reserved for you, mentions of it still lead to you, and your profile shows it for a while
- **Security:** two-factor login, passkeys, and all devices on which you are logged in
- **API keys** for your own programs, see [CONNECTING.md](CONNECTING.md)
- **Download data** gives you everything the forum has stored about you. **Delete account** removes your name, address and profile at once. Your posts stay without your name, or you have their text removed too.

## Moderators

What you may do depends on the forum: rights are set for each group and forum.

### In a topic

**Moderate** above a topic lets you pin, lock, move and merge it, set slow mode, or remove it. **Choose posts** marks several posts, to split them off into a topic of their own or remove them together. Lists of topics can be handled the same way.

**Stop replies by a member** is for somebody who can't leave one topic alone. They can still read it, write everywhere else and change their old posts there. They get your reason and can object. A note above the topic reminds the team, and you can lift it at any time.

Topics from a forum with private topics stay private when you move them to a forum of the same kind. If others could read them at the new place, you have to tick a box first.

Below each post are **Edit**, **Make wiki**, **Remove** and **Warn**. Every change by the team is kept: earlier versions of a post can be read and brought back.

Removing asks for a reason. The author reads it.

### Reports and approval

**Moderation** in the menu shows everything that waits for the team: reports, posts of new members, objections, and messages through the contact form.

- **I'll look after this** tells the others that you are on it. It ends by itself after three days.
- Below each case, the team can discuss it. Nobody else sees that.
- **In the team** shows how the work was shared in the last 30 days.
- **Log** lists what was done, by whom and when.

An objection should be decided by somebody other than the person it is about.

### Members

On a profile you can warn, ban, write notes for the team and set the level. Notes aren't shown to the member, but they are part of the data that member can download, so stay factual.

Choose what happened, and a prepared text, points and days are filled in. You can change all three before you send. Warnings carry points that expire. The administrators set how many points lead to a ban and for how long.

**Remove as spam** removes all posts, topics and unanswered messages of an account and bans it, in one step.

## Administrators

### The first hour

1. Install the forum as described in [INSTALL.md](INSTALL.md). The first account you create is the administrator. The installer asks for it. Without the installer, create it right after the start, before you tell anybody the address. **First steps** then asks for the name, tries whether emails arrive, creates your first forums from suggestions and asks who may join. You can skip every step and find the guide in the menu later.
2. **Admin → System** checks the server and names what is missing, such as the address of the forum or email. It also asks whether to look for new versions once a day.
3. **Forums:** create a few categories and forums. Few forums with life in them are better than many empty ones.
4. **Pages:** write rules, privacy policy and imprint. The texts to start with aren't legal advice.
5. **Themes**, **Style** and **Layout:** choose a look, your colours and logo, the first page, menu and footer.
6. **General:** decide who can sign up, and set a question that people in your field can answer and programs can't.
7. Turn on two-factor login for yourself, then make it required for the team.
8. Copy the backups to another machine, see [BACKUPS.md](BACKUPS.md). Try restoring one once.

### Finding your way

The menu on the left is sorted by topic, on a phone it unfolds at the top. **Find a setting** searches the names and explanations of all settings and takes you to the field itself.

The administration asks for your password again, and for the second factor if you use one. It stays open while you work in it and closes after an hour without activity. If that happens while you fill in a form, nothing is lost. Whoever logs in without a password, through another service for example, logs in again instead, and has to fill in such a form once more.

### Forums and permissions

Every forum has a table of groups with four rights: read, start topics, reply, moderate. Administrators can always do everything.

- A forum without own settings can be read by everyone, and all members can write.
- If a group can't read a forum, nothing of it appears anywhere: not in search, lists, feeds, notifications or the API.
- A subforum is only visible to those who see the forum above it.
- Hints, voting and a symbol are set on the page of the forum as well.
- **Questions** for new topics can be a text, a number, a choice, several choices or a box to tick, each required or not. **Change the questions** opens a page of its own for them.
- **Members can vote for answers** puts the best answers first. Accepted solutions stay on top.
- **Private topics** suits support and applications: members see only their own topics, guests none. Whoever may moderate the forum sees all, and administrators do. Search, lists, counts, feeds, notifications and the API follow the same rule. If you turn it off, all topics become visible to everyone who can read the forum.
- **Copy permissions** takes the table of one forum over to others, and shows first what will change.
- **Explain a permission** says whether a member may do something in a forum, and why: which group, which forum, a ban, a missing confirmation.

Finer permissions decide who can edit and delete their own posts and for how long, attach files, create polls, vote, react and start private messages. Without a setting, all members can do that, as before. Set them for a group under **Groups → Permissions**, and differently for one forum on the page of the forum. A setting for the forum counts more than the one for the group. Moderators can always change posts in their forums.

### Articles, blogs and databases

**Admin → Forums → New area** creates a forum of another kind. It has the same table of permissions, and reactions, reports, approval, search, feeds and scheduled topics work as everywhere. Replies are called comments.

- **Articles** are for the team: at first, members can comment but not write. The summary and the first picture appear in lists and link previews. **Publish later** is below the text.
- **Blogs** are for everyone who may start topics there. Clicking a name shows all entries of that member, and their profile links to it. Authors can close the comments below their own entries.
- **Databases** hold entries with fields you define: text, number, date, link, one of several answers, yes or no. Create the area first, then its fields. Fields marked for the list appear as columns, and visitors can sort and narrow down by them. Once entries use a field, its kind stays; the name and the answers can change.
- Authors can edit their articles and entries at any time, even if editing posts is limited.
- **Show in the menu** puts an area at the top. A forum can become another kind later, and back.
- Moving a topic to another area hides its fields. They come back when it returns.

### Gallery and downloads

Two more kinds of areas, made in the same way. What members add there are their own files, so the limits per group count.

- **Gallery:** every topic is an album with up to 100 pictures. The text is optional. Pictures can have captions, their order can be changed, and the first one stands for the album. Every picture has a page of its own.
- **Downloads:** every topic is something to download. It has versions, each with files, a link, or both, and a text about what is new. The author adds one with **New version**, and everyone who follows the download hears about it. Older versions stay available until somebody deletes them.
- **Ratings:** everyone except the author can give one to five stars together with a comment, once. Editing the comment changes the stars. Deleted comments don't count.
- **Counting:** a download counts once a day per person, and not for its author.
- **Who may download:** everyone who can read the area. Untick **Guests may download** to keep files for members. For single groups, use **Download files of versions** under the finer permissions.
- **Support topics:** choose a forum, and every new download gets a topic for questions there. Everybody who reads that forum sees the names of the downloads. In areas with private topics, no support topics are made.
- Without JavaScript, upload the files under **My files** first, then tick them in the form.

### Own pages

**Admin → Pages → New page** puts a page together from blocks. Add, move and remove them, choose how wide each one is, and save. Until **Published** is ticked, only administrators see the page.

- A block with topics shows everyone only what they may read. If that is nothing, the block disappears.
- Pictures for banners come from your files. Upload them under **My files** first.
- **Use as the first page** shows the page to everyone who opens your site. The forums move to `/forums` and get their own entry in the menu. Members of groups that can't see the page still start with the forums.

### Groups

Everyone has one main group: Members, Moderators, Administrators or a team group of your own. It is set under **Members**. In addition, members can be in any number of other groups and have the rights of all of them.

On the page of a group you decide how to get in: only through you, on request, freely, or automatically with a number of posts, days and reactions. Nobody becomes a moderator by joining a group on their own.

A new group starts with the rights of members, a new team group with those of moderators. Check the forums that should be different.

Limits for files and the colour of names are set in the list of groups.

### Limited administrators

Somebody can look after the design without seeing the members. Create a group, open its **Permissions** and tick the areas: general, looks and pages, forums, members, moderation. Then make it the main group of that person.

- They see only their areas, and nothing else opens, not even with the address.
- They can't give anyone more than they have themselves, and can't change full administrators, their own group or groups that can do more than they can. Forums they can't read don't appear.
- Logins, webhooks, extensions and system stay with full administrators, because they lead to everything else.
- Required two-factor login counts for them, too. API keys never administer.
- One full administrator always remains.

### Keeping order

| Page | What it is for |
| --- | --- |
| **General** | who can sign up, how long new members are reviewed, after how many reports a post is hidden, how long posts can be changed, search engines and AI crawlers |
| **Rules** | words, links, email domains, names and address ranges that are reviewed or refused. They don't apply to the team |
| **Warnings** | templates with a text and points, and the bans they lead to |
| **Announcements** | short messages on every page |
| **Log** under Moderation | everything the team has done |

If spam comes in waves: turn on the question at sign-up, review the links of new members, and use **Remove as spam**. Asking stopforumspam.com helps too, but sends the address of everyone who signs up to another service.

### Members

**Members** finds people by name or email, changes the main group and creates links for new passwords. **Profile fields**, **Labels** and **Badges** shape profiles and topics.

**Change** next to a name gives a member another one. The page also lists earlier names. They stay reserved until you choose **Forget**. Under **General** you decide whether members may change their name themselves (off at first), how long they wait between two changes, and how long profiles show the old name. Every change is in the log.

If somebody lost their second factor, or you locked yourself out, use the [command line](COMMAND-LINE.md): `member:reset-2fa`, `member:password`.

### Messages to members

**Admin → Messages** writes to all members or to some: by group, last visit, time since joining and number of posts. After writing you see how many get it, and can send a test to yourself. Nothing leaves before you press **Send**.

- As a **private message**, everyone gets a conversation of their own with you. It appears in your list as soon as somebody answers.
- As an **email**, it goes to confirmed addresses only, in small portions. Set how many your mail provider allows per hour. You can stop at any time and send the rest later. A restart doesn't send anything twice.
- **News** by email only go to members who agreed. Turn on **Offer news by email**, and they are asked at sign-up and in their settings. The time of their consent is stored and part of their data export. Every such email has a link that ends them with one click.
- An **important notice** reaches everybody, so use it only for what members must know, such as changed rules or a security problem. Never put advertising in it.

### Topics from other sites

**Admin → Feeds** turns new entries of RSS and Atom feeds into topics. Enter the address, choose the forum, the member who writes the topics and how often to look. **Only check the address** shows what would come. An account of its own, such as “News”, makes clear that nobody here wrote the texts.

Normally a topic has the beginning of the entry and a link to the source. Take over whole texts only if you may publish them. If a feed fails, the reason is on this page, and the forum tries again less and less often.

### Pictures from other sites

A picture that lies elsewhere is loaded by every reader's browser from there, and the other site learns their IP addresses. **Admin → Pictures** can change that: your server fetches each picture once and shows its own copy. This needs space and traffic, so it is off at first. You set how much space it may use; what nobody looks at goes after 30 days. The copies are in the folder `pictures` next to the database and don't belong in a backup.

### Statistics

How quickly questions are answered, how many remain without a reply, whether new members come back, and activity over time. Views are only counted as totals per day. The forum stores nothing about who read what for this.

### Connecting and extending

- **Logins:** accounts of other services log in here, or your wiki and shop use the accounts of the forum
- **Webhooks:** tell a chat or your own program what happens
- **Extensions:** add functions. They can do everything the server can, so only use code from people you trust
- **Themes:** can't run programs. You can share your own as one file

### Every day, every month

- Daily: look at **Moderation**. Reports that wait drive people away.
- Weekly: look at **System**, for errors and whether backups are made.
- Monthly: update under **Admin → System**, see [BACKUPS.md](BACKUPS.md#updating), and look at the statistics. Versions that close security holes shouldn't wait.

### If something breaks

| What happens | What to do |
| --- | --- |
| The forum doesn't start after an extension was installed | Start with `SAFE_MODE=1`, which leaves out all extensions, and switch it off |
| Your own CSS hides everything | **Admin → Style** doesn't use it, so you can repair it there |
| Emails don't arrive | **Admin → General** sends a test and shows the answer of the mail server |
| Pages fail | **Admin → System** lists errors with the time and place |
| Numbers or search are wrong | `npm run denofy -- rebuild` |
| An update didn't work | The old version is back. **Admin → System** says why and shows the log |
| The database is damaged | `npm run denofy -- check`, then restore a backup, see [BACKUPS.md](BACKUPS.md) |

## All other documents

| Document | About |
| --- | --- |
| [INSTALL.md](INSTALL.md) | Running it on a server |
| [BACKUPS.md](BACKUPS.md) | Backups, restoring, updating |
| [COMMAND-LINE.md](COMMAND-LINE.md) | Commands for the server |
| [IMPORT.md](IMPORT.md) | Moving from other forums |
| [THEMES.md](THEMES.md) | Own looks |
| [EXTENSIONS.md](EXTENSIONS.md) | Own functions |
| [CONNECTING.md](CONNECTING.md) | API, webhooks, logins |
| [TRANSLATING.md](TRANSLATING.md) | Other languages |
| [ACCESSIBILITY.md](ACCESSIBILITY.md) | What was checked, and what wasn't |
| [PERFORMANCE.md](PERFORMANCE.md) | Measurements with a million posts |
| [COMPARISON.md](COMPARISON.md) | Denofy beside other forums |
| [RELEASING.md](RELEASING.md) | Making new versions, for the owner of the project |
| [CHANGELOG.md](../CHANGELOG.md) | What changed in each version |
