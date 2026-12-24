import { tr } from "../i18n.ts";
import type { Form } from "../http.ts";
import type { Row } from "../db.ts";
import { html } from "../html.ts";
import { checkCode } from "../twofactor.ts";
import { Limiter, MIN, verifyPassword } from "../util.ts";
import { field } from "../views/layout.ts";

const failures = new Limiter(8, 15 * MIN);

/** Password and, with two-factor login, a code. A logged-in device alone is not enough for sensitive changes. */
export const reauthFields = (u: Row, prefix: string, name = "current") => html`
  ${u.no_password ? html`<p class="hint">You have no password here, so this only works shortly after logging in.</p>` : field({ label: tr("Your current password"), name, id: `${prefix}-password`, type: "password", attrs: 'required autocomplete="current-password"' })}
  ${u.totp_at && field({ label: tr("Code from your authenticator app"), name: "code", id: `${prefix}-code`, hint: tr("A recovery code works too."), attrs: 'required autocomplete="one-time-code"' })}`;

/** Returns an error message or an empty string. */
export async function reauth(u: Row, f: Form, name = "current"): Promise<string> {
  // Members who came through another service have nothing to type. A fresh login has to do.
  if (u.no_password) return u.session_at < Date.now() - 15 * MIN ? "For this, log out and log in again first." : u.totp_at ? checkCode(u, f.str("code", 40)) : "";
  const key = String(u.id);
  if (failures.blocked(key)) return "Too many failed attempts. Wait 15 minutes, then try again.";
  failures.hit(key);
  if (!await verifyPassword(f.secret(name).slice(0, 200), u.pass_hash)) return "The current password is wrong.";
  failures.clear(key);
  return u.totp_at ? checkCode(u, f.str("code", 40)) : "";
}
