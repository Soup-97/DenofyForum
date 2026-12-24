/** Before the administration opens, it asks for the password again: a forgotten open browser shall not be enough. */
import { confirmAdmin, confirmed, endSession } from "../auth.ts";
import { Form, get, onUnconfirmed, post, safePath, type Ctx, type Res } from "../http.ts";
import { html, type Raw } from "../html.ts";
import { tr } from "../i18n.ts";
import { passkeysOf } from "../passkeys.ts";
import { layout, problem } from "../views/layout.ts";
import { passkeyButton } from "./connect.ts";
import { reauth, reauthFields } from "./reauth.ts";

/** A form that was sent when the time had run out. It goes along and is sent again afterwards. */
interface Waiting { to: string; body: string }
const LIMIT = 400_000;

function page(c: Ctx, next: string, waiting?: Waiting, error = "", lost = false): Raw {
  const u = c.user!, keep = waiting && html`<input type="hidden" name="to" value="${waiting.to}"><input type="hidden" name="body" value="${waiting.body}">`;
  return layout(c, { title: tr("Confirm that it's you"), narrow: true, body: html`<h1 class="gap">Confirm that it's you</h1>${problem(error)}
    <p>The administration asks again, so that nobody else can use it from a browser you left open. It stays open as long as you work in it, and closes after an hour without activity.</p>
    ${waiting && !u.no_password ? html`<p class="note">What you just sent isn't lost. You can save it in the next step.</p>` : (waiting || lost) && html`<p class="note bad">What you just sent wasn't saved. Please send it again afterwards.</p>`}
    ${u.no_password
      ? html`<form method="post" action="/admin/confirm/again" class="panel form"><input type="hidden" name="next" value="${next}"><p>You have no password here. Log in again the way you always do, then the administration opens.</p><button class="btn">Log out and in again</button></form>`
      : html`<form method="post" action="/admin/confirm" class="panel form"><input type="hidden" name="next" value="${next}">${keep}${reauthFields(u, "f")}<button class="btn">Continue</button></form>`}
    ${passkeysOf(u.id).length > 0 && !waiting && passkeyButton(next)}
    <p><a href="/">Back to the forum</a></p>` });
}
const target = (s: string) => { const to = safePath(s); return to === "/" || to.startsWith("/admin/confirm") ? "/admin" : to; };

onUnconfirmed(async (c): Promise<Res> => {
  if (c.req.headers.accept?.includes("application/json")) return c.json({ error: tr("Confirm first that it's you: load this page again.") }, 403);
  const from = c.path + c.url.search;
  if (c.req.method !== "POST") return c.redirect(`/admin/confirm?next=${encodeURIComponent(from)}`);
  const isForm = !/multipart|octet-stream|json/.test(String(c.req.headers["content-type"] ?? "")), body = isForm ? (await c.raw(LIMIT)).toString("utf8") : "";
  return c.html(page(c, "/admin", isForm ? { to: from, body } : undefined, "", !isForm), 403);
});

get("/admin/confirm", (c) => {
  const u = c.needArea(), next = target(c.q("next"));
  return confirmed(u, c.cookie("sid")) ? c.redirect(next) : c.html(page(c, next));
});
post("/admin/confirm", async (c) => {
  const u = c.needArea(), f = new Form((await c.raw(4 * LIMIT)).toString("utf8")), next = target(f.str("next", 4000)); // what waits is encoded twice
  const waiting = f.has("to") ? { to: safePath(f.str("to", 4000)), body: f.secret("body") } : undefined;
  const error = await reauth(u, f);
  if (error) return c.html(page(c, next, waiting, error), 422);
  confirmAdmin(c.cookie("sid"));
  if (!waiting) return c.redirect(next);
  return c.html(layout(c, { title: tr("Thank you"), narrow: true, body: html`<h1 class="gap">Thank you</h1><p>One more click, and what you sent before is on its way.</p>
    <form method="post" action="${waiting.to}" class="panel form">${[...new URLSearchParams(waiting.body)].map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}
    <div class="row"><button class="btn">Send it now</button><a class="btn quiet" href="/admin">Discard it</a></div></form>` }));
});
post("/admin/confirm/again", async (c) => {
  c.needArea();
  const next = target((await c.form()).str("next", 4000));
  endSession(c.cookie("sid"));
  c.setCookie("sid", "", 0);
  return c.redirect(`/login?next=${encodeURIComponent(next)}`);
});
