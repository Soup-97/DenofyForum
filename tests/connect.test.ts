import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { Browser, listen } from "./browser.ts";

// The forum plays both sides of a login with another account, so its address has to be known beforehand.
const free = createServer(); await new Promise<void>((ok) => free.listen(0, "127.0.0.1", ok));
const PORT = (free.address() as AddressInfo).port; await new Promise((ok) => free.close(ok));
Object.assign(process.env, { FORUM_DB: ":memory:", PORT: String(PORT), PRIVATE_NETWORK: "1" });
const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
const { config } = await import("../src/config.ts");
const { Access } = await import("../src/access.ts");
const F = await import("../src/forum.ts");
const W = await import("../src/webhooks.ts");
const O = await import("../src/oidc.ts");
const { calls } = await import("../src/routes/api.ts");
const { signups } = await import("../src/auth.ts");
const { saveSettings } = await import("../src/settings.ts");
const { exportUser, deleteUser } = await import("../src/privacy.ts");

const PW = "a-long-test-password";
const names = ["Mod", "Anna", "Ben"] as const;
const guest = new Browser(), admin = new Browser(), b = Object.fromEntries(names.map((n) => [n, new Browser()])) as Record<(typeof names)[number], Browser>;
const id = (name: string): number => db.value("SELECT id FROM users WHERE username = ?", name);
const user = (name: string) => db.get("SELECT * FROM users WHERE username = ?", name)!;
let open = 0, secret = 0;

const keyOf = async (who: Browser, scopes: string[], days = "0") => {
  const body = new URLSearchParams([["name", "Test"], ["days", days], ["current", PW], ...scopes.map((s) => ["scope", s])]).toString();
  const r = await who.send("POST", "/account/keys", Buffer.from(body));
  return /dnf_[\w-]+/.exec(r.text)?.[0] ?? "";
};
const call = async (method: string, path: string, key = "", body?: unknown, headers = {}) => {
  const r = await new Browser().send(method, "/api/v1" + path, body === undefined ? undefined : Buffer.from(JSON.stringify(body)), { ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers });
  return { status: r.status, headers: r.headers, json: r.text ? JSON.parse(r.text) : undefined };
};

before(async () => {
  await listen(server, PORT);
  await admin.post("/setup", { username: "Boss", email: "boss@x.example", password: PW });
  for (const n of names) { await b[n].post("/register", { username: n, email: `${n}@x.example`, password: PW }); signups.clear("127.0.0.1"); }
  db.run("UPDATE users SET group_id = 3 WHERE username = 'Mod'");
  open = db.run("INSERT INTO nodes (type, title) VALUES ('forum', 'Open')").id; secret = db.run("INSERT INTO nodes (type, title) VALUES ('forum', 'Secret')").id;
  for (const g of [1, 2]) db.run("INSERT INTO permissions VALUES (?, ?, 0, 0, 0, 0)", secret, g);
  saveSettings({ holdLinks: "0" });
});
after(() => { server.closeAllConnections(); server.close(); });

/* ---------- API ---------- */

test("The API shows guests what they can see on the pages, and nothing else", async () => {
  const a = F.createTopic(open, id("Anna"), "Public topic", "Hello **there**"), s = F.createTopic(secret, id("Mod"), "Hidden topic", "Between us");
  assert.deepEqual((await call("GET", "/forums")).json.forums.map((f: any) => f.title), ["Open"]);
  const list = await call("GET", "/topics");
  assert.deepEqual(list.json.topics.map((t: any) => t.title), ["Public topic"]);
  assert.equal(list.headers["access-control-allow-origin"], "*");
  assert.equal((await call("GET", `/topics/${s}`)).status, 404);
  assert.equal((await call("GET", `/topics/${s}/posts`)).status, 404);
  const hidden = db.value("SELECT first_post_id FROM topics WHERE id = ?", s);
  assert.equal((await call("GET", `/posts/${hidden}`)).status, 404);
  assert.equal((await call("GET", "/search?q=between")).json.total, 0);
  const post = (await call("GET", `/topics/${a}/posts`)).json.posts[0];
  assert.equal(post.text, "Hello **there**"); assert.match(post.html, /<strong>there/);
  for (const x of calls.filter((x) => x.scope)) assert.equal((await call(x.method, x.path.replace(":id", String(a)), "", x.body ? {} : undefined)).status, 401, `${x.method} ${x.path}`);
});

test("Keys are made with the password, work as their member and only for what was ticked", async () => {
  assert.equal((await b.Anna.post("/account/keys", { name: "x", current: "wrong password" })).status, 422);
  const read = await keyOf(b.Anna, []), write = await keyOf(b.Anna, ["write"]);
  assert.ok(read && write && !JSON.stringify(db.all("SELECT * FROM api_keys")).includes(write), "only a hash is stored");
  const me = await call("GET", "/me", read);
  assert.equal(me.json.name, "Anna"); assert.deepEqual(me.json.scopes, ["read"]);
  const topic = { forum: open, title: "From a program", text: "Hello" };
  assert.equal((await call("POST", "/topics", read, topic)).status, 403);
  const made = await call("POST", "/topics", write, topic);
  assert.equal(made.status, 201); assert.equal(made.json.author.name, "Anna");
  assert.equal((await call("GET", "/messages", write)).status, 403);
  assert.equal((await call("GET", "/me", "dnf_nonsense")).status, 401);
  // Keys are for the API and cookies for the pages
  assert.equal((await new Browser().send("GET", "/account", undefined, { authorization: `Bearer ${write}` })).status, 303);
  assert.equal((await b.Anna.get("/api/v1/me")).status, 401);
  assert.equal((await b.Anna.post("/api/v1/topics", topic as any)).status, 401);
});

test("Writing through the API follows the same rules", async () => {
  const key = await keyOf(b.Ben, ["write"]), t = F.createTopic(open, id("Anna"), "Rules", "First"), T = () => db.get("SELECT * FROM topics WHERE id = ?", t)!;
  assert.equal((await call("POST", "/topics", key, { forum: secret, title: "Sneaky", text: "x" })).status, 403);
  assert.equal((await call("POST", "/topics", key, { forum: open, title: "x", text: "x" })).status, 422);
  assert.equal((await call("POST", `/topics/${t}/posts`, key, { text: 5 })).status, 422);
  assert.equal((await call("POST", `/topics/${t}/posts`, key, undefined, { "content-type": "application/json" })).status, 422);
  const reply = await call("POST", `/topics/${t}/posts`, key, { text: "A reply" });
  assert.equal(reply.status, 201);
  const first = T().first_post_id;
  assert.equal((await call("PATCH", `/posts/${first}`, key, { text: "Mine now" })).status, 403);
  assert.equal((await call("PATCH", `/posts/${reply.json.id}`, key, { text: "Better" })).json.text, "Better");
  assert.equal((await call("PATCH", `/topics/${t}`, key, { pinned: true })).status, 403);
  assert.equal((await call("DELETE", `/topics/${t}`, key, { reason: "x" })).status, 403);
  assert.equal((await call("PUT", `/posts/${first}/solution`, key)).status, 403);
  assert.deepEqual((await call("PUT", `/posts/${first}/reaction`, key, { type: "thanks" })).json.reactions, { thanks: 1 });
  assert.deepEqual((await call("PUT", `/posts/${first}/reaction`, key, { type: "thanks" })).json.reactions, { thanks: 1 }, "asking twice changes nothing");
  assert.deepEqual((await call("DELETE", `/posts/${first}/reaction`, key)).json.reactions, {});
  assert.equal((await call("PUT", `/posts/${reply.json.id}/reaction`, key, { type: "thanks" })).status, 403);
  db.run("UPDATE topics SET locked = 1 WHERE id = ?", t);
  assert.equal((await call("POST", `/topics/${t}/posts`, key, { text: "Late" })).status, 403);
  db.run("UPDATE topics SET locked = 0 WHERE id = ?", t);
  assert.equal((await call("DELETE", `/posts/${reply.json.id}`, key, {})).status, 204);
  db.run("UPDATE nodes SET questions = 'Which version? *' WHERE id = ?", open);
  assert.equal((await call("POST", "/topics", key, { forum: open, title: "No answers", text: "x" })).status, 422);
  assert.match((await call("POST", "/topics", key, { forum: open, title: "With answers", text: "x", answers: ["1.2"] })).json.title, /With answers/);
  db.run("UPDATE nodes SET questions = ''");
});

test("A key of the team only has team rights with “moderate”, and never reaches the admin area", async () => {
  const plain = await keyOf(b.Mod, ["write"]), mod = await keyOf(b.Mod, ["write", "moderate"]), boss = await keyOf(admin, ["write", "moderate"]);
  const t = F.createTopic(open, id("Anna"), "To moderate", "First");
  assert.equal((await call("PATCH", `/topics/${t}`, plain, { pinned: true })).status, 403);
  const r = await call("PATCH", `/topics/${t}`, mod, { pinned: true, locked: true });
  assert.ok(r.json.pinned && r.json.locked);
  assert.equal((await call("DELETE", `/topics/${t}`, mod, {})).status, 422, "a reason is needed");
  assert.equal((await call("DELETE", `/topics/${t}`, mod, { reason: "Off topic" })).status, 204);
  assert.equal((await call("GET", `/topics/${t}`, plain)).status, 404);
  assert.equal(new Access(user("Boss"), new Set(["moderate"])).isAdmin, false);
  assert.equal((await call("GET", "/forums", boss)).json.forums.length, 2);
});

test("Keys end when they expire, are deleted, the password changes or the member is banned", async () => {
  const a = await keyOf(b.Ben, [], "30");
  db.run("UPDATE api_keys SET expires_at = 1 WHERE name = 'Test' AND expires_at IS NOT NULL");
  assert.equal((await call("GET", "/me", a)).status, 401);
  const c = await keyOf(b.Ben, []), row = db.value("SELECT MAX(id) FROM api_keys");
  assert.equal((await b.Anna.post(`/account/keys/${row}/delete`)).status, 404);
  assert.equal((await call("GET", "/me", c)).status, 200);
  db.run("UPDATE users SET banned_at = 1 WHERE username = 'Ben'");
  assert.equal((await call("GET", "/me", c)).status, 401);
  db.run("UPDATE users SET banned_at = NULL WHERE username = 'Ben'");
  await b.Ben.post("/account/password", { current: PW, password: PW + "2" });
  assert.equal((await call("GET", "/me", c)).status, 401);
  await b.Ben.post("/account/password", { current: PW + "2", password: PW });
});

test("The documentation lists every call", async () => {
  const page = await guest.get("/developers"), spec = JSON.parse((await guest.get("/developers/openapi.json")).text);
  assert.equal(page.status, 200);
  for (const x of calls) assert.ok(spec.paths[x.path.replace(/:(\w+)/g, "{$1}") || "/"][x.method.toLowerCase()].summary, x.path);
  assert.equal((await call("OPTIONS", "/topics")).status, 204);
});

test("Private messages need their own permission and membership", async () => {
  const c = F.startConversation(id("Anna"), [id("Mod")], "Private", "Psst"), key = await keyOf(b.Anna, ["messages"]), other = await keyOf(b.Ben, ["messages"]);
  assert.equal((await call("GET", `/messages/${c}`, key)).json.messages.length, 1);
  assert.equal((await call("GET", `/messages/${c}`, other)).status, 404);
  assert.equal((await call("POST", `/messages/${c}`, other, { text: "Hi" })).status, 404);
  assert.equal((await call("POST", `/messages/${c}`, key, { text: "And another" })).status, 201);
});

/* ---------- Webhooks ---------- */

test("Webhooks are signed, keep private forums private and try again", async () => {
  const got: { req: IncomingMessage; body: string }[] = []; let status = 200;
  const other = createServer((req, res) => { let body = ""; req.on("data", (d) => (body += d)).on("end", () => { got.push({ req, body }); res.writeHead(status).end(); }); });
  await new Promise<void>((ok) => other.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(other.address() as AddressInfo).port}/hook`;
  const form = (more: string[][]) => Buffer.from(new URLSearchParams([["name", "Hook"], ["url", url], ["event", "topic.created"], ["event", "post.created"], ...more]).toString());
  assert.equal((await b.Mod.send("POST", "/admin/webhooks", form([]))).status, 403);
  assert.equal((await admin.send("POST", "/admin/webhooks", form([["format", "json"]]))).status, 303);
  await admin.send("POST", "/admin/webhooks", form([["format", "discord"], ["name", "Chat"]]));
  const settle = async (now?: number) => { await new Promise((ok) => setTimeout(ok, 20)); await W.deliver(now); };
  F.createTopic(secret, id("Mod"), "Not for others", "secret"); F.createTopic(open, id("Anna"), "Waiting", "x", { pending: true });
  await settle(); assert.equal(got.length, 0);
  const t = F.createTopic(open, id("Anna"), "News @everyone", "Text");
  await settle(); assert.equal(got.length, 2);
  const json = got.find((g) => g.req.headers["denofy-event"])!, w = db.get("SELECT * FROM webhooks WHERE format = 'json'")!;
  const [, time, sig] = /^t=(\d+),v1=(\w+)$/.exec(String(json.req.headers["denofy-signature"]))!;
  assert.equal(sig, createHmac("sha256", w.secret).update(`${time}.${json.body}`).digest("hex"));
  assert.equal(JSON.parse(json.body).topic.id, t);
  const chat = JSON.parse(got.find((g) => g !== json)!.body);
  assert.ok(!chat.content.includes("@everyone")); assert.deepEqual(chat.allowed_mentions.parse, []);
  db.run("DELETE FROM webhooks WHERE format = 'discord'");
  status = 500; F.createReply(db.get("SELECT * FROM topics WHERE id = ?", t)!, id("Ben"), "Reply");
  await settle();
  let d = db.get("SELECT * FROM deliveries ORDER BY id DESC LIMIT 1")!;
  assert.equal(d.status, 500); assert.ok(d.next_at > Date.now());
  status = 200; await settle(d.next_at);
  d = db.get("SELECT * FROM deliveries WHERE id = ?", d.id)!;
  assert.deepEqual([d.status, d.error, d.next_at], [200, "", null]);
  assert.match((await admin.get(`/admin/webhooks/${w.id}`)).text, /arrived/);
  db.run("DELETE FROM webhooks"); other.close();
});
test("Without permission of the operator, nothing on the own network can be reached", async () => {
  config.privateNetwork = false;
  const { send } = await import("../src/fetch.ts");
  await assert.rejects(send(`http://127.0.0.1:${PORT}/health`), /not allowed/); await assert.rejects(send(`http://localhost:${PORT}/health`), /not allowed/);
  await assert.rejects(send("file:///etc/passwd"));
  config.privateNetwork = true;
});

/* ---------- Passkeys ---------- */

const sha = (x: string | Buffer) => createHash("sha256").update(x).digest(), b64 = (x: string | Buffer) => Buffer.from(x).toString("base64url");
const head = (kind: number, n: number) => n < 24 ? Buffer.from([kind << 5 | n]) : n < 256 ? Buffer.from([kind << 5 | 24, n]) : Buffer.from([kind << 5 | 25, n >> 8, n & 255]);
const enc = (v: any): Buffer => typeof v === "number" ? (v < 0 ? head(1, -1 - v) : head(0, v)) : typeof v === "string" ? Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)]) : Buffer.isBuffer(v) ? Buffer.concat([head(2, v.length), v])
  : Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]: any) => [enc(k), enc(x)])]);
/** A phone made of software. */
class Phone {
  keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" }); id = randomBytes(32); count = 0;
  origin = `http://localhost:${PORT}`; flags = 5;
  client(type: string, challenge: string) { return b64(JSON.stringify({ type, challenge, origin: this.origin })); }
  data(extra = Buffer.alloc(0), flags = this.flags) { const n = Buffer.alloc(4); n.writeUInt32BE(this.count); return Buffer.concat([sha("localhost"), Buffer.from([flags]), n, extra]); }
  create(challenge: string) {
    const j = this.keys.publicKey.export({ format: "jwk" }), cose = enc(new Map<number, any>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(j.x!, "base64url")], [-3, Buffer.from(j.y!, "base64url")]]));
    const auth = this.data(Buffer.concat([Buffer.alloc(16), Buffer.from([0, this.id.length]), this.id, cose]), this.flags | 64);
    return { client: this.client("webauthn.create", challenge), attestation: b64(enc(new Map<string, any>([["fmt", "none"], ["attStmt", new Map()], ["authData", auth]]))) };
  }
  use(challenge: string) {
    this.count++;
    const client = this.client("webauthn.get", challenge), auth = this.data();
    return { id: b64(this.id), client, auth: b64(auth), signature: b64(sign("sha256", Buffer.concat([auth, sha(Buffer.from(client, "base64url"))]), this.keys.privateKey)) };
  }
}
const J = { accept: "application/json" };
test("Passkeys: created with the password, used once per challenge, bound to this address", async () => {
  const p = new Phone(), start = async (who: Browser, form: Record<string, string>) => { const r = await who.post("/account/passkeys/start", form, J); return { status: r.status, c: JSON.parse(r.text).challenge as string }; };
  assert.equal((await start(b.Anna, { name: "Phone", current: "wrong password" })).status, 422);
  const own = await start(b.Anna, { name: "Phone", current: PW });
  assert.equal((await b.Ben.post("/account/passkeys", { name: "Phone", ...p.create(own.c) }, J)).status, 422, "somebody else's challenge");
  const again = await start(b.Anna, { name: "Phone", current: PW });
  assert.equal((await b.Anna.post("/account/passkeys", { name: "Phone", ...p.create(again.c) }, J)).status, 200);
  const challenge = async () => JSON.parse((await guest.post("/login/passkey/start", {}, J)).text).challenge as string;
  const login = (who: Browser, x: Record<string, string>) => who.post("/login/passkey", { next: "/new", ...x }, J);
  const c = await challenge(), v = new Browser(), good = p.use(c);
  assert.deepEqual(JSON.parse((await login(v, good)).text), { to: "/new" });
  assert.match((await v.get("/account")).text, /Anna@x|anna@x/i);
  const w = new Browser();
  assert.equal((await login(w, good)).status, 422, "the same answer again");
  assert.equal((await login(w, { ...p.use(await challenge()), signature: good.signature })).status, 422, "another signature");
  p.origin = "https://evil.example"; assert.equal((await login(w, p.use(await challenge()))).status, 422, "another site");
  p.origin = `http://localhost:${PORT}`; p.flags = 1; assert.equal((await login(w, p.use(await challenge()))).status, 422, "nobody checked who it was");
  p.flags = 5; p.count = 0; assert.equal((await login(w, p.use(await challenge()))).status, 422, "a copied key");
  p.count = 50; db.run("UPDATE users SET banned_at = 1 WHERE username = 'Anna'"); assert.equal((await login(w, p.use(await challenge()))).status, 403);
  db.run("UPDATE users SET banned_at = NULL WHERE username = 'Anna'");
  assert.equal(w.jar.has("sid"), false);
  const key = db.value("SELECT id FROM passkeys");
  assert.equal((await b.Ben.post(`/account/passkeys/${key}/delete`)).status, 404);
  assert.equal((await b.Anna.post(`/account/passkeys/${key}/delete`)).status, 303);
  assert.equal((await login(w, p.use(await challenge()))).status, 422);
});

/* ---------- OpenID Connect: this forum is both sides ---------- */

const target = (text: string) => { const m = /url=([^"]+)"/.exec(text)!; const u = new URL(m[1].replaceAll("&amp;", "&")); return u.pathname + u.search; };
const consent = async (who: Browser, path: string, answer = "yes") => {
  const r = await who.get(path);
  if (r.text.includes("http-equiv")) return target(r.text);
  const form = Object.fromEntries([...r.text.matchAll(/type="hidden" name="(\w+)" value="([^"]*)"/g)].map((m) => [m[1], m[2].replaceAll("&amp;", "&")]));
  return target((await who.post("/oauth/authorize", { ...form, answer })).text);
};
let service = 0, client = { id: "", secret: "" };
test("Logging in with another account: sign-up, coming back, and no way around", async () => {
  client = O.addClient("Forum itself", [`${config.siteUrl}/login/with/1/done`], true);
  assert.equal((await b.Mod.post("/admin/logins/services", {})).status, 403);
  assert.equal((await admin.post("/admin/logins/services", { name: "Itself", issuer: config.siteUrl, client_id: client.id, client_secret: client.secret, signup: "1" })).status, 303);
  service = db.value("SELECT id FROM login_services"); assert.equal(service, 1);
  const begin = async (who: Browser) => { const u = new URL((await who.get(`/login/with/${service}?next=/new`)).location); return u.pathname + u.search; };
  db.run("UPDATE users SET email_verified_at = 1 WHERE username = 'Ben'");
  const taken = new Browser(), t = await taken.get(await consent(b.Ben, await begin(taken)));
  assert.match(t.text, /You already have an account/); assert.equal(taken.jar.has("sid"), false, "the same address alone opens no account");
  db.run("UPDATE users SET email_verified_at = NULL WHERE username = 'Ben'");
  const v = new Browser(), back = await consent(b.Ben, await begin(v));
  assert.match((await new Browser().get(back)).text, /another browser/, "someone else's answer");
  const form = await v.get(back);
  assert.match(form.text, /Almost done/);
  assert.match((await v.get(back)).text, /Login failed|took too long/, "an answer works once");
  assert.equal((await v.post("/login/with/finish", { username: "Ben", email: "new@x.example" })).status, 422, "the name is taken");
  assert.equal((await v.post("/login/with/finish", { username: "Newbie", email: "new@x.example" })).location, "/new");
  const u = user("Newbie"); assert.equal(u.no_password, 1); assert.equal(u.email_verified_at, null);
  const w = new Browser(), r = await w.get(await consent(b.Ben, await begin(w)));
  assert.equal(r.location, "/new"); assert.match((await w.get("/account")).text, /Choose a password/);
  // Without a password, sensitive things need a fresh login, and the only way in can't be cut off
  assert.match((await w.post(`/account/services/${service}/disconnect`)).location, /security/); assert.equal(O.identitiesOf(u.id).length, 1);
  db.run("UPDATE sessions SET created_at = 1 WHERE user_id = ?", u.id);
  assert.equal((await w.post("/account/password", { password: PW })).status, 422);
  db.run("UPDATE sessions SET created_at = ? WHERE user_id = ?", Date.now(), u.id);
  assert.equal((await w.post("/account/password", { password: PW })).status, 303); assert.equal(user("Newbie").no_password, 0);
  await w.post(`/account/services/${service}/disconnect`); assert.equal(O.identitiesOf(u.id).length, 0);
  saveSettings({ registration: "0" });
  const x = new Browser(); assert.equal((await x.get(await consent(b.Ben, await begin(x)))).status, 403);
  saveSettings({ registration: "1" });
  const no = new Browser(); assert.match((await no.get(await consent(b.Mod, await begin(no), "no"))).text, /Not logged in/);
});
test("Connecting an account needs the password, and two-factor login still counts", async () => {
  assert.equal((await b.Anna.post(`/account/services/${service}/connect`, { current: "wrong password" })).status, 303);
  const page = await b.Anna.post(`/account/services/${service}/connect`, { current: PW });
  assert.equal((await b.Anna.get(await consent(b.Mod, target(page.text)))).location, "/account/security");
  assert.equal(O.identitiesOf(id("Anna")).length, 1);
  db.run("UPDATE users SET totp_at = 1, totp_secret = 'AAAA' WHERE username = 'Anna'");
  const v = new Browser(), u = new URL((await v.get(`/login/with/${service}`)).location);
  assert.match((await v.get(await consent(b.Mod, u.pathname + u.search))).location, /^\/login\/code/); assert.equal(v.jar.has("sid"), false);
  db.run("UPDATE users SET totp_at = NULL WHERE username = 'Anna'");
});
test("This forum as a login for other sites", async () => {
  const redirect = `${config.siteUrl}/login/with/1/done`, verifier = "v".repeat(50), challenge = createHash("sha256").update(verifier).digest("base64url");
  const ask = (x: Record<string, string>) => "/oauth/authorize?" + new URLSearchParams({ client_id: client.id, redirect_uri: redirect, response_type: "code", scope: "openid profile", state: "s", nonce: "n", ...x });
  assert.equal((await b.Mod.get(ask({ redirect_uri: "https://evil.example/" }))).status, 400);
  assert.match((await guest.get(ask({}))).location, /^\/login\?next=/);
  assert.match(target((await b.Mod.get(ask({ response_type: "token" }))).text), /error=unsupported/);
  const codeFor = async (x = {}) => new URL("http://x" + await consent(b.Mod, ask({ code_challenge: challenge, code_challenge_method: "S256", ...x }))).searchParams.get("code")!;
  const token = (x: Record<string, string>) => new Browser().send("POST", "/oauth/token", Buffer.from(new URLSearchParams({ grant_type: "authorization_code", redirect_uri: redirect, client_id: client.id, client_secret: client.secret, code_verifier: verifier, ...x }).toString()));
  let code = await codeFor(); assert.equal((await token({ code, client_secret: "no" })).status, 401);
  assert.equal((await token({ code, code_verifier: "x" })).status, 400); assert.equal((await token({ code })).status, 400, "a code works once, even after a mistake");
  code = await codeFor(); const r = JSON.parse((await token({ code })).text), claims = O.readToken(r.id_token, O.publicKeys().keys);
  assert.deepEqual([claims.iss, claims.aud, claims.nonce, claims.sub, claims.name, claims.email], [config.siteUrl, client.id, "n", String(id("Mod")), "Mod", undefined]);
  const [h, , s] = r.id_token.split("."); assert.throws(() => O.readToken(`${h}.${b64(JSON.stringify({ ...claims, sub: "1" }))}.${s}`, O.publicKeys().keys));
  assert.throws(() => O.readToken(`${b64('{"alg":"none"}')}.${r.id_token.split(".")[1]}.`, O.publicKeys().keys));
  const info = () => new Browser().send("GET", "/oauth/userinfo", undefined, { authorization: `Bearer ${r.access_token}` });
  assert.equal(JSON.parse((await info()).text).name, "Mod");
  assert.equal((await call("GET", "/me", r.access_token)).status, 401, "it is no API key");
  await b.Mod.post(`/account/sites/${client.id}/remove`); assert.equal((await info()).status, 401);
  assert.equal(target((await b.Mod.get(ask({ prompt: "none" }))).text).includes("consent_required"), true);
  const app = O.addClient("App", [redirect], false);
  assert.match(target((await b.Mod.get(ask({ client_id: app.id }))).text), /invalid_request/, "without a secret, PKCE is a must");
  assert.equal(O.goodRedirect("http://example.org/x"), false); assert.equal(O.goodRedirect("javascript:alert(1)"), false);
});
test("Export and deletion include keys, passkeys and connections", async () => {
  await keyOf(b.Anna, []);
  const x = exportUser(user("Anna")) as any;
  assert.equal(x.logins_with_other_accounts[0].service, "Itself"); assert.ok(x.api_keys.length);
  const who = user("Anna"); await deleteUser(who, false);
  for (const t of ["api_keys", "identities", "passkeys", "client_grants"]) assert.equal(db.value(`SELECT COUNT(*) FROM ${t} WHERE user_id = ?`, who.id), 0, t);
});
