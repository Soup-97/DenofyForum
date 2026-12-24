import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createHash, pbkdf2Sync } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { Browser, listen } from "./browser.ts";

const dir = mkdtempSync(join(tmpdir(), "denofy-test-"));
Object.assign(process.env, { FORUM_DB: ":memory:", FILES_DIR: join(dir, "files") });
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const { importForum } = await import("../src/import/run.ts");
const { statements, rows } = await import("../src/import/sql.ts");
const { fromBBCode, fromDiscourse, unwrap, oldPhpbb } = await import("../src/import/text.ts");
const { bcrypt, phpass, verifyOld, wrapOld } = await import("../src/old-passwords.ts");
const { deleteUser } = await import("../src/privacy.ts");

const PW = "a-long-test-password", guest = new Browser(), admin = new Browser();
const dump = (name: string, text: string) => { const p = join(dir, name); writeFileSync(p, name.endsWith(".gz") ? gzipSync(text) : text); return p; };
const user = (name: string) => db.get("SELECT * FROM users WHERE username = ?", name)!;
const topic = (title: string) => db.get("SELECT * FROM topics WHERE title = ?", title)!;
const body = (topicId: number, n = 0): string => db.all("SELECT body FROM posts WHERE topic_id = ? ORDER BY id", topicId)[n].body;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const none = { file: () => "", post: () => undefined };
// "test12345", made by the original software
const PHPASS = "$P$9IQRaTwmfeRo7ud9Fh4E2PdI0S3r.L0", BCRYPT = "$2a$05$CCCCCCCCCCCCCCCCCCCCC.E5YPO9kmyuRGyh0XouQYb4YMJKvyOeW";

before(async () => { await listen(server); await admin.post("/setup", { username: "Boss", email: "boss@x.example", password: PW }); });
after(() => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }); });

test("Old passwords are checked the way the other software did", async () => {
  assert.ok(await phpass("test12345", PHPASS)); assert.ok(!await phpass("test12346", PHPASS));
  assert.ok(await bcrypt("U*U", BCRYPT)); assert.ok(!await bcrypt("U*V", BCRYPT));
  const md5 = (s: string) => createHash("md5").update(s).digest("hex");
  assert.ok(await verifyOld("geheim", wrapOld("mybb", md5(md5("abc") + md5("geheim")), "abc"))); assert.ok(!await verifyOld("Geheim", wrapOld("mybb", md5(md5("abc") + md5("geheim")), "abc")));
  assert.ok(await verifyOld("x", wrapOld("pbkdf2", pbkdf2Sync("x", "salt", 1000, 32, "sha256").toString("hex"), "salt", "1000")));
  assert.equal(await verifyOld("", wrapOld("hash", "")), false); assert.equal(await verifyOld("x", "old$nonsense$"), false);
});

test("SQL dumps are read exactly, wherever a piece of the file ends", async () => {
  const tricky = `-- comment with ; and '\n/*!40101 SET NAMES utf8 */;\nINSERT INTO \`a\` VALUES (1,'it''s \\'x\\' ; (y), \\n\\\\',NULL),(-2.5,'-- no comment /* */',0x4142);\n# end ;\nINSERT INTO b VALUES (_binary 'z');`;
  const got: string[] = [];
  for await (const s of statements(dump("tricky.sql", tricky))) got.push(s.sql!);
  assert.equal(got.length, 2);
  assert.deepEqual([...rows(got[0], got[0].indexOf("("), false)], [[1, "it's 'x' ; (y), \n\\", null], [-2.5, "-- no comment /* */", "AB"]]);
  assert.deepEqual([...rows(got[1], got[1].indexOf("("), false)], [["z"]]);
  // Larger than one piece of the file, so that borders fall anywhere
  const many = Array.from({ length: 4000 }, (_, i) => `(${i},'ä\\'${"x".repeat(i % 60)};')`).join(",");
  let n = 0;
  for await (const s of statements(dump("big.sql.gz", `INSERT INTO t VALUES ${many};`))) for (const r of rows(s.sql!, s.sql!.indexOf("("), false)) { assert.equal(r[1], `ä'${"x".repeat(n % 60)};`); n++; }
  assert.equal(n, 4000);
});

test("BBCode becomes Markdown, and plain text stays plain", () => {
  const f = (s: string) => fromBBCode(s, { file: (id) => `FILE${id}`, post: (id) => id === "7" ? 70 : undefined });
  assert.equal(f("[b]bold[/b] and [i]it[/i] [s]no[/s] [u]under[/u] [color=red]red[/color]"), "**bold** and *it* ~~no~~ under red");
  assert.equal(f("[b]one\ntwo [/b]three"), "**one**\n**two** three");
  assert.equal(f("2*3*4 _x_ # `a` [not a tag] a_b_c"), "2\\*3\\*4 \\_x\\_ # \\`a\\` [not a tag] a_b_c");
  assert.equal(f("# no heading\n> no quote"), "\\# no heading\n\\> no quote");
  assert.equal(f('[quote="Anna" post_id=7 time=1]Hi\nyou[/quote]Yes'), "> **Anna** [wrote](/post/70):\n>\n> Hi\n> you\n\nYes");
  assert.equal(f('[QUOTE="Anna, post: 9, member: 2"]Hi[/QUOTE]'), "> **Anna** wrote:\n>\n> Hi");
  assert.equal(f("[quote]a[quote]b[/quote]c[/quote]"), "> a\n>\n> > b\n>\n> c");
  assert.equal(f("[code=php]<b>[b]x[/b]\n  $y;[/code]"), "```php\n<b>[b]x[/b]\n  $y;\n```");
  assert.equal(f("[list][*]a[*]b[/list][list=1][*]c[/list]"), "- a\n- b\n\n1. c");
  assert.equal(f("[url=https://x.example/a_b]text[/url] [url]https://y.example[/url] https://z.example/_a_"), "[text](https://x.example/a_b) https://y.example https://z.example/_a_");
  assert.equal(f("[url=javascript:alert(1)]x[/url]"), "x");
  assert.equal(f("[img]https://x.example/a.png[/img] [attach=full]12[/attach]"), "![](https://x.example/a.png) FILE12");
  assert.equal(f("[media=youtube]dQw4w9WgXcQ[/media]"), "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(f("[spoiler=End]x[/spoiler]"), "::: spoiler End\nx\n:::");
  assert.equal(f("[table][tr][td]a[/td][td]b|c[/td][/tr][tr][td]1[/td][/tr][/table]"), "| a | b\\|c |\n| --- | --- |\n| 1 |  |");
  assert.equal(f("[b]open and [/i]wrong"), "**open and [/i]wrong**");
  assert.equal(unwrap('<r><B><s>[b]</s>x &amp; y<e>[/b]</e></B><br/>\n<E>:)</E></r>'), "[b]x & y[/b]\n:)");
  assert.equal(oldPhpbb('[b:1a]x[/b:1a] <!-- s:) --><img src="{SMILIES_PATH}/a.gif" alt=":)" /><!-- s:) --> <!-- m --><a class="postlink" href="http://x.example/?a&amp;b">x</a><!-- m --> [list:1a][*:1a]y[/*:m:1a][/list:u:1a]', "1a"), "[b]x[/b] :) http://x.example/?a&b [list][*]y[/list]");
  const t = Date.now(); f("[b]".repeat(20_000)); f("[quote=".repeat(20_000)); f("*".repeat(100_000)); assert.ok(Date.now() - t < 3000);
  assert.equal(fromDiscourse('[quote="Al, post:1, topic:5"]\na\n[/quote]\nb\n[details="More"]\nc\n[/details]', { ...none, topicPost: () => 3 }), "> **Al** [wrote](/post/3):\n>\n> a\n\nb\n::: spoiler More\nc\n:::");
});

test("phpBB: members, forums, posts, files, passwords and old links", async () => {
  const folder = join(dir, "phpbb"); mkdirSync(folder);
  writeFileSync(join(folder, "2_abc"), PNG); writeFileSync(join(dir, "outside"), "secret");
  const file = dump("phpbb.sql.gz", `-- MySQL dump
CREATE TABLE \`f_users\` (
  \`user_id\` int unsigned NOT NULL,
  \`user_type\` tinyint DEFAULT '0',
  \`username\` varchar(255),
  \`user_password\` varchar(255),
  \`user_email\` varchar(100),
  \`user_regdate\` int,
  \`user_lastvisit\` int,
  PRIMARY KEY (\`user_id\`)
) ENGINE=InnoDB;
INSERT INTO \`f_users\` VALUES (1,2,'Anonymous','','',0,0),(2,3,'Old Boss','${PHPASS.replace("$P$", "$H$")}','old@x.example',1200000000,1300000000),(3,0,'Boss &amp; Co','','BOSS@x.example',1200000001,0),(4,0,'Kim','','broken',1200000002,0),(5,1,'boss','${BCRYPT}','five@x.example',1200000002,0);
INSERT INTO f_banlist (ban_id, ban_userid, ban_end, ban_give_reason, ban_exclude) VALUES (1,4,0,'Spam',0),(2,0,0,'an address',0);
INSERT INTO f_forums (forum_id, parent_id, left_id, forum_type, forum_name, forum_desc, forum_desc_uid) VALUES (1,0,1,0,'Main','',''),(2,1,2,1,'Talk &amp; more','<t>All <b>else</b></t>',''),(3,2,3,1,'Deep','',''),(4,3,4,1,'Deeper','',''),(5,0,9,2,'A link','','');
INSERT INTO f_topics (topic_id, forum_id, topic_title, topic_poster, topic_first_poster_name, topic_time, topic_views, topic_type, topic_status, topic_visibility) VALUES
 (10,2,'Hello &quot;world&quot;',2,'',1200000100,55,1,1,1),(11,4,'Deep down',1,'Visitor',1200000200,1,0,0,1),(12,2,'Hidden by the team',2,'',1200000300,1,0,0,2),(13,99,'Without a forum',4,'',1200000400,1,0,0,1),(14,2,'Moved',2,'',1200000300,1,0,2,1);
INSERT INTO f_posts (post_id, topic_id, poster_id, post_time, post_username, post_text, bbcode_uid, post_edit_time, post_visibility) VALUES
 (102,10,3,1200000150,'','<r><QUOTE author="Old Boss"><s>[quote="Old Boss" post_id=101]</s>First<e>[/quote]</e></QUOTE>Second</r>','',0,1),
 (101,10,2,1200000100,'','<r><ATTACHMENT filename="pic.png" index="0"><s>[attachment=0]</s>pic.png<e>[/attachment]</e></ATTACHMENT> See <a href="x">https://old.example/forum/viewtopic.php?t=11</a> [url=https://old.example/forum/viewtopic.php?t=11]here[/url]</r>','',1200000120,1),
 (103,11,1,1200000200,'Visitor','<t>From a guest, @Boss</t>','',0,1),(104,10,4,1200000210,'','<t>Deleted</t>','',0,2),(105,13,4,1200000400,'','<t>Lonely</t>','',0,1),(106,12,2,1200000500,'','<t>no</t>','',0,1);
INSERT INTO f_attachments (attach_id, post_msg_id, in_message, poster_id, physical_filename, real_filename) VALUES (1,101,0,2,'2_abc','pic.png'),(2,102,0,3,'../outside','evil.txt'),(3,101,1,2,'2_abc','private.png');`);
  const r = await importForum({ kind: "phpbb", file, folder, url: "https://old.example/forum/" });
  assert.deepEqual([r.members, r.matched, r.noEmail, r.noPassword, r.forums, r.topics, r.posts, r.files, r.filesMissing, r.failed], [3, 1, 1, 1, 4, 3, 4, 1, 1, 0]);
  assert.deepEqual(r.renamed, [["Old Boss", "Old_Boss"], ["boss", "boss_2"]]);
  const t = topic('Hello "world"'), n = (title: string) => db.get("SELECT * FROM nodes WHERE title = ?", title)!;
  assert.deepEqual([t.pinned, t.locked, t.view_count, t.reply_count, t.created_at, t.last_user_id], [1, 1, 55, 1, 1200000100_000, user("Boss").id]);
  assert.equal(n("Talk & more").description, "All else"); assert.equal(n("Deeper").parent_id, n("Talk & more").id); assert.equal(topic("Without a forum").forum_id, n("Other topics").id);
  assert.match(body(t.id), /^!\[pic\.png\]\(\/file\/[\w-]{22}\.png\) See https:\/\/old\.example\S+ \[here\]\(\/viewtopic\.php\?t=11\)$/);
  assert.match(body(t.id, 1), new RegExp(`^> \\*\\*Old Boss\\*\\* \\[wrote\\]\\(/post/${t.first_post_id}\\)`));
  assert.match(body(topic("Deep down").id), /^\*Written by Visitor\*/);
  assert.equal(user("Kim").ban_reason, "Spam"); assert.equal(user("boss_2").email_verified_at, null);
  assert.equal(db.value("SELECT COUNT(*) FROM users WHERE group_id > 2"), 1, "nobody gets team rights"); assert.equal(user("Boss").group_id, 4);
  assert.equal(db.value("SELECT COUNT(*) FROM mail_queue") + db.value("SELECT COUNT(*) FROM alerts") + db.value("SELECT COUNT(*) FROM notifications"), 0);
  // Only the team sees it at first, also through old addresses
  assert.equal((await guest.get(`/topic/${t.id}`)).status, 404); assert.equal((await admin.get(`/topic/${t.id}`)).status, 200);
  const old = async (path: string) => (await guest.get(path)).location;
  assert.equal(await old("/forum/viewtopic.php?f=2&t=10"), `/topic/${t.id}`); assert.equal(await old("/viewtopic.php?p=101"), `/post/${t.first_post_id}`);
  assert.equal(await old("/viewforum.php?f=2"), `/forum/${n("Talk & more").id}`); assert.equal(await old("/memberlist.php?mode=viewprofile&u=2"), `/member/${user("Old_Boss").id}`);
  assert.equal((await guest.get("/viewtopic.php?t=12")).status, 404); assert.equal((await guest.get("/viewtopic.php?t=x'")).status, 404);
  // The old password works once and is then stored in our own way
  const v = new Browser(); assert.equal((await v.post("/login", { name: "old@x.example", password: "wrong" })).status, 422);
  assert.equal((await v.post("/login", { name: "Old_Boss", password: "test12345" })).status, 303);
  assert.match(user("Old_Boss").pass_hash, /^scrypt\$/); assert.equal((await new Browser().post("/login", { name: "Old_Boss", password: "test12345" })).status, 303);
  assert.equal((await new Browser().post("/login", { name: "Kim", password: "none" })).status, 422);
  await assert.rejects(importForum({ kind: "phpbb", file }), /already imported/);
  await deleteUser(user("Old_Boss"), false); assert.equal(await old("/memberlist.php?u=2"), "");
});

test("MyBB and XenForo", async () => {
  const uploads = join(dir, "mybb"); mkdirSync(join(uploads, "202001"), { recursive: true }); writeFileSync(join(uploads, "202001/post_1.attach"), PNG);
  const r = await importForum({ kind: "mybb", open: true, folder: uploads, file: dump("mybb.sql", `
INSERT INTO mybb_users (uid, username, password, salt, email, regdate, lastactive, usergroup, usertitle) VALUES (1,'Mia','${"a".repeat(32)}','salt','mia@x.example',1200000000,0,2,'Hi'),(2,'Tom','','','tom@x.example',1,0,5,'');
INSERT INTO mybb_forums (fid, name, description, linkto, type, pid, disporder) VALUES (1,'Cat','','','c',0,1),(2,'MyBB talk','x','','f',1,1);
INSERT INTO mybb_threads (tid, fid, subject, uid, username, dateline, views, sticky, closed, visible) VALUES (1,2,'MyBB <topic>',1,'Mia',1200000000,3,0,'1',1),(2,2,'x','1','',1,0,0,'moved|1',1),(3,2,'Hidden','1','',1,0,0,'',0);
INSERT INTO mybb_posts (pid, tid, uid, username, dateline, message, edittime, visible) VALUES (1,1,1,'Mia',1200000000,'[attachment=5] text',0,1),(2,1,2,'Tom',1200000001,'[quote="Mia" pid=\\'1\\' dateline=\\'1\\']a[/quote]b',0,1);
INSERT INTO mybb_attachments (aid, pid, uid, filename, attachname, visible) VALUES (5,1,1,'cat.png','202001/post_1.attach',1);`) });
  assert.deepEqual([r.members, r.forums, r.topics, r.posts, r.files], [2, 1, 1, 2, 1]);
  const t = topic("MyBB <topic>"); assert.equal(t.locked, 1); assert.match(body(t.id), /^!\[cat\.png\]/);
  const page = await guest.get(`/topic/${t.id}`); assert.equal(page.status, 200); assert.ok(page.text.includes("MyBB &lt;topic&gt;"));
  for (const p of ["/showthread.php?tid=1", "/thread-1.html", "/board/thread-1-page-2.html"]) assert.equal((await guest.get(p)).location, `/topic/${t.id}`, p);
  assert.equal((await guest.get("/thread-1-post-2.html")).location, `/post/${t.last_post_id}`);
  const x = await importForum({ kind: "xenforo", open: true, file: dump("xf.sql", `
INSERT INTO xf_user (user_id, username, email, user_group_id, user_state, is_banned, register_date, last_activity, custom_title) VALUES (1,'Xeno','xeno@x.example',2,'valid',0,1200000000,0,''),(2,'Mia','mia@x.example',2,'valid',0,1200000000,0,'');
INSERT INTO xf_user_authenticate (user_id, scheme_class, data) VALUES (1,'XF:Core12',_binary 'a:1:{s:4:"hash";s:60:"${BCRYPT}";}');
INSERT INTO xf_node (node_id, title, description, node_type_id, parent_node_id, lft) VALUES (1,'Xcat','','Category',0,1),(2,'Xforum','','Forum',1,2),(3,'Page','','Page',1,3);
INSERT INTO xf_thread (thread_id, node_id, title, user_id, username, post_date, sticky, discussion_state, discussion_open, discussion_type, view_count) VALUES (5,2,'X topic',1,'Xeno',1200000000,0,'visible',1,'question',9);
INSERT INTO xf_thread_question (thread_id, solution_post_id) VALUES (5,8);
INSERT INTO xf_post (post_id, thread_id, user_id, username, post_date, message, message_state, last_edit_date) VALUES (7,5,1,'Xeno',1200000000,'Ask [USER=2]@Mia[/USER]','visible',0),(8,5,2,'Mia',1200000001,'[QUOTE="Xeno, post: 7, member: 1"]Ask[/QUOTE]Answer','visible',1200000009);
INSERT INTO xf_reaction_content (reaction_id, content_type, content_id, reaction_user_id, reaction_date) VALUES (1,'post',8,1,1200000010),(1,'post',8,2,1);`) });
  assert.deepEqual([x.members, x.matched, x.topics, x.posts, x.likes], [1, 1, 1, 2, 1]);
  const xt = topic("X topic"); assert.equal(xt.solution_id, xt.last_post_id); assert.equal(xt.last_user_id, user("Mia").id);
  for (const p of ["/threads/x-topic.5/", "/index.php?threads/x-topic.5/", "/community/threads/5/page-3"]) assert.equal((await guest.get(p)).location, `/topic/${xt.id}`, p);
  assert.equal((await guest.get("/threads/x-topic.5/post-8")).location, `/post/${xt.solution_id}`); assert.equal((await guest.get("/members/xeno.1/")).location, `/member/${user("Xeno").id}`);
  assert.equal((await new Browser().post("/login", { name: "Xeno", password: "U*U" })).status, 303);
});

test("Flarum and Discourse, with private things left out", async () => {
  const f = await importForum({ kind: "flarum", open: true, file: dump("flarum.sql", `
INSERT INTO users (id, username, email, is_email_confirmed, password, joined_at) VALUES (1,'flo','flo@x.example',1,'${BCRYPT}','2020-01-02 03:04:05');
INSERT INTO tags (id, name, slug, description, parent_id, position) VALUES (1,'Help','help','',NULL,0),(2,'urgent','urgent','',NULL,NULL);
INSERT INTO discussion_tag (discussion_id, tag_id) VALUES (1,1),(1,2);
INSERT INTO discussions (id, title, created_at, user_id, is_sticky, is_locked, hidden_at, view_count, is_private, is_approved) VALUES (1,'Flarum topic','2020-01-02 03:04:05',1,1,0,NULL,4,0,1),(2,'Between two','2020-01-02 03:04:05',1,0,0,NULL,0,1,1),(3,'No tag','2020-01-03 03:04:05',NULL,0,0,NULL,0,0,1);
INSERT INTO posts (id, discussion_id, number, created_at, user_id, type, content, edited_at, hidden_at, is_private, is_approved) VALUES (1,1,1,'2020-01-02 03:04:05',1,'comment','<r><STRONG><s>**</s>Hi<e>**</e></STRONG></r>',NULL,NULL,0,1),(2,1,2,'2020-01-02 03:05:05',1,'discussionLocked','[true]',NULL,NULL,0,1),(3,1,3,'2020-01-02 03:06:05',1,'comment','<r><POSTMENTION id="1">@"flo"#p1</POSTMENTION> yes</r>',NULL,NULL,0,1),(4,2,1,'2020-01-02 03:06:05',1,'comment','<t>psst</t>',NULL,NULL,1,1),(5,3,1,'2020-01-03 03:06:05',NULL,'comment','<t>who</t>',NULL,NULL,0,1);
INSERT INTO post_likes (post_id, user_id) VALUES (5,1);`) });
  assert.deepEqual([f.members, f.topics, f.posts, f.likes], [1, 2, 3, 1]);
  const t = topic("Flarum topic"); assert.equal(t.created_at, Date.UTC(2020, 0, 2, 3, 4, 5)); assert.equal(body(t.id), "**Hi**"); assert.equal(body(t.id, 1), `[flo](/post/${t.first_post_id}) yes`);
  assert.equal(db.value("SELECT l.name FROM topic_labels x JOIN labels l ON l.id = x.label_id WHERE x.topic_id = ?", t.id), "urgent");
  assert.equal((await guest.get("/d/1-flarum-topic/3")).location, `/topic/${t.id}`); assert.equal((await guest.get("/t/help")).location, `/forum/${t.forum_id}`); assert.equal((await guest.get("/u/Flo")).location, `/member/${user("flo").id}`);

  const pub = join(dir, "public"), sha = "0123456789abcdef0123456789abcdef01234567"; mkdirSync(join(pub, "uploads/default/original/1X"), { recursive: true }); writeFileSync(join(pub, `uploads/default/original/1X/${sha}.png`), PNG);
  let short = "", n = BigInt(`0x${sha}`); for (; n; n /= 62n) short = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"[Number(n % 62n)] + short;
  const hash = pbkdf2Sync("discourse-password", "cafe", 1000, 32, "sha256").toString("hex");
  const d = await importForum({ kind: "discourse", open: true, folder: pub, file: dump("discourse.sql", `--
-- PostgreSQL database dump
--
SET standard_conforming_strings = on;
CREATE TABLE public.users (
    id integer NOT NULL,
    username character varying(60) NOT NULL
);
COPY public.users (id, username, created_at, last_seen_at, active, staged, suspended_till, title) FROM stdin;
-1	system	2020-01-01 00:00:00	\\N	t	f	\\N	\\N
1	dis.course	2020-01-01 00:00:00.123	\\N	t	f	\\N	t
\\.
COPY public.user_passwords (id, user_id, password_hash, password_salt, password_algorithm) FROM stdin;
1	1	${hash}	cafe	$pbkdf2-sha256$i=1000,l=32$
\\.
COPY public.user_emails (id, user_id, email, "primary") FROM stdin;
1	1	dis@x.example	t
\\.
COPY public.categories (id, name, slug, description, parent_category_id, "position", topic_id) FROM stdin;
4	Dis	dis	<p>About &amp; so</p>	\\N	1	1
\\.
COPY public.topics (id, title, created_at, user_id, category_id, archetype, pinned_at, closed, archived, deleted_at, visible, views) FROM stdin;
1	About the category	2020-01-01 00:00:00	-1	4	regular	\\N	f	f	\\N	t	0
2	Dis; topic	2020-01-01 00:00:00	1	4	regular	\\N	t	f	\\N	t	7
3	Private	2020-01-01 00:00:00	1	\\N	private_message	\\N	f	f	\\N	t	0
\\.
COPY public.posts (id, topic_id, user_id, raw, created_at, last_version_at, version, post_type, deleted_at, hidden, post_number) FROM stdin;
11	2	1	Line one\\nLine\\ttwo ![pic|1x1](upload://${short}.png)	2020-01-01 00:00:00	2020-01-01 00:00:00	1	1	\\N	f	1
12	2	1	[quote="dis.course, post:1, topic:2"]\\nx\\n[/quote]\\ny	2020-01-01 00:01:00	2020-01-01 00:00:00	1	1	\\N	f	2
13	3	1	secret	2020-01-01 00:01:00	2020-01-01 00:00:00	1	1	\\N	f	1
14	2	1	t	2020-01-01 00:02:00	2020-01-01 00:00:00	1	1	\\N	f	3
\\.
COPY public.uploads (id, sha1, url, original_filename, user_id) FROM stdin;
5	${sha}	/uploads/default/original/1X/${sha}.png	pic.png	1
\\.
COPY public.upload_references (id, upload_id, target_type, target_id) FROM stdin;
1	5	Post	11
\\.
`) });
  assert.deepEqual([d.members, d.topics, d.posts, d.files, d.forums], [1, 1, 3, 1, 1]);
  const dt = topic("Dis; topic"); assert.match(body(dt.id), /^Line one\nLine\ttwo !\[pic\.png\]\(\/file\//); assert.match(body(dt.id, 1), new RegExp(`\\[wrote\\]\\(/post/${dt.first_post_id}\\)`)); assert.equal(body(dt.id, 2), "t");
  assert.equal(db.value("SELECT COUNT(*) FROM posts WHERE body IN ('secret', 'psst')"), 0);
  assert.equal((await guest.get("/t/dis-topic/2/2")).location, `/topic/${dt.id}`); assert.equal((await guest.get("/c/dis/4")).location, `/forum/${dt.forum_id}`);
  assert.equal((await new Browser().post("/login", { name: "dis_course", password: "discourse-password" })).status, 303);
});

test("A broken dump changes nothing", async () => {
  const count = () => db.value("SELECT COUNT(*) FROM users");
  const n = count(); db.run("DELETE FROM old_ids WHERE source = 'phpbb'");
  await assert.rejects(importForum({ kind: "phpbb", file: dump("empty.sql", "INSERT INTO other VALUES (1);") }), /expected tables/);
  await assert.rejects(importForum({ kind: "toString", file: "x" }), /Can't import/); assert.equal(count(), n);
});

test("The command line manages members and settings", () => {
  const env = { ...process.env, FORUM_DB: join(dir, "cli.db"), BACKUP_DIR: join(dir, "backups") };
  const cli = (args: string[], input = "") => { try { return execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", "src/cli.ts", ...args], { env, input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }); } catch (e: any) { return `FAILED ${e.stderr}`; } };
  assert.match(cli(["member:add", "Ada", "ada@x.example", "--group", "administrators"], PW), /Created Ada|no group/);
  const groups = db.all("SELECT name FROM groups WHERE id > 1 ORDER BY id").map((g) => g.name);
  if (!/Ada/.test(cli(["members"]))) assert.match(cli(["member:add", "Ada", "ada@x.example", "--group", groups[2]], PW), /Created/);
  assert.match(cli(["member:add", "Ada", "b@x.example"], PW), /FAILED This name is already taken/); assert.match(cli(["member:add", "Bob", "b@x.example"], "short"), /FAILED .*10 characters/);
  assert.match(cli(["member:group", "Ada", groups[0]]), /FAILED .*only administrator/);
  assert.match(cli(["maintenance", "on", "Back at five"]), /is on/); assert.equal(cli(["settings", "maintenanceText"]).trim(), "Back at five");
  assert.match(cli(["settings", "oidcKey"]), /FAILED/); assert.ok(!cli(["settings"]).includes("oidcKey"));
  assert.match(cli(["rebuild"]), /Counters: done/); assert.match(cli(["check"]), /fine/); assert.match(cli(["status"]), /Members\s+1/); assert.match(cli(["backup"]), /Saved and checked/);
  assert.match(cli(["nonsense"]), /FAILED There is no command/); assert.match(cli(["toString"]), /FAILED There is no command/); assert.match(cli([]), /member:password/);
  assert.match(cli(["import", "phpbb", join(dir, "phpbb.sql.gz")]), /FAILED .*--yes/); assert.match(cli(["import", "phpbb", join(dir, "phpbb.sql.gz"), "--yes"]), /Only the team can see/);
});
