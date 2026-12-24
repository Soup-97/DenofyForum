/** For emergencies: turns off two-factor login for one account. Usage: npm run reset-2fa -- <name> */
import { nameKey } from "./auth.ts";
import { db } from "./db.ts";
import { disable } from "./twofactor.ts";

const u = db.get("SELECT * FROM users WHERE username_key = ? AND deleted_at IS NULL", nameKey(process.argv[2] ?? ""));
if (!u) { console.error("No such member. Usage: npm run reset-2fa -- <name>"); process.exit(1); }
if (!u.totp_at) console.log(`${u.username} doesn't use two-factor login.`);
else { disable(u); console.log(`Two-factor login is off for ${u.username}. They can log in with just their password now.`); }
