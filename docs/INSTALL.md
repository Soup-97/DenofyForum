# Running Denofy on a server

You need a server, a domain that points to it, and about 15 minutes. Choose one of two ways: [Docker](#with-docker) does most of the work for you, [without Docker](#without-docker) you have fewer moving parts.

Before you invite anyone, go through the [checklist](#before-you-open).

## With Docker

You need Docker with the Compose plugin. In the folder with the source code:

1. Create a file named `.env`:

   ```ini
   DOMAIN=forum.example.org
   SMTP_URL=smtp://user:password@mail.example.org:587
   MAIL_FROM=forum@example.org
   ```

   Leave out the two mail lines if you don't have a mail server yet. Special characters in the password must be URL-encoded, for example `%40` for `@`. If the password then contains a `$`, put the whole value in single quotes.

2. Start everything:

   ```bash
   docker compose up -d --build
   ```

3. Open `https://forum.example.org` and create the first account. It administers the forum. The page asks for a setup code, so that nobody else can take over your new forum. This shows it:

   ```bash
   docker compose logs forum | grep setup
   ```

Caddy gets the HTTPS certificate on its own. The database and the backups are in the volume `forum`.

To add your own extensions, put them in the folder `extensions/` and run the command from step 2 again.

## Without Docker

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

6. Open your forum and create the first account. It administers the forum. `sudo journalctl -u denofy | grep setup` shows the setup code that the page asks for. Every start makes a new one, so take the last.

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
