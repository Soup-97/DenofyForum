# Backups and updates

Two things belong together: the **database**, one file with accounts, posts and settings, and the folder **`files`** next to it with everything members uploaded (or where `FILES_DIR` points). Extensions and server settings are in neither. The folder `pictures` holds copies of pictures from other sites; they are fetched again when needed.

## Backups

Denofy makes a backup of the database every day while it is running, and checks that it can be read. You find the files in the folder `backups` next to the database, or where `BACKUP_DIR` points. It keeps everything from the last week and one backup per week for four more weeks.

**The uploaded files are not in these backups.** Copy the folder `files` yourself, after the database backup. Files never change once they are there, so tools like `rsync` only transfer what is new. Without the folder, everything works after a restore except pictures and attachments.

**Copy both to another machine.** If the disk breaks, backups on the same disk are gone, too. Any tool will do, for example `rsync` once a night. The files contain personal data, email addresses and password hashes, so store them encrypted or in a place only you can reach.

To make one by hand, use **Admin > System** or the command line. The forum can keep running:

| | |
| --- | --- |
| Docker | `docker compose exec forum node src/make-backup.ts` |
| Without Docker | `npm run backup` |

Don't simply copy `forum.db` while the forum is running. The newest posts may be missing, or the copy may be damaged.

## Restoring

Try this once before you need it, on another machine.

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

Without Docker, stop the service and run the command as the user the forum runs as, with the same settings:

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

1. Read [what has changed](../CHANGELOG.md).
2. Get the new source code. With git: `git pull`
3. Restart: `docker compose up -d --build`, or `sudo systemctl restart denofy`

If the database has to change, Denofy does that at the start and makes a copy first, named `forum-…-before-update-…db`. You can go from any version since 0.3 directly to the newest one. A test does this with every change: it updates a forum of each version, opens its pages and compares the database with a new one.

**Going back:** an older version refuses a database that a newer one has changed. Put the old source code back, then restore the copy that was made before the update. What was written since then is lost.
