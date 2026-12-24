# Running Denofy on a server

You need a server, a domain that points to it, and about 15 minutes. The [installer](#with-the-installer) does the work on Linux with systemd, such as Debian, Ubuntu or Fedora. It can also use [Docker](#with-docker). Or you do everything [by hand](#by-hand).

Before you invite anyone, go through the [checklist](#before-you-open).

## With the installer

```bash
git clone https://github.com/Soup-97/DenofyForum
```

```bash
sudo sh DenofyForum/install.sh
```

It asks for the domain, for a mail server if you have one, and whether to set up the web server Caddy, which takes care of HTTPS. Then it shows what it is going to do and waits for your yes. Before the forum starts, it asks for your name, email address and password and creates your account, which administers the forum. So nobody can be faster than you.

What it sets up:

| | |
| --- | --- |
| `/opt/denofy` | The program. It belongs to root, so the forum can't change its own code. The last three versions stay |
| `/opt/denofy/own` | Your own [extensions](EXTENSIONS.md), [themes](THEMES.md) and [languages](TRANSLATING.md). Updates leave this folder alone |
| `/etc/denofy.env` | The settings. After a change: `sudo systemctl restart denofy` |
| `/var/lib/denofy` | Database, uploaded files and backups |
| `denofy` | A command for updates, backups, members and more: `sudo denofy help` |

If there is no Node.js 22.20 or later, the installer gets the official one from nodejs.org, checks it, and keeps it in `/opt/denofy`. It doesn't touch a Node.js that is there already.

Run the installer again to repair something. It never overwrites the database, uploads or settings. A forum you installed [by hand](#by-hand) in `/opt/denofy` is taken over: the old program moves to `/opt/denofy-by-hand`, data and settings stay.

**Without questions**, for example in a script. The mail server comes from a variable, because everyone on the server can read options:

```bash
sudo SMTP_URL='smtp://user:password@mail.example.org:587' sh install.sh --domain forum.example.org --caddy --mail-from forum@example.org --yes
```

Your account comes from the variables `ADMIN_NAME`, `ADMIN_EMAIL` and `ADMIN_PASSWORD`. Without them, open `/setup` right after the installation, before somebody else does.

`sh install.sh --help` lists all options, among them `--url` for a network at home without a domain.

**With a signed release** you don't need the source code. There is none yet. As soon as there is one, download the installer, read it, and run it. It checks the signature of everything it gets:

```bash
curl -fsSLO https://github.com/Soup-97/DenofyForum/releases/latest/download/install.sh
```

```bash
less install.sh
```

```bash
sudo sh install.sh
```

In one line, if you trust the source and don't want to read it: `curl -fsSL https://github.com/Soup-97/DenofyForum/releases/latest/download/install.sh | sudo sh`

**Removing it:** `sudo sh /opt/denofy/current/uninstall.sh` removes the program and keeps your data and settings. Only with `--delete-data` are they deleted, too.

## With Docker

You need Docker with the Compose plugin. In the folder with the source code:

```bash
sh install.sh --docker
```

This asks for the domain and the mail server, writes both to the file `.env`, asks for your account, and starts everything. Run it again to update.

It does what you can also do yourself. Create `.env`:

```ini
DOMAIN=forum.example.org
SMTP_URL=smtp://user:password@mail.example.org:587
MAIL_FROM=forum@example.org
```

Leave out the two mail lines if you don't have a mail server yet. Special characters in the password must be URL-encoded, for example `%40` for `@`. If the password then contains a `$`, put the whole value in single quotes. Then:

```bash
docker compose up -d --build forum
```

```bash
docker compose exec forum node src/cli.ts member:add YOUR-NAME you@example.org
```

```bash
docker compose up -d
```

The second command asks for a password and creates the first account, which administers the forum. The third one starts Caddy, and only then can others reach the forum. This order matters: while there is no account, the page `/setup` gives the administration to whoever opens it first.

Caddy gets the HTTPS certificate on its own. The database, uploads and backups are in the volume `forum`. Your own extensions, themes and languages belong in `own/extensions`, `own/themes` and `own/languages`. After adding one, run `docker compose restart forum`.

## By hand

You need [Node.js](https://nodejs.org) 22.20 or later. These steps are for a Linux server with systemd.

1. Create a user and put the source code in `/opt/denofy`:

   ```bash
   sudo useradd --system --home-dir /var/lib/denofy --create-home denofy
   ```

2. Create `/etc/denofy.env`. Only root should be able to read it (`chmod 600`):

   ```ini
   NODE_ENV=production
   BASE_URL=https://forum.example.org
   TRUST_PROXY=1
   FORUM_DB=/var/lib/denofy/forum.db
   SMTP_URL=smtp://user:password@mail.example.org:587
   MAIL_FROM=forum@example.org
   ```

3. Create `/etc/systemd/system/denofy.service`:

   ```ini
   [Unit]
   Description=Denofy
   After=network.target

   [Service]
   User=denofy
   WorkingDirectory=/opt/denofy
   EnvironmentFile=/etc/denofy.env
   ExecStart=/usr/bin/env node --disable-warning=ExperimentalWarning src/main.ts
   Restart=on-failure
   UMask=0077
   NoNewPrivileges=true
   ProtectSystem=strict
   ProtectHome=true
   PrivateTmp=true
   ReadWritePaths=/var/lib/denofy

   [Install]
   WantedBy=multi-user.target
   ```

4. Start it:

   ```bash
   sudo systemctl enable --now denofy
   ```

5. Put a web server with HTTPS in front of it. Denofy only listens on the same machine, port 8000.

6. Open `/setup` on your forum and create the first account. It administers the forum. Do this right away: whoever opens the page first gets the administration.

Extensions, themes and languages of your own go into the folder `own/` in `/opt/denofy`, so that updates don't mix them up with those of Denofy. The administration can't install updates this way, but shows the commands for it.

## The web server

The installer sets up Caddy if you want. Otherwise, one of these passes the requests on.

### Caddy

The whole `/etc/caddy/Caddyfile`:

```
forum.example.org {
    reverse_proxy 127.0.0.1:8000
}
```

### nginx

You need a certificate first, for example from [Certbot](https://certbot.eff.org).

```nginx
server {
    listen 443 ssl;
    server_name forum.example.org;
    ssl_certificate     /etc/letsencrypt/live/forum.example.org/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/forum.example.org/privkey.pem;
    client_max_body_size 30m;   # a little more than your largest upload limit

    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_read_timeout 90s; # live updates send a sign of life every 25 seconds
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
    }
}
server {
    listen 80;
    server_name forum.example.org;
    return 301 https://$host$request_uri;
}
```

`TRUST_PROXY=1` tells Denofy to believe the last address in `X-Forwarded-For`. Only set it if requests really go through your own proxy, and never make port 8000 reachable from outside. Otherwise anyone can pretend to have any address.

If another service such as a CDN stands in front of your proxy, configure the proxy so that it passes on the visitor's real address. Otherwise all visitors share the CDN's address and its limits.

With `BASE_URL` starting with `https://`, Denofy tells browsers to use only HTTPS for this domain for the next half year. If something else on the same domain still needs plain HTTP, for example on another port, move it first.

## Before you open

- **Admin > System** shows what is still missing on the server.
- **Two-factor login** for yourself, under Settings > Security. Then make it mandatory for the team.
- **Admin > Pages:** rules, privacy policy and, depending on your country, an imprint. The starting texts help you, but are not legal advice.
- **Send a test email** in the admin area.
- **Restore a backup once** on another machine, see [BACKUPS.md](BACKUPS.md). Only then do you know that it works.
- **Against spam:** a question at sign-up and the review of links are in the admin area.

## Monitoring

`/health` answers with status 200 and `{"ok":true}` when the forum and its database work, also during maintenance. Point your monitoring service there.

## Limits for visitors

Visitors without an account can open 120 pages per minute (`GUEST_LIMIT`). IPv6 addresses are counted per /64 network. When the server can't keep up, members are served first, and guests are asked to come back in a minute. Programs that collect text for AI training are refused by name; you can change that and add more names in the admin area. This stops programs that say who they are. Those that pretend to be a normal browser and use many addresses are only slowed down.
