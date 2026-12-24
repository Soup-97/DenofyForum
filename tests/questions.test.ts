/** Questions for new topics with more than text as an answer. */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { Browser, listen } from "./browser.ts";

process.env.FORUM_DB = ":memory:";
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const Q = await import("../src/questions.ts");
const { signups } = await import("../src/auth.ts");

const PW = "a-long-test-password", admin = new Browser(), anna = new Browser();
const rights = Object.fromEntries(["1-view", "2-view", "2-topic", "2-reply"].map((r) => [`r-${r}`, "on"]));
const node = () => db.get("SELECT * FROM nodes WHERE id = ?", help)!, list = () => Q.questionsOf(node());
const newest = () => db.get("SELECT p.body, t.title FROM topics t JOIN posts p ON p.id = t.first_post_id ORDER BY t.id DESC LIMIT 1")!;
let help = 0, key = "";
const ask = (x: Record<string, string>) => admin.post(`/admin/forums/${help}/questions`, { nr: "0", ...x });
/** Like a browser: a name can come more than once. */
const send = (x: [string, string][]) => anna.send("POST", "/new-topic", Buffer.from(new URLSearchParams([["forum", String(help)], ["title", "It is broken"], ["body", "Please help"], ...x]).toString()), { "content-type": "application/x-www-form-urlencoded" });

before(async () => {
  await listen(server);
  await admin.post("/setup", { username: "Boss", email: "boss@x.example", password: PW });
  await anna.post("/register", { username: "Anna", email: "anna@x.example", password: PW }); signups.clear("127.0.0.1");
  db.run("UPDATE users SET email_verified_at = 1");
  await admin.post("/admin/forums/new", { type: "forum", title: "Help", questions: "Which device? *\nWhat did you try?", ...rights });
  help = db.value("SELECT MAX(id) FROM nodes");
  key = /dnf_[\w-]+/.exec((await anna.send("POST", "/account/keys", Buffer.from(`name=x&days=0&current=${PW}&scope=read&scope=write`))).text)![0];
});
after(() => { server.close(); server.closeAllConnections(); });

test("Plain questions stay as they were stored", async () => {
  assert.equal(node().questions, "Which device? *\nWhat did you try?");
  assert.deepEqual(list().map((q) => [q.text, q.must, q.type]), [["Which device?", true, "text"], ["What did you try?", false, "text"]]);
  assert.match((await admin.get(`/admin/forums/${help}`)).text, /<textarea[^>]* name="questions"/);
  await ask({ text: "Since when?", type: "text", position: "2" });
  assert.equal(node().questions, "Which device? *\nSince when?\nWhat did you try?", "still the simple form");
  await admin.post(`/admin/forums/${help}/questions/2/delete`, { was: "Since when?" });
  assert.equal(node().questions, "Which device? *\nWhat did you try?");
});

test("Administrators add other kinds, and only they", async () => {
  assert.equal((await ask({ text: "System", type: "choice", options: "Linux\nmacOS\nLinux\n\nWindows", must: "on" })).status, 303);
  assert.equal((await ask({ text: "What have you got?", type: "several", options: "Cable\nBattery\nPatience" })).status, 303);
  assert.equal((await ask({ text: "How many?", type: "number", min: "1", max: "10,5" })).status, 303);
  assert.equal((await ask({ text: "I read the guide", type: "check", must: "on" })).status, 303);
  assert.equal((await ask({ text: "The whole story", type: "long" })).status, 303);
  assert.deepEqual(list().map((q) => q.type), ["text", "text", "choice", "several", "number", "check", "long"]); assert.deepEqual(list()[2].options, ["Linux", "macOS", "Windows"]); assert.equal(list()[4].max, 10.5);
  for (const bad of [{ text: "", type: "text" }, { text: "X", type: "nonsense" }, { text: "X", type: "choice", options: "One" }, { text: "X", type: "number", min: "5", max: "1" }, { text: "X", type: "number", min: "abc" }, { text: "System", type: "text" }] as Record<string, string>[]) assert.equal((await ask(bad)).status, 422, JSON.stringify(bad));
  assert.equal((await admin.post(`/admin/forums/${help}/questions`, { nr: "3", was: "Something else", text: "Y", type: "text" })).status, 422, "changed by somebody else");
  assert.equal((await anna.get(`/admin/forums/${help}/questions`)).status, 403); assert.equal((await anna.post(`/admin/forums/${help}/questions`, { text: "Y", type: "text" })).status, 403); assert.equal((await anna.post(`/admin/forums/${help}/questions/1/delete`, { was: "Which device?" })).status, 403);
  // Saving the settings of the forum doesn't lose them
  const page = (await admin.get(`/admin/forums/${help}`)).text;
  assert.doesNotMatch(page, /name="questions"/); assert.match(page, /I read the guide/);
  await admin.post(`/admin/forums/${help}`, { type: "forum", title: "Help", ...rights });
  assert.equal(list().length, 7);
});

test("Members answer them, and the answers are part of the topic", async () => {
  const form = (await anna.get(`/new-topic?forum=${help}`)).text;
  assert.match(form, /<input type="radio" name="a2" value="Linux" required> Linux/); assert.match(form, /<input type="checkbox" name="a3" value="Cable"> Cable/);
  assert.match(form, /name="a4" type="number" step="any" value="" min="1" max="10.5"/); assert.match(form, /<input type="checkbox" name="a5" value="1" required>/);
  const good: [string, string][] = [["a0", "Model 5"], ["a2", "macOS"], ["a3", "Cable"], ["a3", "Patience"], ["a4", "2.5"], ["a5", "1"]], but = (k: string, v?: string) => [...good.filter(([n]) => n !== k), ...(v === undefined ? [] : [[k, v] as [string, string]])];
  for (const [bad, why] of [[but("a5"), /Answer them first/], [but("a2"), /Answer them first/], [but("a2", "BeOS"), /Choose one of the given answers/], [but("a3", "Cable\nGold"), /Choose one of the given/], [but("a4", "many"), /needs a number/], [but("a4", "0"), /at least 1/], [but("a4", "11"), /at most 10.5/]] as const) {
    const r = await send([...bad]); assert.equal(r.status, 422, String(why)); assert.match(r.text, why);
    assert.match(r.text, /Model 5<\/textarea>/, "nothing is lost");
  }
  assert.match((await send([...but("a5")])).text, /name="a3" value="Patience" checked/);
  assert.equal((await send(good)).status, 303);
  assert.equal(newest().body, "**Which device?**\n\nModel 5\n\n**System**\n\nmacOS\n\n**What have you got?**\n\n- Cable\n- Patience\n\n**How many?**\n\n2.5\n\n**I read the guide**\n\nYes\n\nPlease help");
});

test("The same through the API", async () => {
  const call = async (method: string, path: string, x?: unknown) => { const r = await new Browser().send(method, "/api/v1" + path, x === undefined ? undefined : Buffer.from(JSON.stringify(x)), { authorization: `Bearer ${key}` }); return { status: r.status, json: JSON.parse(r.text) }; };
  const seen = (await call("GET", `/forums/${help}`)).json.questions;
  assert.deepEqual([seen[2].type, seen[2].options, seen[4].min, seen[0].required], ["choice", ["Linux", "macOS", "Windows"], 1, true]);
  const topic = (answers: unknown) => call("POST", "/topics", { forum: help, title: "From the API", text: "Text", answers });
  assert.equal((await topic(["Model", "", "Linux", ["Battery"], 3, true])).status, 201);
  assert.match(newest().body, /- Battery\n\n\*\*How many\?\*\*\n\n3\n\n\*\*I read the guide\*\*\n\nYes/);
  assert.equal((await topic(["Model", "", "Linux", ["Battery"], 3, false])).status, 422); assert.equal((await topic(["Model", "", "Linux", { a: 1 }, 3, true])).status, 422); assert.equal((await topic("Model")).status, 422);
});

test("Broken or strange contents of the database are shown as text", () => {
  assert.deepEqual(Q.questionsOf({ questions: "[{oops" }).map((q) => q.text), ["[{oops"]); assert.deepEqual(Q.questionsOf({ questions: '[{"text":"A"},{"text":"B","type":"text"}]' }).map((q) => q.text), ["B"]);
  assert.match(Q.storeQuestions([{ text: "Rated *", must: false, type: "text", options: [], min: null, max: null }]), /^\[/, "a star of its own is not a mark");
});
