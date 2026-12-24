/** Pictures from other sites, and what administrators decide about them. */
import { tr } from "../i18n.ts";
import { get, HttpError, notFound, post, type Ctx, type Res } from "../http.ts";
import { esc, html, raw } from "../html.ts";
import { logAction } from "../forum.ts";
import * as P from "../pictures.ts";
import { saveSettings, settings } from "../settings.ts";
import { size as fileSize } from "../files.ts";
import { fmt, Limiter, MIN, plural } from "../util.ts";
import { select } from "../views/layout.ts";
import { adminPage } from "./admin.ts";

const HEAD = { "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox", "Cross-Origin-Resource-Policy": "same-origin", "Referrer-Policy": "no-referrer" };
/** Says in the place of the picture that there is none. */
function instead(url: string, status: number): Res {
  const host = URL.canParse(url) ? new URL(url).hostname : "", text = (y: number, size: number, s: string) => `<text x="200" y="${y}" font-size="${size}" text-anchor="middle">${esc(s)}</text>`;
  return { status, headers: { ...HEAD, "Content-Type": "image/svg+xml", "Cache-Control": status === 404 ? "private, max-age=300" : "no-store" },
    body: `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="110" viewBox="0 0 400 110" font-family="system-ui,sans-serif" fill="#777"><rect x="1" y="1" width="398" height="108" rx="8" fill="#7771" stroke="#7776"/>${text(52, 16, tr("This picture can't be shown"))}${text(76, 13, host.length > 45 ? host.slice(0, 44) + "…" : host)}</svg>` };
}
/** Only what isn't here yet counts. */
const fetches = new Limiter(300, 10 * MIN);
get("/picture/:signature/:address", async (c) => {
  const url = P.original(c.params.signature, c.params.address);
  if (!url) throw notFound();
  if (!P.isOn()) return { status: 302, headers: { Location: url, "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" }, body: "" };
  const etag = c.req.headers["if-none-match"];
  try {
    const p = await P.picture(url, () => !fetches.blocked(c.net) && (fetches.hit(c.net), true));
    if (!p) return instead(url, 404);
    const headers = { ...HEAD, "Content-Type": p.mime, "Cache-Control": "private, max-age=604800", ETag: `"${p.hash}"`, "Content-Disposition": "inline" };
    return etag === headers.ETag ? { status: 304, headers, body: "" } : { status: 200, headers, body: p.data };
  } catch (e) { if (e instanceof P.Busy) return instead(url, 503); throw e; }
});
/** For editors that show a picture before the text is sent. Members only. */
get("/picture", (c) => {
  c.need();
  const url = c.q("url");
  if (!/^https:\/\/[^\s"<>]{4,1000}$/.test(url) || !URL.canParse(url)) throw new HttpError(422, "That is not the address of a picture.");
  return { status: 302, headers: { Location: P.isOn() ? P.signed(url) : url, "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" }, body: "" };
});

const SIZES = [100, 250, 500, 1000, 2000, 5000, 10_000, 20_000];
get("/admin/pictures", (c: Ctx) => {
  c.needAdmin();
  const s = settings(), now = P.used();
  return c.html(adminPage(c, tr("Pictures"), html`<h2>Pictures from other sites</h2>
    <p>Members can show pictures in their posts that lie on other sites. Every reader's browser then loads them there, and the other site learns the IP address of everybody who opens the topic. Your forum can fetch these pictures once and show its own copy instead.</p>
    <form method="post" class="panel form">
      <label class="check"><input type="checkbox" name="on"${s.outsidePictures === "1" && raw(" checked")}> Show pictures from other sites through this server</label>
      ${select(tr("Space for the copies"), "size", SIZES.map((n) => [n, `${fmt(n)} MB`]), SIZES.includes(Number(s.pictureCache)) ? s.pictureCache : 500)}
      <small class="under">If it is full, the pictures nobody has looked at for the longest time go first. After 30 days without a visitor they go anyway.</small>
      <h3>What this means</h3><ul class="points"><li>Your server sends all these pictures itself. That needs more traffic, depending on how many readers you have.</li><li>Up to ${P.MAX_BYTES / 1_000_000} MB per picture, and only JPEG, PNG, GIF and WebP. Others show a note instead.</li><li>Place and time that cameras write into photos are removed from the copies.</li>
        <li>Browsers no longer load any picture from elsewhere. Exceptions are addresses in your own CSS. Extensions that show pictures from other sites in their own scripts may need a change.</li><li>Texts stay as they are. If you turn it off again, everything is as before.</li></ul>
      <button class="btn">Save</button></form>
    ${now.n > 0 && html`<form method="post" action="/admin/pictures/empty" class="panel form"><p>${tr`${plural(now.n, "copy", "copies")} at the moment, ${fileSize(now.size)}.`}</p><button class="btn quiet">Delete all copies</button><small class="under">They are fetched again when somebody needs them.</small></form>`}`));
});
post("/admin/pictures", async (c) => {
  const u = c.needAdmin(), f = await c.form(), size = f.int("size");
  saveSettings({ outsidePictures: f.has("on") ? "1" : "0", pictureCache: String(SIZES.includes(size) ? size : 500) });
  logAction(u.id, "Settings changed", tr("Pictures from other sites"), "/admin/pictures");
  P.cleanUp();
  return c.redirect("/admin/pictures", "Settings saved.");
});
post("/admin/pictures/empty", (c) => { c.needAdmin(); P.empty(); return c.redirect("/admin/pictures", "All copies are deleted."); });
