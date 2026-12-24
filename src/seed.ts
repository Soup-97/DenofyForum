/**
 * Fills an EMPTY database with sample content to try things out.
 * All demo accounts share the same, publicly known password. Never use this on a real server.
 */
import { createUser, needsSetup } from "./auth.ts";
import { config } from "./config.ts";
import { db } from "./db.ts";
import * as F from "./forum.ts";
import { block, save as savePage } from "./own-pages.ts";

const DEMO_PASSWORD = "denofy-demo-123";

if (config.production) throw new Error("Sample data is only available outside NODE_ENV=production.");
if (!needsSetup()) {
  console.error("The database already contains accounts. Nothing was changed.");
  process.exit(1);
}

const id: Record<string, number> = {};
for (const [i, name] of ["Admin", "Mara", "Jonas", "Elif", "Pawel", "Lotte"].entries()) {
  const r = await createUser(name, `${name.toLowerCase()}@example.org`, DEMO_PASSWORD, i === 0);
  if (!r.id) throw new Error(r.error);
  id[name] = r.id;
}
db.run("UPDATE users SET email_verified_at = created_at");
db.run("UPDATE users SET group_id = 3, title = 'Keeps things tidy' WHERE id = ?", id.Mara);
db.run("UPDATE users SET title = 'Woodworker', location = 'Leeds', bio = 'I love building things **nobody** needs.' WHERE id = ?", id.Jonas);

const node = (type: string, title: string, description = "", parent: number | null = null, position = 0) =>
  db.run("INSERT INTO nodes (type, title, description, parent_id, position) VALUES (?, ?, ?, ?, ?)", type, title, description, parent, position).id;
const house = node("category", "About this forum", "", null, 1);
const news = node("forum", "Announcements", "News from the team", house, 1);
const hello = node("forum", "Introductions", "Tell us who you are", house, 2);
const team = node("forum", "Staff room", "Moderators only", house, 3);
const work = node("category", "Workshop", "", null, 2);
const wood = node("forum", "Wood", "Furniture, carving and anything that makes shavings", work, 1);
const tools = node("forum", "Tools", "Buying, maintaining, repairing", wood, 1);
const elec = node("forum", "Electronics", "Soldering, microcontrollers, troubleshooting", work, 2);
for (const [n, sign] of [[news, "megaphone"], [hello, "hello"], [team, "key"], [wood, "tree"], [tools, "wrench"], [elec, "chip"]] as const) db.run("UPDATE nodes SET icon = ? WHERE id = ?", sign, n);
db.run("INSERT OR REPLACE INTO settings VALUES ('newsForum', ?)", String(news));
db.run("UPDATE groups SET color = CASE WHEN is_admin = 1 THEN 1 ELSE 5 END WHERE is_staff = 1 OR is_admin = 1");
const perm = (n: number, g: number, ...r: number[]) => db.run("INSERT INTO permissions VALUES (?, ?, ?, ?, ?, ?)", n, g, ...r);
perm(news, 1, 1, 0, 0, 0); perm(news, 2, 1, 0, 1, 0);
perm(team, 1, 0, 0, 0, 0); perm(team, 2, 0, 0, 0, 0);

const topic = (forum: number, who: string, title: string, body: string, replies: [string, string][] = []) => {
  const t = db.get("SELECT * FROM topics WHERE id = ?", F.createTopic(forum, id[who], title, body))!;
  const posts = replies.map(([w, b]) => F.createReply(t, id[w], b));
  return { t: db.get("SELECT * FROM topics WHERE id = ?", t.id)!, posts };
};
const post = (pid: number) => db.get("SELECT * FROM posts WHERE id = ?", pid)!;

const welcome = topic(news, "Admin", "Welcome to the new forum",
  "Great to have you here! A few things to get started:\n\n- Feel free to introduce yourself in **Introductions**.\n- Mention @Mara to reach a moderator.\n- Posts are written in Markdown, for example `**bold**`.\n\nHave fun trying it out.",
  [["Jonas", "Looks good. The search is pleasantly quick."]]);
db.run("UPDATE topics SET pinned = 1 WHERE id = ?", welcome.t.id);
topic(hello, "Elif", "Hello from Bristol", "I've been soldering for a year and still make *a lot* of mistakes. Looking forward to talking to you all.", [["Lotte", "Welcome, @Elif! Mistakes are explicitly allowed here."], ["Mara", "Good to have you with us."]]);
topic(team, "Mara", "Rota for January", "Who can take the first week?");
const glue = topic(wood, "Pawel", "Oak panel warps after glue-up",
  "I glued five boards into a panel (120 × 60 cm). Two days later it is cupped by a good 6 mm.\n\nI did alternate the growth rings. What did I miss?",
  [["Jonas", "How did you store it? If it lies flat on the bench, only the top side dries."],
    ["Pawel", "Exactly like that, flat on the bench."],
    ["Jonas", "Then that's the reason. Stand it on edge or put battens underneath so **both sides** get air. The cupping usually goes away after a few days."],
    ["Lotte", "Can confirm, the same thing happened with my desk."]]);
F.setSolution(glue.t, post(glue.posts[2]), id.Pawel);
for (const [w, r] of [["Pawel", "thanks"], ["Lotte", "helpful"], ["Elif", "helpful"]]) F.react(post(glue.posts[2]), id[w], r);
topic(tools, "Lotte", "Sharpening chisels: stone or sandpaper?", "I'm just starting out and don't want to spend 100 on stones right away.", [["Pawel", "Sandpaper on a sheet of glass is plenty to begin with:\n\n1. 240 grit for the bevel\n2. 1000 grit\n3. 3000 grit, then strop"]]);
topic(elec, "Elif", "ESP32 keeps restarting",
  "The log keeps saying:\n\n```\nBrownout detector was triggered\n```\n\nIt only happens when Wi-Fi turns on.",
  [["Jonas", "> @Elif wrote:\n> It only happens when Wi-Fi turns on.\n\nSounds like a weak supply. Try a different adapter and a capacitor close to the module."], ["Elif", "I'll test that tonight."]]);
F.startConversation(id.Mara, [id.Admin], "Quick question about permissions", "Should guests still be able to read the workshop?");

const label = (name: string, color: number) => db.run("INSERT INTO labels (name, color) VALUES (?, ?)", name, color).id;
const question = label("Question", 1), guide = label("Guide", 3);
F.setLabels(glue.t.id, [question]);
const lamp = F.createTopic(wood, id.Lotte, "Desk lamp from offcuts", "I'm planning a lamp made of leftovers and will write a guide at the end. Which wood should I use?",
  { labelIds: [guide], poll: { question: "Which wood fits best?", options: ["Oak", "Walnut", "Cherry"], multi: false, days: 30 } });
F.vote(lamp, id.Jonas, [F.poll(lamp)!.options[1].id]);
F.vote(lamp, id.Pawel, [F.poll(lamp)!.options[0].id]);
F.vote(lamp, id.Elif, [F.poll(lamp)!.options[1].id]);

// Areas: articles, blogs and a database
const area = (kind: string, title: string, description: string, icon: string, position: number, menu = 1) => {
  const n = db.run("INSERT INTO nodes (type, kind, title, description, icon, position, menu) VALUES ('forum', ?, ?, ?, ?, ?, ?)", kind, title, description, icon, position, menu).id;
  if (kind === "articles") perm(n, 1, 1, 0, 0, 0), perm(n, 2, 1, 0, 1, 0);
  return n;
};
const magazine = area("articles", "Magazine", "Longer reads from the workshop, written by the team", "news", 1);
const blogs = area("blogs", "Blogs", "Members write about their projects", "book", 2);
const woods = area("data", "Wood guide", "Which wood for which job? Everyone can add to it", "tree", 3);
const entry = (forum: number, who: string, title: string, body: string, x: F.TopicExtras, replies: [string, string][] = []) => {
  const t = db.get("SELECT * FROM topics WHERE id = ?", F.createTopic(forum, id[who], title, body, x))!;
  for (const [w, b] of replies) F.createReply(t, id[w], b);
};
entry(magazine, "Mara", "Five joints every beginner should know", "You don't need forty joints. With these five you can build nearly all furniture.\n\n## 1. The butt joint\n\nTwo boards, glue and screws. Not pretty, but honest. For boxes and shelves in the cellar it is all you need.\n\n## 2. The rebate\n\nA step along the edge gives the glue more surface and keeps the boards aligned. Cut it with a plane, a router or two passes on the table saw.\n\n## 3. The dado\n\nA groove across the board carries a shelf for decades. Make it a third as deep as the board is thick.\n\n> Test every joint in scrap wood first. It takes five minutes and saves the good board.\n\n## 4. Mortise and tenon\n\nThe classic for tables and chairs. Cut the mortise first, then fit the tenon to it, never the other way round.\n\n## 5. The dovetail\n\nYes, it takes practice. Your tenth one will look good.", { summary: "Butt joint, rebate, dado, mortise and tenon, dovetail: what they are good for and how to start." }, [["Jonas", "The tip with the scrap wood should be printed on every plank."], ["Lotte", "My third dovetail looked fine. My fourth didn't."]]);
entry(magazine, "Mara", "Behind the scenes: how we test tools", "Every tool stays with us for three months. Two people use it, one who knows the job and one who doesn't.\n\nWe buy everything ourselves and give away what we no longer need.", { summary: "Three months, two people, no gifts from makers." });
entry(magazine, "Admin", "Safe dust extraction for less than 200", "Fine dust is what harms your lungs, and you can't see it. A shop vacuum with a good filter and a cyclone in front of it is a solid start.", {});
entry(blogs, "Jonas", "Building a workbench, part 1", "The old door on two trestles has done its duty. This year I'm building a real bench.\n\nThe top will be beech, 80 mm thick. I got the wood from a school that closed its workshop.", { summary: "A real bench at last, from the beech of an old school." }, [["Pawel", "Beech of that age is a treasure. Pictures, please!"]]);
entry(blogs, "Elif", "My first own circuit board", "Designed in the evening, ordered in the morning, wrong by lunch: I had mirrored the connector.\n\nThe second version works.", {});
entry(blogs, "Jonas", "Building a workbench, part 2", "The top is glued. Twelve clamps were not enough, so I borrowed eight more.", { summary: "Twenty clamps and one long evening." });
const column = (title: string, type: string, position: number, options = "", must = 0) => db.run("INSERT INTO data_fields (node_id, title, type, options, must, listed, position) VALUES (?, ?, ?, ?, ?, 1, ?)", woods, title, type, options, must, position).id;
const hard = column("Hardness (Brinell)", "number", 1), use = column("Good for", "choice", 2, "Furniture\nOutdoors\nCarving", 1), out = column("Weatherproof", "check", 3);
for (const [name, h, u, o, text] of [["Oak", "34", "Furniture", "1", "Heavy, tough and full of tannin. Use stainless steel screws, others leave black stains."], ["Beech", "34", "Furniture", "", "Dense and even, takes stain well, but moves a lot with the air."], ["Larch", "19", "Outdoors", "1", "The hardest of the common softwoods. Turns silver outside."], ["Lime", "12", "Carving", "", "Soft and without strong grain. The first choice for carving."], ["Robinia", "46", "Outdoors", "1", "Lasts for decades in the ground, even untreated."], ["Walnut", "28", "Furniture", "", "Dark, calm and a pleasure to plane."]])
  entry(woods, name === "Lime" ? "Lotte" : "Pawel", name, text, { values: { [hard]: h, [use]: u, ...(o ? { [out]: o } : {}) } });
savePage({ slug: "start", title: "Welcome to the workshop", description: "People who build things, and show how", live: true, menu: true, icon: "house", position: 1, groups: [], blocks: [
  { type: "banner", title: "Build something this weekend", text: "Guides, blogs and a friendly forum for wood and electronics.", button: "Join in", href: "/register" },
  { type: "topics", title: "From the magazine", forum: magazine, look: "cards", count: 3 },
  { type: "text", width: "two", title: "Who we are", text: "We are a small group of people who **like to build things**. Ask, show your work, and don't worry about mistakes.\n\nNew here? Say hello in [Introductions](/forum/" + hello + ")." },
  { type: "topics", width: "third", title: "Active now", look: "list", order: "active", count: 4 },
  { type: "links", title: "Go to", lines: `Forums | / | chat\nWood guide | /forum/${woods} | tree\nBlogs | /forum/${blogs} | book` },
].map(block) }, id.Admin);

// Spread the timestamps so the lists look natural
const now = Date.now();
const max: number = db.value("SELECT MAX(id) FROM posts");
db.tx(() => {
  db.run("UPDATE posts SET created_at = ? - (? - id) * 9400000 - 240000", now, max);
  db.run("UPDATE topics SET created_at = (SELECT created_at FROM posts WHERE id = first_post_id), last_post_at = (SELECT created_at FROM posts WHERE id = last_post_id)");
  db.run("UPDATE notifications SET created_at = (SELECT created_at FROM posts WHERE id = post_id)");
});
db.close();
console.log("Sample data created. Log in as Admin, Mara (moderator) or Jonas (member); the password is in src/seed.ts.");
