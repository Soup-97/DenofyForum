#!/bin/sh
# install.sh, the updater and uninstall.sh on a real server with systemd. Changes /opt, /etc and /var/lib and creates a user,
# so only for a machine that is thrown away afterwards, such as the one the workflow runs on: sudo sh tests/server.sh
set -eu
[ "${CI:-}" = true ] || [ "${1:-}" = --really ] || { echo "This changes the whole machine. If it is one to throw away: sudo sh tests/server.sh --really"; exit 1; }
[ ! -e /opt/denofy ] || { echo "There is a forum here already."; exit 1; }
cd "$(dirname "$0")/.."
tmp=$(mktemp -d); web=
finish() {
  code=$?
  [ -z "$web" ] || kill "$web" 2>/dev/null || true
  if [ "$code" != 0 ]; then
    systemctl status --no-pager denofy denofy-update.path denofy-update.service || true
    journalctl --no-pager -n 100 -u denofy -u denofy-update || true
  fi
  rm -rf "$tmp"
}
trap finish EXIT
ok() { printf '\nOK: %s\n' "$1"; }
version() { basename "$(readlink /opt/denofy/current)"; }
expect() { [ "$1" = "$2" ] || { echo "Expected $2 but got $1"; exit 1; }; }
gone() { [ ! -e "$1" ] || { echo "$1 is still there"; exit 1; }; }
health() { curl -fsS http://127.0.0.1:8000/health | grep -q '"ok":true'; }
wait_for() { # wait_for <text in the status file>
  for _ in $(seq 120); do ! grep -q "$1" /var/lib/denofy-update/status.json 2>/dev/null || return 0; sleep 1; done
  echo "The updater never said: $1"; cat /var/lib/denofy-update/log /var/lib/denofy-update/status.json; exit 1
}
request() { setpriv --reuid=denofy --regid=denofy --clear-groups sh -c 'echo please > /var/lib/denofy-update/inbox/request'; }

cat > "$tmp/make.mjs" <<'JS'
// Two releases with a key of their own: 99.0.1 works, 99.0.2 changes the database and then gives up.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
const [root, dir] = process.argv.slice(2), { build, listIn, newKeys, sign } = await import(`${root}/tools/release.ts`), { pem, key } = newKeys();
const change = (file, from, to) => { const old = readFileSync(file, "utf8"), text = old.replace(from, () => to); if (text === old) throw new Error(`${file} looks different than expected`); writeFileSync(file, text); };
for (const f of listIn("FILES")) cpSync(`${root}/${f}`, `${dir}/broken/${f}`, { recursive: true });
change(`${dir}/broken/src/migrations.ts`, /\];\s*$/, '  "CREATE TABLE from_the_future (id INTEGER)",\n];\n');
change(`${dir}/broken/src/main.ts`, /^server\.listen/m, 'process.exit(1);\nserver.listen');
for (const [version, from] of [["99.0.1", root], ["99.0.2", `${dir}/broken`]]) {
  const to = `${dir}/site/download/v${version}`;
  mkdirSync(to, { recursive: true });
  build(to, { root: from, version, changelog: `## ${version}\n\n- Test\n` }); sign(to, pem);
}
writeFileSync(`${dir}/key`, key);
JS
node --disable-warning=ExperimentalWarning "$tmp/make.mjs" "$PWD" "$tmp"
mkdir -p "$tmp/site/latest/download"
latest() { cp "$tmp/site/download/v$1/release.json" "$tmp/site/latest/download/"; }
python3 -m http.server 8099 --bind 127.0.0.1 --directory "$tmp/site" >/dev/null 2>&1 & web=$!

first=$(node -p 'require("./package.json").version')
ADMIN_NAME=Boss ADMIN_EMAIL=boss@mail.example ADMIN_PASSWORD=a-long-test-password sh install.sh --domain forum.example.org --no-caddy --yes
health; expect "$(version)" "$first"
expect "$(stat -c '%U %a' /etc/denofy.env)" "root 600"
expect "$(systemctl show -p User --value denofy)" denofy
denofy members | grep -q "Boss.*Administrators"
expect "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8000/setup)" 404
ok "installed"

if setpriv --reuid=denofy --regid=denofy --clear-groups sh -c 'echo x >> /opt/denofy/current/src/main.ts || echo x > /var/lib/denofy-update/status.json' 2>/dev/null; then echo "The forum can change its program"; exit 1; fi
ok "the forum can't change its program"

printf 'RELEASES_URL=http://127.0.0.1:8099\nRELEASE_KEY=%s\nPRIVATE_NETWORK=1\n' "$(cat "$tmp/key")" >> /etc/denofy.env
systemctl restart denofy
denofy settings name "Still here"
latest 99.0.1
request; wait_for '"state":"done"'
health; expect "$(version)" 99.0.1
denofy settings name | grep -q "Still here"
ok "updated through a request, like from the administration"

latest 99.0.2
request; wait_for '"state":"failed"'
health; expect "$(version)" 99.0.1
denofy settings name | grep -q "Still here"
ok "a broken version was undone"

sh /opt/denofy/current/uninstall.sh --yes
gone /opt/denofy; [ -f /var/lib/denofy/forum.db ]; [ -f /etc/denofy.env ]
if systemctl is-active --quiet denofy; then echo "Still running"; exit 1; fi
sh install.sh --domain forum.example.org --no-caddy --yes
health; denofy settings name | grep -q "Still here"
sh /opt/denofy/current/uninstall.sh --yes --delete-data
gone /var/lib/denofy; gone /etc/denofy.env
ok "removed, found again, and removed with all data"
