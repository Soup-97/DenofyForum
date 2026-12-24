/** Votes for answers in forums for questions. */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { Browser, listen } from "./browser.ts";

process.env.FORUM_DB = ":memory:";
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const { config } = await import("../src/config.ts");
const F = await import("../src/forum.ts");
const { signups } = await import("../src/auth.ts");
const { exportUser, deleteUser } = await import("../src/privacy.ts");

const PW = "a-long-test-password", names = ["Mod", "Anna", "Ben", "Cleo"] as const;
const guest = new Browser(), admin = new Browser(), b = Object.fromEntries(names.map((n) => [n, new Browser()])) as Record<(typeof names)[number], Browser>;
const user = (n: string) => db.get("SELECT * FROM users WHERE username = ?", n)!, uid = (n: string) => user(n).id as number;
const topic = (id: number) => db.get("SELECT * FROM topics WHERE id = ?", id)!, votes = (id: number) => db.value("SELECT vote_count FROM posts WHERE id = ?", id) as number;
const rights = Object.fromEntries(["1-view", "2-view", "2-topic", "2-reply", "3-view", "3-topic", "3-reply", "3-moderate"].map((r) => [`r-${r}`, "on"]));
const order = (text: string) => [...text.matchAll(/<article class="post[^"]*" id="p(\d+)"/g)].map((m) => Number(m[1]));
let help = 0, open = 0, q = 0, a: number[] = [], key = "";

before(async () => {
  await listen(server);
  await admin.post("/setup", { username: "Boss", email: "boss@x.example", password: PW });
  for (const n of names) { await b[n].post("/register", { username: n, email: `${n}@x.example`, password: PW }); signups.clear("127.0.0.1"); }
  db.run("UPDATE users SET email_verified_at = 1"); db.run("UPDATE users SET group_id = 3 WHERE username = 'Mod'");
  const area = async (title: string, x = {}) => { assert.equal((await admin.post("/admin/forums/new", { type: "forum", title, ...rights, ...x })).status, 303); return db.value("SELECT MAX(id) FROM nodes") as number; };
  open = await area("Open"); help = await area("Help", { answers: "on" });
  q = F.createTopic(help, uid("Anna"), "How do I solder this?", "It never sticks");
  a = ["Ben", "Cleo", "Ben"].map((n, i) => F.createReply(topic(q), uid(n), `Answer ${i + 1}`));
  key = /dnf_[\w-]+/.exec((await b.Cleo.send("POST", "/account/keys", Buffer.from(`name=x&days=0&current=${PW}&scope=read&scope=write`))).text)![0];
});
after(() => { server.close(); server.closeAllConnections(); });
const call = async (method: string, path: string, k = key) => { const r = await new Browser().send(method, "/api/v1" + path, method === "GET" ? undefined : Buffer.from("{}"), { authorization: `Bearer ${k}` }); return { status: r.status, json: JSON.parse(r.text) }; };

test("Votes bring good answers to the top, below the solution", async () => {
  const first = topic(q).first_post_id;
  const r = await b.Anna.post(`/post/${a[2]}/vote`, { on: "1" });
  assert.equal(r.status, 303); assert.match(r.location, new RegExp(`#p${a[2]}$`));
  await b.Anna.post(`/post/${a[2]}/vote`, { on: "1" }); assert.equal(votes(a[2]), 1, "only once");
  await b.Mod.post(`/post/${a[2]}/vote`, { on: "1" }); await b.Anna.post(`/post/${a[1]}/vote`, { on: "1" });
  assert.deepEqual(order((await guest.get(`/topic/${q}`)).text), [first, a[2], a[1], a[0]]);
  assert.deepEqual(order((await guest.get(`/topic/${q}?order=date`)).text), [first, ...a]);
  assert.match((await guest.get(`/topic/${q}?order=date`)).text, /order=date" aria-current="page"/);
  await b.Anna.post(`/post/${a[0]}/solution`);
  assert.deepEqual(order((await guest.get(`/topic/${q}`)).text), [first, a[0], a[2], a[1]]);
  await b.Anna.post(`/post/${a[1]}/vote`, { on: "0" }); assert.equal(votes(a[1]), 0);
  // Numbers of the posts stay what they are
  assert.match((await guest.get(`/topic/${q}`)).text, new RegExp(`href="/post/${a[2]}" aria-label="Link to post 4"`));
});

test("Who may vote", async () => {
  assert.equal((await b.Ben.post(`/post/${a[0]}/vote`, { on: "1" })).status, 403, "not for the own answer");
  assert.equal((await b.Ben.post(`/post/${topic(q).first_post_id}/vote`, { on: "1" })).status, 403, "not for the question");
  assert.match((await guest.post(`/post/${a[0]}/vote`, { on: "1" })).location, /login/);
  const t = F.createTopic(open, uid("Anna"), "Just talking", "Text"), p = F.createReply(topic(t), uid("Ben"), "Text");
  assert.equal((await b.Anna.post(`/post/${p}/vote`, { on: "1" })).status, 403, "only where it is switched on");
  assert.doesNotMatch((await b.Anna.get(`/topic/${t}`)).text, /class="pill up|order=date/);
  db.run("UPDATE topics SET locked = 1 WHERE id = ?", q);
  assert.equal((await b.Cleo.post(`/post/${a[0]}/vote`, { on: "1" })).status, 403); db.run("UPDATE topics SET locked = 0 WHERE id = ?", q);
  db.run("UPDATE permissions SET reply = 0 WHERE node_id = ? AND group_id = 2", help);
  assert.equal((await b.Cleo.post(`/post/${a[0]}/vote`, { on: "1" })).status, 403); db.run("UPDATE permissions SET reply = 1 WHERE node_id = ? AND group_id = 2", help);
  db.run("INSERT INTO fine_rights (group_id, node_id, name, value) VALUES (2, ?, 'vote', 0)", help);
  assert.equal((await b.Cleo.post(`/post/${a[0]}/vote`, { on: "1" })).status, 403, "the finer right counts here, too");
  assert.equal((await call("PUT", `/posts/${a[0]}/vote`)).status, 403); db.run("DELETE FROM fine_rights");
  assert.equal(votes(a[0]), 0);
});

test("The same through the API", async () => {
  const r = await call("PUT", `/posts/${a[0]}/vote`);
  assert.deepEqual([r.status, r.json.votes, r.json.my_vote], [200, 1, true]);
  assert.equal((await call("PUT", `/posts/${a[1]}/vote`)).status, 403, "her own");
  assert.deepEqual((await call("GET", `/topics/${q}/posts?order=votes`)).json.posts.map((p: any) => p.id), [topic(q).first_post_id, a[0], a[2], a[1]]);
  assert.deepEqual((await call("GET", `/topics/${q}/posts`)).json.posts.map((p: any) => p.id), [topic(q).first_post_id, ...a]);
  assert.equal((await call("DELETE", `/posts/${a[0]}/vote`)).json.votes, 0);
  assert.equal((await call("GET", `/forums/${help}`)).json.answer_votes, true);
});

test("Pages, links to a post and reading marks fit the order", async () => {
  const size = config.postsPerPage, t = F.createTopic(help, uid("Anna"), "A long one", "Text"), list = Array.from({ length: size * 2 }, (_, i) => F.createReply(topic(t), uid("Ben"), `Answer ${i}`));
  const last = list.at(-1)!;
  F.votePost(uid("Anna"), last, true);
  assert.match((await guest.get(`/post/${last}`)).location, new RegExp(`^/topic/${t}-[\\w-]+#p${last}$`), "voted to page 1");
  assert.match((await guest.get(`/post/${list[size - 2]}`)).location, /\?page=2#p/);
  const pages = [1, 2, 3].map((n) => guest.get(`/topic/${t}?page=${n}`)), all = (await Promise.all(pages)).flatMap((r) => order(r.text));
  assert.deepEqual([...all].sort((x, y) => x - y), [topic(t).first_post_id, ...list], "nothing twice, nothing missing");
  assert.match((await guest.get(`/topic/${t}?order=date`)).text, /order=date&amp;page=2|page=2&amp;order=date/);
  // Cleo saw page 1 with the newest answer on it: the others are still new for her
  db.run("UPDATE users SET read_all_id = 0 WHERE username = 'Cleo'");
  await b.Cleo.get(`/topic/${t}`);
  assert.match((await b.Cleo.get(`/topic/${t}?new=1`)).location, new RegExp(`order=date.*#p${list[size - 2]}$`));
  for (const n of [2, 3]) await b.Cleo.get(`/topic/${t}?page=${n}`);
  await b.Cleo.get(`/topic/${t}?order=date`); await b.Cleo.get(`/topic/${t}?order=date&page=2`); await b.Cleo.get(`/topic/${t}?order=date&page=3`);
  assert.equal(db.value("SELECT last_post_id FROM topic_reads WHERE user_id = ? AND topic_id = ?", uid("Cleo"), t), last);
});

test("Votes are in the export and go with the account", async () => {
  await b.Cleo.post(`/post/${a[0]}/vote`, { on: "1" }); assert.equal(votes(a[0]), 1);
  assert.equal((exportUser(user("Cleo")) as any).answer_votes[0].post_id, a[0]);
  await deleteUser(user("Cleo"), false);
  assert.equal(votes(a[0]), 0);
});
