# Backups and updates

Two things belong together: the **database**, one file with accounts, posts and settings, and the folder **`files`** next to it with everything members uploaded (or where `FILES_DIR` points). Extensions and server settings are in neither. The folder `pictures` holds copies of pictures from other sites; they are fetched again when needed.

## Backups

Denofy makes a backup of the database every day while it is running, and checks that it can be read. You find the files in the folder `backups` next to the database, or where `BACKUP_DIR` points. It keeps everything from the last week and one backup per week for four more weeks.

**The uploaded files are not in these backups.** Copy the folder `files` yourself, after the database backup. Files never change once they are there, so tools like `rsync` only transfer what is new. Without the folder, everything works after a restore except pictures and attachments.

**Copy both to another machine.** If the disk breaks, backups on the same disk are gone, too. Any tool will do, for example `rsync` once a night. The files contain personal data, email addresses and password hashes, so store them encrypted or in a place only you can reach.

To make one by hand, use **Admin > System** or the command line. The forum can keep running:

| | |
| --- | --- |
| With the installer | `sudo denofy backup` |
| Docker | `docker compose exec forum node src/make-backup.ts` |
| By hand | `npm run backup` |

Don't simply copy `forum.db` while the forum is running. The newest posts may be missing, or the copy may be damaged.

## Restoring

Try this once before you need it, on another machine.

With the installer. Without a file name, this lists the backups:

```bash
sudo denofy restore forum-2026-12-24-030000.db
```

With Docker:

```bash
docker compose stop forum
```

```bash
docker compose run --rm forum node src/restore.ts forum-2026-12-24-030000.db
```

```bash
docker compose start forum
```

By hand, stop the service and run the command as the user the forum runs as, with the same settings:

```bash
sudo systemctl stop denofy
```

```bash
sudo systemd-run --pipe --wait --uid=denofy --working-directory=/opt/denofy --property=EnvironmentFile=/etc/denofy.env /usr/bin/env node src/restore.ts forum-2026-12-24-030000.db
```

```bash
sudo systemctl start denofy
```

Without a file name, the command lists the available backups. A path to a file elsewhere works, too.

What happens:

1. The backup is checked. If it is damaged, or the forum is still running, nothing changes.
2. The current database is kept as `forum-…-before-restore.db`.
3. Everybody is logged out. Password links and emails that were waiting back then are dropped. Messages to members that were being sent are stopped.

If you restore on a new machine, put your copy of the folder `files` next to the database, too. On the same machine nothing has to be done: deleted files stay in `files/trash` for 35 days, as long as the oldest backup, and Denofy brings them back at the next start.

Accounts and posts that were deleted after the backup was made are back. If someone had asked for the deletion, delete them again.

## Updating

Read [what has changed](../CHANGELOG.md) first. You can go from any version since 0.3 directly to the newest one. A test does this with every change: it updates a forum of each version, opens its pages and compares the database with a new one.

### In the administration

If you used the [installer](INSTALL.md#with-the-installer), **Admin → System** shows new versions and what is in them. **Install** asks for your password, and about a minute later the new version runs. On the server, `sudo denofy update` does the same.

> Releases aren't signed yet, so for now the page says so and offers no button. Without a signature, nobody could tell a real version from a forged one. Until then: `git pull` in the folder with the source code, then `sudo sh install.sh`. That takes the same careful way.

What happens:

1. The forum itself can't change its program. It only leaves a note that somebody asked. A service that belongs to root gets the newest version and checks signature, checksum, size, and that it is really newer.
2. It tries whether the new version runs on this server. Up to here, visitors notice nothing.
3. It stops the forum, makes a backup, and starts the new version. With the Caddy of the installer, visitors see a short message meanwhile, and their page tries again by itself.
4. If the new version doesn't answer, the old one comes back, together with the database from the backup. The page then shows the reason and the log. After a power cut in the middle, the same happens at the next start.

**Looking for new versions** happens only when you press the button, or once a day if you say so on that page. GitHub then sees the address of your server, nothing else is sent. Administrators get a notification about every new version, and versions that close security holes stand out.

### With Docker or by hand

**Admin → System** shows the commands for your forum. In short: make a backup, get the new source code with `git pull`, then restart with `docker compose up -d --build`, or `sudo systemctl restart denofy`. With Docker and without git, `sh install.sh --docker` gets the newest signed release. Nothing goes back by itself here.

### Going back

If the database has to change, Denofy makes a copy at the start, named `forum-…-before-update-…db`. An older version refuses a database that a newer one has changed. So put the old source code back, then restore the copy that was made before the update. What was written since then is lost.

The installer keeps the last three versions in `/opt/denofy/releases`. To use an older one, stop the forum, point the link `current` to it, and restore the backup from before the update:

```bash
sudo denofy stop
```

```bash
sudo ln -sfn releases/1.0.0 /opt/denofy/current
```

```bash
sudo denofy restore forum-2026-12-24-120000-before-update.db
```
