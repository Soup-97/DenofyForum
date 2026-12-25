# Server settings

These are set where the forum is started: as environment variables, with the installer in `/etc/denofy.env`. Everything else is in the administration.

| Variable | Meaning | Default |
| --- | --- | --- |
| `PORT`, `HOST` | Address Denofy listens on | `8000`, `127.0.0.1` |
| `BASE_URL` | Public address. With `https://`, cookies are only sent encrypted | empty |
| `SMTP_URL` | Mail server, see [Email](#email) | empty |
| `MAIL_FROM` | Sender address, e.g. `forum@example.org` | empty |
| `MAIL_DIR` | For development: write emails to this folder instead of sending them | empty |
| `TRUST_PROXY` | `1` if your own proxy sets `X-Forwarded-For` | off |
| `FORUM_DB` | Path of the database | `data/forum.db` |
| `FILES_DIR` | Folder for uploaded files | `files/` next to the database |
| `FORUM_OWN` | Folder for your own `extensions/`, `themes/` and `languages/`. Updates leave it alone | `own/` |
| `FORUM_EXTENSIONS` | Folder with extensions | `extensions/` |
| `FORUM_THEMES` | Folder with themes | `themes/` |
| `SAFE_MODE` | `1` starts without extensions, themes and own CSS, to repair something | off |
| `BACKUP_DIR` | Folder for the daily backups, `off` for none | `backups/` next to the database |
| `PRIVATE_NETWORK` | `1` lets webhooks, login services and feeds reach addresses on your internal network | off |
| `GUEST_LIMIT` | Pages per minute for a visitor without an account, `0` for no limit | `120` |
| `RELEASES_URL`, `RELEASE_KEY` | For your own releases, see [docs/RELEASING.md](RELEASING.md) | those of Denofy |
| `NODE_ENV` | `production` disables sample data and enables caching | empty |

For a real server, follow [docs/INSTALL.md](INSTALL.md): with the installer, with Docker, or by hand. Backups and updates are described in [docs/BACKUPS.md](BACKUPS.md).

## Email

Email is optional. Without it, the forum works, but administrators have to hand out password reset links themselves.

```bash
SMTP_URL="smtp://user:password@mail.example.org:587" MAIL_FROM="forum@example.org" BASE_URL="https://forum.example.org" npm start
```

- `smtp://` uses STARTTLS (port 587), `smtps://` is encrypted from the start (port 465). Denofy refuses to send unencrypted, except to a mail server on the same machine.
- Special characters in the user name or password must be URL-encoded, for example `%40` for `@`.
- Check the setup with the test email in the admin area. Emails that can't be delivered are retried for about 15 hours.
- Members have to confirm their address before they can post. This also applies to existing accounts once you turn email on. Administrators are exempt, and you can switch it off in the admin area.
- To try it without a mail server: `MAIL_DIR=data/mails npm start`
