/** Started by update.test.ts with an old database: updates it, opens pages and prints what it saw. */
import { Browser, listen } from "./browser.ts";

const { server } = await import("../src/app.ts");
const { db } = await import("../src/db.ts");
await listen(server);
const boss = new Browser(), anna = new Browser(), guest = new Browser(), pages: Record<string, number> = {};
const login = async (b: Browser, name: string) => (await b.post("/login", { name, password: "a-long-test-password" })).status;
const logins = [await login(boss, "Boss"), await login(anna, "Anna")];
const see = async (who: string, b: Browser, list: string[]) => { for (const p of list) pages[`${who} ${p}`] = (await b.get(p)).status; };
await see("guest", guest, ["/", "/forum/2", "/topic/1", "/new", "/members", "/member/2", "/search?q=hammer", "/feed", "/api/v1/topics/1"]);
await see("anna", anna, ["/", "/topic/1", "/messages", "/messages/1", "/notifications", "/account", "/account/data", "/new-topic?forum=2"]);
await see("boss", boss, ["/mod", "/admin", "/admin/stats", "/admin/home", "/admin/themes", "/admin/style", "/admin/forums", "/admin/forums/2", "/admin/members", "/admin/groups", "/admin/labels", "/admin/fields", "/admin/badges", "/admin/warnings", "/admin/rules", "/admin/announcements", "/admin/pages", "/admin/logins", "/admin/webhooks", "/admin/extensions", "/admin/system"]);
const reply = await anna.post("/topic/1/reply", { body: "A reply **after** the update" });
const topic = await guest.get("/topic/1"), hidden = await guest.get("/forum/3");
console.log(JSON.stringify({
  logins, pages, reply: reply.status, hidden: hidden.status,
  shows: ["Which hammer?", "The small one", "A reply <strong>after</strong> the update", "Guide", "Which one?"].filter((t) => !topic.text.includes(t)),
  found: (await guest.get("/search?q=small")).text.includes("Which hammer?"),
  errors: db.all("SELECT place, message FROM errors WHERE place <> 'Old error'"),
}));
server.close(); server.closeAllConnections(); db.close();
process.exit(0);
