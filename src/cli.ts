/** The command line for administrators. Usage: npm run denofy -- <command> */
import "./cli-update.ts";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { checkName, checkPassword, createUser, nameKey, needsSetup, setPassword } from "./auth.ts";
import { backup } from "./backup.ts";
import { VERSION } from "./config.ts";
import { db, type Row } from "./db.ts";
import { render, logAction, searchable } from "./forum.ts";
import { newFolder } from "./own-folder.ts";
import { rename } from "./names.ts";
import { isLastAdmin } from "./privacy.ts";
import { settings, saveSettings } from "./settings.ts";
import { disable } from "./twofactor.ts";
import { DAY, fmt, fullDate } from "./util.ts";

class Wrong extends Error {}
type Options = Record<string, string | boolean | undefined>;
interface Command { usage: string; text: string; options?: Record<string, { type: "string" | "boolean" }>; run: (args: string[], o: Options) => unknown }

const out = (s = "") => console.log(s);
function table(head: string[], rows: unknown[][]) {
  if (!rows.length) return out("Nothing found.");
  const all = [head, ...rows].map((r) => r.map((x) => String(x ?? "").replace(/[\p{Cc}]+/gu, " "))), wide = head.map((_, i) => Math.max(...all.map((r) => r[i].length)));
  for (const r of all) out(r.map((x, i) => x.padEnd(wide[i])).join("  ").trimEnd());
}
function member(name = ""): Row {
  const u = db.get("SELECT * FROM users WHERE (username_key = ? OR email = ?) AND deleted_at IS NULL", nameKey(name), name.toLowerCase());
  if (!u) throw new Wrong(name ? `There is no member called “${name}”.` : "Say which member: their name or email address.");
  return u;
}
/** Passwords never belong in the command itself, where the history keeps them. */
async function secret(question: string): Promise<string> {
  if (!process.stdin.isTTY) { let s = ""; for await (const part of process.stdin) s += part; return s.replace(/\r?\n$/, ""); }
  const line = createInterface({ input: process.stdin, output: process.stdout });
  const write = (line as any)._writeToOutput;
  const asked = line.question(`${question}: `);
  (line as any)._writeToOutput = () => {}; // nothing appears while typing
  try { return await asked; } finally { (line as any)._writeToOutput = write; line.close(); out(); }
}
async function sure(question: string, o: Options) {
  if (o.yes) return;
  if (!process.stdin.isTTY) throw new Wrong(`${question} Add --yes to confirm.`);
  const line = createInterface({ input: process.stdin, output: process.stdout }), answer = await line.question(`${question} [y/N] `);
  line.close();
  if (!/^y(es)?$/i.test(answer.trim())) throw new Wrong("Cancelled.");
}
const note = (action: string, target: string, link = "") => { const id = db.value("SELECT id FROM users WHERE group_id IN (SELECT id FROM groups WHERE is_admin = 1) AND deleted_at IS NULL ORDER BY id LIMIT 1"); if (id) logAction(id, `${action} (command line)`, target, link); };
const YES = { yes: { type: "boolean" } } as const;
/** Values that belong to nobody but the forum itself. */
const HIDDEN = /key|secret|token/i;

const commands: Record<string, Command> = {
  status: { usage: "status", text: "Numbers about this forum", run() {
    const n = (sql: string) => fmt(db.value(sql));
    out(`Denofy ${VERSION}`);
    table(["What", "How many"], [["Members", n("SELECT COUNT(*) FROM users WHERE deleted_at IS NULL")], ["  seen in the last 30 days", n(`SELECT COUNT(*) FROM users WHERE last_seen_at > ${Date.now() - 30 * DAY}`)], ["Topics", n("SELECT COUNT(*) FROM topics WHERE deleted_at IS NULL")], ["Posts", n("SELECT COUNT(*) FROM posts WHERE deleted_at IS NULL")],
      ["Files", n("SELECT COUNT(*) FROM files")], ["Megabytes of files", n("SELECT COALESCE(SUM(size), 0) / 1048576 FROM files")], ["Open reports", n("SELECT COUNT(*) FROM reports WHERE handled_at IS NULL")], ["Emails waiting", n("SELECT COUNT(*) FROM mail_queue")], ["Database version", n("PRAGMA user_version")]]);
    out(`Maintenance mode is ${settings().maintenance === "1" ? "on" : "off"}.`);
  } },
  members: { usage: "members [search] [--group name]", text: "List members", options: { group: { type: "string" } }, run([q = ""], o) {
    table(["Id", "Name", "Email", "Group", "Posts", "Last seen", ""], db.all(`SELECT u.*, g.name group_name FROM users u JOIN groups g ON g.id = u.group_id WHERE u.deleted_at IS NULL AND (instr(u.username_key, ?1) OR instr(u.email, ?1)) AND (?2 = '' OR g.name = ?2 COLLATE NOCASE) ORDER BY u.id LIMIT 200`, nameKey(q), String(o.group ?? ""))
      .map((u) => [u.id, u.username, u.email, u.group_name, u.post_count, fullDate(u.last_seen_at), u.banned_at ? "banned" : ""]));
  } },
  "member:add": { usage: "member:add <name> <email> [--group name]", text: "Create an account. Asks for the password. The first one administers the forum", options: { group: { type: "string" } }, async run([name, email], o) {
    if (!name || !email) throw new Wrong("Name and email address are needed.");
    const first = needsSetup(), g = o.group && !first ? group(String(o.group)) : undefined, { id, error } = await createUser(name, email, await secret("Password"), first);
    if (!id) throw new Wrong(error!);
    db.run("UPDATE users SET email_verified_at = ? WHERE id = ?", Date.now(), id);
    if (g) db.run("UPDATE users SET group_id = ? WHERE id = ?", g.id, id);
    if (first) { saveSettings({ guide: "open" }); return out(`Created ${name}, who administers the forum.`); }
    note("Member created", name, `/member/${id}`); out(`Created ${name}${g ? ` in the group ${g.name}` : ""}.`);
  } },
  "member:rename": { usage: "member:rename <name> <new name>", text: "Give a member another name", run([name, to = ""]) {
    const u = member(name), error = checkName(to, u.id) || (to === u.username ? "That is already the name." : "");
    if (error) throw new Wrong(error);
    rename(u, to, db.value("SELECT u.id FROM users u JOIN groups g ON g.id = u.group_id WHERE g.is_admin = 1 AND u.deleted_at IS NULL ORDER BY u.id LIMIT 1") ?? u.id); out(`${u.username} is now called ${to}.`);
  } },
  "member:password": { usage: "member:password <name>", text: "Set a new password. Logs out all devices", async run([name]) {
    const u = member(name), p = await secret(`New password for ${u.username}`), error = checkPassword(p);
    if (error) throw new Wrong(error);
    await setPassword(u.id, p);
    db.run("DELETE FROM sessions WHERE user_id = ?", u.id);
    note("Password set", u.username, `/member/${u.id}`); out(`${u.username} has a new password.`);
  } },
  "member:group": { usage: "member:group <name> <group>", text: "Move a member to another main group", run([name, to]) {
    const u = member(name), g = group(to);
    if (!g.is_admin && isLastAdmin(u)) throw new Wrong(`${u.username} is the only administrator. Make somebody else one first.`);
    db.run("UPDATE users SET group_id = ? WHERE id = ?", g.id, u.id);
    note("Group changed", `${u.username}: ${g.name}`, `/member/${u.id}`); out(`${u.username} is now in the group ${g.name}.`);
  } },
  "member:logout": { usage: "member:logout <name>", text: "Log a member out everywhere and delete their API keys", run([name]) {
    const u = member(name);
    for (const t of ["sessions", "api_keys", "client_tokens"]) db.run(`DELETE FROM ${t} WHERE user_id = ?`, u.id);
    note("Logged out everywhere", u.username, `/member/${u.id}`); out(`${u.username} is logged out everywhere.`);
  } },
  "member:reset-2fa": { usage: "member:reset-2fa <name>", text: "Turn off two-factor login for somebody who lost their device", run([name]) {
    const u = member(name);
    if (!u.totp_at) return out(`${u.username} doesn't use two-factor login.`);
    disable(u); note("Two-factor login turned off", u.username, `/member/${u.id}`); out(`${u.username} can log in with just their password now.`);
  } },
  "member:unban": { usage: "member:unban <name>", text: "Lift a ban, for example if you locked yourself out", async run([name]) {
    const u = member(name), { unban } = await import("./moderation.ts");
    if (!u.banned_at) return out(`${u.username} isn't banned.`);
    unban(u, u.id); out(`${u.username} can log in again.`);
  } },
  settings: { usage: "settings [name] [value]", text: "Show all settings, one of them, or change one", run([name, value]) {
    const s = settings() as Record<string, string>;
    if (!name) return table(["Name", "Value"], Object.entries(s).filter(([k]) => !HIDDEN.test(k)).map(([k, v]) => [k, v.length > 80 ? `${v.slice(0, 80)}…` : v]));
    if (!Object.hasOwn(s, name) || HIDDEN.test(name)) throw new Wrong(`There is no setting called “${name}”.`);
    if (value === undefined) return out(s[name]);
    saveSettings({ [name]: value }); note("Setting changed", name); out(`${name} is now “${value}”.`);
  } },
  maintenance: { usage: "maintenance on|off [text]", text: "Close the forum for everybody but administrators", run([to, text]) {
    if (to !== "on" && to !== "off") throw new Wrong("Say on or off.");
    saveSettings({ maintenance: to === "on" ? "1" : "0", ...(text ? { maintenanceText: text } : {}) }); note(`Maintenance mode ${to}`, ""); out(`Maintenance mode is ${to}.`);
  } },
  update: { usage: "update", text: "Install the newest version, or say how", run() { /* cli-update.ts, before the database is opened */ } },
  backup: { usage: "backup", text: "Make a backup now, also while the forum is running", async run() { out(`Saved and checked: ${await backup("manual")}`); } },
  check: { usage: "check", text: "Look for damage in the database", run() {
    const bad = db.all("PRAGMA integrity_check").map((r) => String(Object.values(r)[0])).filter((x) => x !== "ok"), lost = db.all("PRAGMA foreign_key_check");
    if (bad.length || lost.length) { for (const x of bad) out(x); if (lost.length) out(`${lost.length} rows point to something that doesn't exist.`); throw new Wrong("The database is damaged. Restore a backup: npm run restore"); }
    out("The database is fine.");
  } },
  rebuild: { usage: "rebuild [counters|search|posts]", text: "Calculate counters, the search index or the look of all posts again", async run([what]) {
    if (what && !["counters", "search", "posts"].includes(what)) throw new Wrong("Possible are counters, search and posts. Without one of them, everything is rebuilt.");
    if (!what || what === "posts") {
      const last = db.value("SELECT COALESCE(MAX(id), 0) FROM posts");
      for (let id = 0; id < last; id += 500) db.tx(() => { for (const p of db.all("SELECT id, body FROM posts WHERE id > ? AND id <= ?", id, id + 500)) db.run("UPDATE posts SET html = ? WHERE id = ?", render(p.body).html, p.id); });
      out("Posts: done");
    }
    if (!what || what === "search") {
      db.tx(() => {
        db.run("DELETE FROM posts_fts");
        for (let id = 0, rows: Row[]; (rows = db.all("SELECT p.id, p.body, p.topic_id, t.first_post_id, CASE WHEN t.first_post_id = p.id THEN t.title ELSE '' END title FROM posts p JOIN topics t ON t.id = p.topic_id WHERE p.id > ? ORDER BY p.id LIMIT 1000", id)).length; id = rows.at(-1)!.id)
          for (const p of rows) db.run("INSERT INTO posts_fts (rowid, title, body) VALUES (?, ?, ?)", p.id, p.title, searchable(p, { id: p.topic_id, first_post_id: p.first_post_id }, p.body));
      });
      out("Search: done");
    }
    if (!what || what === "counters") { (await import("./import/run.ts")).recount(); out("Counters: done"); }
  } },
  language: { usage: "language <code> [name]", text: "Create or update a translation, see docs/TRANSLATING.md", async run([code = "", title]) {
    if (!/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(code) || code === "en") throw new Wrong("Give a language code, for example: language fr \"Français\"");
    const { prepare, review } = await import("./texts.ts");
    const file = prepare(code, title);
    const { missing, broken } = review(code);
    out(`${file}: ${missing.length ? `${fmt(missing.length)} texts are still missing.` : "complete."}`);
    for (const t of broken) out(`Placeholders don't match: ${t}`);
  } },
  extensions: { usage: "extensions", text: "List all extensions", async run() {
    const { listExtensions } = await import("./extension.ts");
    table(["Folder", "Name", "Version", "", ""], listExtensions().map((x) => [x.id, x.name, x.version, x.enabled ? "on" : "off", x.error]));
  } },
  extension: { usage: "extension <folder> on|off", text: "Switch an extension on or off with the next start of the forum", async run([id = "", to]) {
    const { exists, remember } = await import("./extension.ts");
    if (to !== "on" && to !== "off") throw new Wrong("Say on or off.");
    if (to === "on" && !exists(id)) throw new Wrong(`There is no extension “${id}”.`);
    remember(id, to === "on"); note(`Extension ${to}`, id); out(`${id} is ${to} once the forum is restarted. Without a restart, use Admin, Extensions.`);
  } },
  "extension:new": { usage: "extension:new <folder>", text: "Create an extension to start from, see docs/EXTENSIONS.md", run([id = ""]) {
    if (!/^[a-z][a-z0-9-]*$/.test(id)) throw new Wrong("Use small letters, digits and hyphens, for example: extension:new my-extension");
    const to = newFolder("extensions", id);
    if (existsSync(to)) throw new Wrong(`${to} already exists.`);
    mkdirSync(to, { recursive: true });
    writeFileSync(join(to, "extension.json"), JSON.stringify({ denofy: 1, name: id, description: "", version: "0.1.0", author: "" }, null, 2) + "\n");
    writeFileSync(join(to, "index.ts"), 'import { html, type Extension } from "../../src/extension.ts";\n\nexport default {\n  setup(api) {\n    api.settings([{ name: "text", label: "Text", value: "Hello!" }]);\n    api.block("home.top", () => html`<p class="note">${api.option("text")}</p>`);\n  },\n} satisfies Extension;\n');
    out(`Created ${to}. Switch it on under Admin, Extensions.`);
  } },
  theme: { usage: "theme [name]", text: "List all themes, or choose one", async run([id]) {
    const { hasTheme, themes } = await import("./themes.ts");
    if (!id) return table(["Folder", "Name", "Version", ""], themes().map((x) => [x.id, x.theme.name, x.theme.version, x.id === settings().theme ? "in use" : ""]));
    if (!hasTheme(id)) throw new Wrong(`There is no theme “${id}”.`);
    saveSettings({ theme: id }); note("Theme changed", id); out(`The forum uses ${id} now.`);
  } },
  "theme:new": { usage: "theme:new <folder> [name]", text: "Copy a theme, or the one in use, to a new folder, see docs/THEMES.md", async run([id = "", from = settings().theme]) {
    const { hasTheme, theme } = await import("./themes.ts");
    if (!/^[a-z][a-z0-9-]*$/.test(id)) throw new Wrong("Use small letters, digits and hyphens, for example: theme:new my-theme");
    if (!hasTheme(from)) throw new Wrong(`There is no theme “${from}”.`);
    const to = newFolder("themes", id), { css, ...t } = theme(from);
    if (existsSync(to)) throw new Wrong(`${to} already exists.`);
    mkdirSync(to, { recursive: true });
    writeFileSync(join(to, "theme.json"), JSON.stringify({ denofy: 1, ...t, name: id, description: "", author: "", version: "0.1.0" }, null, 2) + "\n");
    writeFileSync(join(to, "theme.css"), css || "/* Changes after public/style.css. Prefer the colours in theme.json. */\n");
    out(`Created ${to}. Try it under Admin, Themes. Reload that page after every change.`);
  } },
  keys: { usage: "keys", text: "List all API keys", run() {
    table(["Id", "Member", "Name", "Rights", "Last used"], db.all("SELECT k.*, u.username FROM api_keys k JOIN users u ON u.id = k.user_id ORDER BY k.id").map((k) => [k.id, k.username, k.name, k.scopes, k.used_at ? fullDate(k.used_at) : "never"]));
  } },
  import: { usage: "import <phpbb|mybb|flarum|discourse|xenforo> <dump.sql[.gz]> [--files folder] [--url old address] [--open]", text: "Bring another forum here, see docs/IMPORT.md", options: { files: { type: "string" }, url: { type: "string" }, open: { type: "boolean" }, ...YES }, async run([kind, file], o) {
    const { importForum } = await import("./import/run.ts"), { sources } = await import("./import/sources.ts");
    if (!kind || !Object.hasOwn(sources, kind)) throw new Wrong(`Say which software the forum comes from: ${Object.keys(sources).join(", ")}.`);
    if (!file || !existsSync(file)) throw new Wrong(file ? `The file ${file} doesn't exist.` : "Say which file contains the database.");
    if (o.files && !existsSync(String(o.files))) throw new Wrong(`The folder ${o.files} doesn't exist.`);
    await sure(`Import ${sources[kind].title} from ${file}? Stop the forum before, or members can't write in the meantime.`, o);
    try { out(`Backup: ${await backup("before-import")}`); } catch (e) { await sure(`There is no backup: ${(e as Error).message} Go on without one?`, o); }
    const r = await importForum({ kind, file, folder: o.files ? String(o.files) : undefined, url: o.url ? String(o.url) : undefined, open: !!o.open, log: out });
    out(); table(["Imported", ""], [["Members", fmt(r.members)], ["Matched with accounts here by email", fmt(r.matched)], ["Forums", fmt(r.forums)], ["Topics", fmt(r.topics)], ["Posts", fmt(r.posts)], ["Likes", fmt(r.likes)], ["Files", fmt(r.files)]]);
    if (r.renamed.length) { out(`\n${fmt(r.renamed.length)} names had to change. These members can log in with their email address:`); for (const [a, b] of r.renamed.slice(0, 50)) out(`  ${a.replace(/\p{Cc}/gu, " ")} → ${b}`); if (r.renamed.length > 50) out("  …"); }
    if (r.noPassword) out(`\n${fmt(r.noPassword)} members need a new password, because the old one can't be read. “Forgotten password” helps them.`);
    if (r.noEmail) out(`${fmt(r.noEmail)} members have no valid email address. Set a password for them if they ask: npm run denofy -- member:password <name>`);
    if (r.filesMissing) out(`${fmt(r.filesMissing)} files weren't in the folder.`);
    if (r.filesRefused) out(`${fmt(r.filesRefused)} files weren't taken, because their type isn't allowed under Admin, Settings.`);
    if (r.failed) out(`${fmt(r.failed)} posts couldn't be converted and are empty.`);
    if (!o.open) out("\nOnly the team can see the new forums. Look at them, then give the other groups access under Admin, Forums.");
    if (!o.files && sources[kind].folder) out(`Without --files, attachments stay behind. They are in the folder ${sources[kind].folder}.`);
  } },
};
function group(name = ""): Row {
  const g = db.get("SELECT * FROM groups WHERE id > 1 AND name = ? COLLATE NOCASE", name);
  if (!g) throw new Wrong(`There is no group called “${name}”. Possible are ${db.all("SELECT name FROM groups WHERE id > 1").map((x) => x.name).join(", ")}.`);
  return g;
}

const [name, ...rest] = process.argv.slice(2);
if (!name || ["help", "--help", "-h"].includes(name)) {
  out("Usage: npm run denofy -- <command>\n");
  for (const c of Object.values(commands)) out(`  ${c.usage}\n      ${c.text}`);
  out("\nRestoring a backup has its own command, because the forum has to be stopped: npm run restore");
} else {
  try {
    const c = Object.hasOwn(commands, name) ? commands[name] : undefined;
    if (!c) throw new Wrong(`There is no command “${name}”. Without a command, you get a list.`);
    let given;
    try { given = parseArgs({ args: rest, options: c.options ?? {}, allowPositionals: true }); } catch (e) { throw new Wrong(`${(e as Error).message}\nUsage: npm run denofy -- ${c.usage}`); }
    await c.run(given.positionals, given.values);
  } catch (e) {
    console.error(e instanceof Wrong ? e.message : e);
    process.exitCode = 1;
  }
}
db.close();
