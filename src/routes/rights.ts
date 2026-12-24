/** Administration: finer rights, limited administrators, copying and explaining permissions. */
import { ADMIN, FINE, GUEST, MEMBER, defaultRights, isFine, type Fine, type Right } from "../access.ts";
import { AREAS, isArea, type Area } from "../admin-menu.ts";
import * as AR from "../admin-rights.ts";
import { db, type Row } from "../db.ts";
import { explain } from "../explain.ts";
import { logAction, lookupUser } from "../forum.ts";
import { forbidden, get, HttpError, notFound, post, type Ctx, type Form } from "../http.ts";
import { html, raw, type Raw } from "../html.ts";
import { tr } from "../i18n.ts";
import { duration } from "../posting.ts";
import { plural } from "../util.ts";
import { adminPage } from "../views/admin.ts";
import { field, problem, select } from "../views/layout.ts";
import { forumOf } from "./admin.ts";

export const RIGHTS: Record<Right, string> = { view: "Read", topic: "Start topics", reply: "Reply", moderate: "Moderate" };
const TIMES = [0, 5, 15, 60, 1440, 10080, 43200];
const time = (n: number) => n === 0 ? tr("Always") : n % 1440 === 0 ? plural(n / 1440, "day", "days") : duration(n);
const yesNo = (v: number | undefined) => v ? tr("Yes") : tr("No");

/* ---------- Reading the form ---------- */

/** What was chosen for one group and place. `undefined` = nothing of its own. Refuses what a limited administrator can't give. */
function readFine(c: Ctx, f: Form, groupId: number, nodeId: number, prefix = ""): [Fine | "minutes", number | undefined][] {
  const before = AR.fineOf(groupId, nodeId), out: [Fine | "minutes", number | undefined][] = [];
  for (const name of [...AR.fineNames(nodeId > 0), "minutes" as const]) {
    if (!f.has(prefix + name)) continue;
    const given = f.str(prefix + name), value = given === "" || !Number.isFinite(Number(given)) ? undefined : name === "minutes" ? Math.min(Math.max(0, Math.trunc(Number(given))), 525600) : Number(given) ? 1 : 0;
    if (value === before[name]) continue;
    const fine = name === "minutes" ? c.access.isAdmin || !AR.longer(value ?? AR.fineOf(groupId).minutes ?? AR.editMinutes(), c.access.minutes(nodeId)) : value === 0 || AR.mayGrantFine(c.access, name, nodeId);
    if (!fine) throw forbidden("You can't give others more than you have yourself. Ask a full administrator.");
    out.push([name, value]);
  }
  return out;
}
const describe = ([name, v]: [string, number | undefined]) => `${name === "minutes" ? "time for changes" : name}: ${v === undefined ? "standard" : name === "minutes" ? (v || "always") : v ? "yes" : "no"}`;

/* ---------- A group ---------- */

const groupOr404 = (c: Ctx): Row => { c.needAdmin(); const g = db.get("SELECT * FROM groups WHERE id = ?", c.id); if (!g || g.id === GUEST || g.id === ADMIN) throw notFound("The permissions of this group can't be changed."); return g; };
function groupPage(c: Ctx, g: Row, error = ""): Raw {
  const now = AR.fineOf(g.id), limited = g.id !== MEMBER, mine = AR.areasOf(g);
  return adminPage(c, tr`Permissions of ${tr(g.name)}`, html`<p><a href="/admin/groups">All groups</a></p>${problem(error)}
    <form method="post"><section class="panel form"><h2>What members of this group can do</h2>
      <p>This counts everywhere, except in forums that are set up differently. “Standard” means yes for people whose main group this is. For people who are in it additionally, only a “Yes” counts: it is added to what they already have.</p>
      <div class="pairs">${AR.fineNames(false).map((r) => select(tr(FINE[r]), r, [["", tr("Standard")], ["1", tr("Yes")], ["0", tr("No")]], now[r] ?? ""))}
      ${minutesSelect("minutes", now.minutes, tr`As in the settings (${time(AR.editMinutes())})`)}</div></section>
    ${limited && c.access.isAdmin && html`<section class="panel form"><h2>Administration</h2>
      <p>People whose main group this is become limited administrators: they can open the chosen areas and nothing else. They can't give anybody more than they have themselves, and can't touch full administrators.</p>
      <fieldset><legend>Areas</legend>${(Object.keys(AREAS) as Area[]).map((k) => html`<label class="check"><input type="checkbox" name="area" id="area-${k}" value="${k}"${mine.includes(k) && raw(" checked")}> <span><b>${tr(AREAS[k][0])}</b><br><small>${tr(AREAS[k][1])}</small></span></label>`)}</fieldset><input type="hidden" name="areas" value="1">
      <p class="hint">Logins, webhooks, extensions, backups and maintenance stay with full administrators, because they lead to everything else.</p></section>`}
    <button class="btn">Save permissions</button></form>`);
}
const minutesSelect = (name: string, now: number | undefined, standard: string) => select(tr("Own posts can be changed and deleted"), name, [["", standard], ...[...new Set([...TIMES, ...(now === undefined ? [] : [now])])].sort((a, b) => a - b).map((n): [number, string] => [n, n ? tr`For ${time(n)}` : tr("Always")])], now ?? "");
get("/admin/groups/:id/rights", (c) => c.html(groupPage(c, groupOr404(c))));
post("/admin/groups/:id/rights", async (c) => {
  const g = groupOr404(c), f = await c.form();
  AR.mustMayGive(c.access, g);
  const changes = readFine(c, f, g.id, 0), notes = changes.map(describe);
  let areas: string | undefined;
  if (f.has("areas") && g.id !== MEMBER) {
    if (!c.access.isAdmin) throw forbidden("Only full administrators decide who administers what.");
    areas = [...new Set(f.all("area").filter(isArea))].join(",");
    if (areas && !g.areas && !g.is_staff && (g.joining !== "closed" || db.get("SELECT 1 FROM user_groups WHERE group_id = ? LIMIT 1", g.id))) {
      return c.html(groupPage(c, g, "People can join this group or are in it additionally. Limited administrators need a group of their own that is only given as a main group."), 422);
    }
    if (areas !== g.areas) notes.push(`administration: ${areas || "none"}`); else areas = undefined;
  }
  db.tx(() => {
    for (const [name, value] of changes) AR.setFine(g.id, 0, name, value);
    if (areas !== undefined) db.run("UPDATE groups SET areas = ? WHERE id = ?", areas, g.id);
  });
  if (notes.length) logAction(c.user!.id, "Permissions of a group changed", `${g.name}: ${notes.join(", ")}`, `/admin/groups/${g.id}/rights`);
  return c.redirect(`/admin/groups/${g.id}/rights`, "Permissions saved.");
});

/* ---------- A forum ---------- */

const forumOr404 = (c: Ctx, id = c.id): Row => { const n = forumOf(c, id); if (n?.type !== "forum") throw notFound(); return n; };
get("/admin/forums/:id/rights", (c) => {
  c.needAdmin();
  const n = forumOr404(c);
  return c.html(adminPage(c, tr`Finer permissions: ${n.title}`, html`<p><a href="/admin/forums/${n.id}">Settings of this forum</a></p>
    <p>Only what should be different here. Everything else follows the permissions of the group.</p>
    <form method="post">${AR.fineGroups().map((g, i) => {
      const now = AR.fineOf(g.id, n.id), all = AR.fineOf(g.id), set = Object.keys(now).length;
      return html`<details class="panel fold"${(i === 0 || set > 0) && raw(" open")}><summary><b>${tr(g.name)}</b> <span class="hint">${set ? tr`${plural(set, "setting", "settings")} of its own` : tr("like everywhere")}</span></summary><div class="form pairs">
        ${AR.fineNames(true).map((r) => html`<div class="field"><label for="f-${g.id}-${r}">${tr(FINE[r])}</label><select id="f-${g.id}-${r}" name="${g.id}-${r}">${[["", all[r] === undefined ? tr("Like everywhere: standard") : tr`Like everywhere: ${yesNo(all[r])}`], ["1", tr("Yes")], ["0", tr("No")]].map(([v, l]) => html`<option value="${v}"${v === String(now[r] ?? "") && raw(" selected")}>${l}</option>`)}</select></div>`)}
        ${minutesSelect(`${g.id}-minutes`, now.minutes, tr`Like everywhere: ${time(all.minutes ?? AR.editMinutes())}`)}</div></details>`;
    })}<button class="btn">Save permissions</button></form>`));
});
post("/admin/forums/:id/rights", async (c) => {
  c.needAdmin();
  const n = forumOr404(c), f = await c.form(), all = AR.fineGroups().map((g) => ({ g, changes: readFine(c, f, g.id, n.id, `${g.id}-`) })).filter((x) => x.changes.length);
  db.tx(() => { for (const { g, changes } of all) for (const [name, value] of changes) AR.setFine(g.id, n.id, name, value); });
  if (all.length) logAction(c.user!.id, "Permissions in a forum changed", `${n.title}: ${all.map((x) => `${x.g.name} (${x.changes.map(describe).join(", ")})`).join("; ")}`.slice(0, 500), `/admin/forums/${n.id}/rights`);
  return c.redirect(`/admin/forums/${n.id}/rights`, "Permissions saved.");
});

/* ---------- Copying ---------- */

interface Change { group: Row; right: Right | Fine | "minutes"; before: number | undefined; after: number | undefined; refused: boolean }
/** What would change in one forum. The same list is shown and then carried out. */
function changesFor(c: Ctx, from: number, to: number): Change[] {
  const out: Change[] = [], stored = (node: number, g: Row): Row => db.get("SELECT * FROM permissions WHERE node_id = ? AND group_id = ?", node, g.id) ?? defaultRights(g);
  for (const group of db.all("SELECT * FROM groups WHERE is_admin = 0 ORDER BY id")) {
    const x = stored(from, group), y = stored(to, group), a = AR.fineOf(group.id, from), b = AR.fineOf(group.id, to);
    for (const r of Object.keys(RIGHTS) as Right[]) if (!!x[r] !== !!y[r]) out.push({ group, right: r, before: y[r] ? 1 : 0, after: x[r] ? 1 : 0, refused: !!x[r] && !AR.mayGrant(c.access, r, to) });
    for (const r of [...AR.fineNames(true), "minutes" as const]) if (a[r] !== b[r]) out.push({ group, right: r, before: b[r], after: a[r],
      refused: r === "minutes" ? !c.access.isAdmin && AR.longer(a[r] ?? AR.fineOf(group.id).minutes ?? AR.editMinutes(), c.access.minutes(to)) : a[r] !== 0 && !AR.mayGrantFine(c.access, r, to) });
  }
  return out;
}
const label = (r: Change["right"]) => r === "minutes" ? tr("Own posts can be changed and deleted") : isFine(r) ? tr(FINE[r]) : tr(RIGHTS[r]);
const shown = (r: Change["right"], v: number | undefined) => v === undefined ? tr("Like everywhere") : r === "minutes" ? time(v) : yesNo(v);
const forumList = (c: Ctx) => [...c.access.nodes.values()].filter((n) => n.type === "forum" && forumOf(c, n.id));
const path = (c: Ctx, n: Row): string => { const up = n.parent_id && c.access.nodes.get(n.parent_id); return up ? `${path(c, up)} / ${n.title}` : n.title; };
const chosen = (c: Ctx, from: number, to: number[]) => ({ source: forumList(c).find((n) => n.id === from), targets: forumList(c).filter((n) => to.includes(n.id) && n.id !== from) });

get("/admin/permissions/copy", (c) => {
  c.needAdmin();
  const all = forumList(c), { source, targets } = chosen(c, Number(c.q("from")) || 0, c.url.searchParams.getAll("to").map(Number)), asked = c.url.searchParams.has("to") || c.q("look") === "1";
  const plans = source ? targets.map((n) => ({ n, list: changesFor(c, source.id, n.id) })) : [], some = plans.some((p) => p.list.some((x) => !x.refused));
  return c.html(adminPage(c, tr("Copy permissions"), html`<p>Takes the whole table of permissions of one forum, including the finer ones, over to others. You see what changes before anything happens.</p>
    ${asked && !plans.length && problem("Choose a forum to copy from and at least one other to copy to.")}
    ${plans.length > 0 && html`<h2>What will change</h2>${plans.map(({ n, list }) => html`<section class="panel form"><h3>${path(c, n)}</h3>${list.length ? html`<div class="scroll"><table><thead><tr><th>Group</th><th>Permission</th><th>Now</th><th>Afterwards</th></tr></thead><tbody>${list.map((x) =>
        html`<tr><td>${tr(x.group.name)}</td><td>${label(x.right)}</td><td>${shown(x.right, x.before)}</td><td>${x.refused ? html`<span class="hint">Stays, because you don't have this permission yourself</span>` : html`<b>${shown(x.right, x.after)}</b>`}</td></tr>`)}</tbody></table></div>` : html`<p>Nothing, the permissions are the same already.</p>`}</section>`)}
      ${some && html`<form method="post" class="row"><input type="hidden" name="from" value="${source!.id}">${targets.map((n) => html`<input type="hidden" name="to" value="${n.id}">`)}<button class="btn">Copy now</button><a class="btn quiet" href="/admin/permissions/copy">Cancel</a></form>`}<h2>Choose differently</h2>`}
    ${all.length > 1 ? html`<form class="panel form" action="/admin/permissions/copy"><input type="hidden" name="look" value="1">${select(tr("Copy from"), "from", all.map((n): [number, string] => [n.id, path(c, n)]), source?.id ?? "")}
      <fieldset><legend>To these forums</legend>${all.map((n) => html`<label class="check"><input type="checkbox" name="to" id="to-${n.id}" value="${n.id}"${targets.includes(n) && raw(" checked")}> ${path(c, n)}</label>`)}</fieldset><button class="btn">Show what changes</button></form>` : html`<p class="empty panel">There is only one forum so far.</p>`}`));
});
post("/admin/permissions/copy", async (c) => {
  c.needAdmin();
  const f = await c.form(), { source, targets } = chosen(c, f.int("from"), f.ints("to"));
  if (!source || !targets.length) throw new HttpError(422, "Choose a forum to copy from and at least one other to copy to.");
  db.tx(() => {
    for (const n of targets) {
      const list = changesFor(c, source.id, n.id).filter((x) => !x.refused);
      for (const x of list) if (isFine(x.right) || x.right === "minutes") AR.setFine(x.group.id, n.id, x.right, x.after);
      for (const g of new Set(list.map((x) => x.group))) {
        const now: Row = { ...(db.get("SELECT * FROM permissions WHERE node_id = ? AND group_id = ?", n.id, g.id) ?? defaultRights(g)) };
        const basic = list.filter((x) => x.group === g && Object.hasOwn(RIGHTS, x.right));
        if (!basic.length) continue;
        for (const x of basic) now[x.right] = x.after;
        const on = (r: Right) => now[r] ? 1 : 0;
        db.run("INSERT INTO permissions (node_id, group_id, view, topic, reply, moderate) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (node_id, group_id) DO UPDATE SET view = excluded.view, topic = excluded.topic, reply = excluded.reply, moderate = excluded.moderate", n.id, g.id, on("view"), on("topic"), on("reply"), on("moderate"));
      }
    }
    logAction(c.user!.id, "Permissions copied", `${source.title} → ${targets.map((n) => n.title).join(", ")}`.slice(0, 500), `/admin/forums/${source.id}`);
  });
  return c.redirect("/admin/forums", tr`Permissions copied to ${plural(targets.length, "forum", "forums")}.`);
});

/* ---------- Explaining ---------- */

get("/admin/permissions", (c) => {
  c.needAdmin();
  const name = c.q("name").slice(0, 60), all = forumList(c), n = all.find((x) => x.id === Number(c.q("forum"))), right = c.q("right"), asked = c.url.searchParams.has("right");
  const u = name ? db.get("SELECT * FROM users WHERE id = ?", lookupUser(name)?.id ?? 0) : undefined, known = Object.hasOwn(RIGHTS, right) || isFine(right), general = right === "message";
  const error = !asked ? "" : name && !u ? tr`No member named ${name}.` : !known ? "Choose a permission." : !n && !general ? "Choose a forum." : "";
  const r = asked && !error ? explain(u ?? null, n?.id ?? 0, right as Right | Fine) : undefined, who = u?.username ?? tr("A guest");
  const what = known ? isFine(right) ? tr(FINE[right]) : tr(RIGHTS[right as Right]) : "";
  return c.html(adminPage(c, tr("Explain a permission"), html`<p>Choose a member, a forum and a permission. The answer comes from the same rules that decide in the forum.</p>${problem(error)}
    ${r && html`<section class="panel form answer ${r.yes ? "yes" : "no"}" role="status"><h2>${r.yes ? tr("Yes") : tr("No")}</h2><p><b>${who}</b> · ${what}${!general && html` · ${path(c, n!)}`}</p>
      <ul class="why">${r.why.map((x) => html`<li${x.yes !== undefined && raw(` class="${x.yes ? "good" : "bad"}"`)}>${x.yes !== undefined && html`<span class="sr">${x.yes ? tr("Yes") : tr("No")}: </span>`}<span>${x.text}</span></li>`)}</ul></section>`}
    <form class="panel form" action="/admin/permissions">${field({ label: tr("Name of the member"), name: "name", value: name, hint: tr("Leave it empty for a guest."), attrs: 'maxlength="60" autocomplete="off"' })}
      ${select(tr("Forum"), "forum", all.map((x): [number, string] => [x.id, path(c, x)]), n?.id ?? "")}
      ${select(tr("Permission"), "right", [...Object.entries(RIGHTS), ...Object.entries(FINE)].map(([k, l]): [string, string] => [k, tr(l)]), right || "topic")}
      <button class="btn">Explain</button></form>`));
});
