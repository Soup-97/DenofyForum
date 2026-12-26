#!/bin/sh
# Installs Denofy on a Linux server with systemd, or with Docker. https://github.com/Soup-97/DenofyForum
#
#   sudo sh install.sh                        asks what it needs to know, shows what it will do, and starts after your yes
#   sudo sh install.sh --domain forum.example.org --caddy --yes
#   sh install.sh --docker                    in containers instead
#   sh install.sh --help
#
# Beside the source code, it installs that. Alone, it downloads the newest release and checks its signature.
# Run it again to repair an installation or to update it. It never overwrites the database, uploads or settings.
#
# Everything is inside functions that the last line calls, so a download that was cut off does nothing.
set -eu

# Public keys of the releases, separated by spaces. The same as in src/release-key.ts, written by tools/release.ts.
# STILL EMPTY: no key has been made yet, so nothing can be downloaded. Installing from the source code works.
RELEASE_KEYS=""

REPO=https://github.com/Soup-97/DenofyForum
MIN_NODE=22.20.0
NODE_LINE=latest-v24.x
# What a forum consists of. tools/release.ts packs the same.
FILES="package.json LICENSE CHANGELOG.md Dockerfile compose.yaml .dockerignore install.sh uninstall.sh docs/INSTALL.md docs/BACKUPS.md src public extensions languages themes server"
# What Denofy brings along. Anything else in these folders is yours and moves to the folder "own".
BUNDLED="extensions/copy-code extensions/info-box extensions/word-filter languages/de.json themes/modern"
# What earlier versions brought along. It is not yours and isn't kept either.
FORMER="themes/arcade themes/classic themes/night themes/paper"

say() { printf '%s\n' "$*"; }
step() { printf '\n==> %s\n' "$*"; }
die() { printf '\nStopped: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

usage() {
  cat <<'TEXT'
Usage: sudo sh install.sh [options]

  --domain NAME      The address of the forum, such as forum.example.org
  --url URL          Instead of --domain: the full address, for a network at home such as http://192.168.1.5
  --port NUMBER      Where Denofy listens on this machine (8000)
  --caddy            Install the web server Caddy, which takes care of HTTPS
  --no-caddy         You set up a web server yourself
  --mail-from ADDR   Sender of emails. The mail server comes from the variable SMTP_URL, because
                     everyone on this machine can read options: SMTP_URL='smtp://user:password@host:587'
  --docker           Use Docker, in the folder of this script or in ./denofy
  --dir FOLDER       With --docker: use this folder
  --from FOLDER      Install the source code in this folder instead of a release
  --release          Download a release, even if there is source code beside this script
  --yes              Don't ask anything. The first account comes from the variables ADMIN_NAME, ADMIN_EMAIL and
                     ADMIN_PASSWORD. Without them, create it on the page /setup right afterwards
  --help

For packages and tests: --prefix FOLDER puts everything below that folder, --user NAME uses an existing user.
TEXT
}

# ---------- Questions ----------

ask() { # ask <question> <what to use if left empty>, answer in $answer
  answer=
  if [ "$yes" = 1 ]; then answer=$2; return; fi
  if [ -n "$2" ]; then printf '%s [%s]: ' "$1" "$2" >&3; else printf '%s: ' "$1" >&3; fi
  IFS= read -r answer <&4 || die "No answer. For an installation without questions, use --yes."
  [ -n "$answer" ] || answer=$2
}
ask_secret() {
  answer=
  printf '%s: ' "$1" >&3
  old=$(stty -g <&4 2>/dev/null || true)
  [ -z "$old" ] || { trap 'stty "$old" <&4' EXIT INT TERM; stty -echo <&4; }
  IFS= read -r answer <&4 || true
  [ -z "$old" ] || { stty "$old" <&4; trap - EXIT INT TERM; }
  printf '\n' >&3
}
agree() { ask "$1 (yes/no)" "$2"; case $answer in [yYjJ]*) return 0 ;; *) return 1 ;; esac; }
encode() { printf %s "$1" | od -An -v -tx1 | tr -d ' \n' | sed 's/../%&/g'; }

ask_mail() {
  say "Emails let members reset their password themselves. You need a mail server, for example the one of your provider. You can add it later." >&3
  ask "Mail server, empty for none" ""
  [ -n "$answer" ] || return 0
  host=$answer
  ask "Port" 587; mail_port=$answer
  ask "User name there" ""; mail_user=$answer
  ask_secret "Password (nothing appears while you type)"; secret=$answer
  ask "Sender address" "forum@$domain"; mail_from=$answer
  scheme=smtp; [ "$mail_port" != 465 ] || scheme=smtps
  if [ -n "$mail_user" ]; then smtp="$scheme://$(encode "$mail_user"):$(encode "$secret")@$host:$mail_port"; else smtp="$scheme://$host:$mail_port"; fi
}

# The first account administers the forum, and whoever comes first gets it. So it is made before the forum can be reached.
# Uses the function "forum", which runs a command of the forum.
no_account() { case $(umask 077; forum members 2>/dev/null) in "Nothing found."*) return 0 ;; *) return 1 ;; esac; }
make_account() { # Returns 1 if nobody was there to answer
  name=${ADMIN_NAME:-}; email=${ADMIN_EMAIL:-}; secret=${ADMIN_PASSWORD:-}
  if [ "$yes" = 1 ]; then
    [ -n "$name$email$secret" ] || return 1
    printf %s "$secret" | (umask 077; forum member:add "$name" "$email") || { say "The account from ADMIN_NAME, ADMIN_EMAIL and ADMIN_PASSWORD can't be created, see above."; return 1; }
    return 0
  fi
  say "With this account you log in and administer the forum." >&3
  while :; do
    ask "Your name in the forum" "$name"; name=$answer
    ask "Your email address" "$email"; email=$answer
    ask_secret "Password, at least 10 characters (nothing appears while you type)"; secret=$answer
    ask_secret "The same password again"
    if [ "$answer" != "$secret" ]; then say "These are two different passwords." >&3; continue; fi
    ! printf %s "$secret" | (umask 077; forum member:add "$name" "$email") || return 0
  done
}
how_to_begin() { # how_to_begin <address>
  if no_account; then
    say "The forum has no account yet. Create the first one now, because whoever is first administers the forum:"
    say ""
    say "  $1/setup"
  else say "The forum runs at $1"; fi
  say ""
}

check_domain() {
  domain=$(printf %s "$1" | tr '[:upper:]' '[:lower:]' | sed 's,^https*://,,; s,/.*$,,')
  printf %s "$domain" | grep -Eq '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$'
}
get_address() {
  if [ -n "$url" ]; then
    printf %s "$url" | grep -Eq '^https?://[A-Za-z0-9.:-]+$' || die "--url must look like http://192.168.1.5 or https://forum.example.org, without a path."
    domain=$(printf %s "$url" | sed 's,^https*://,,; s,:[0-9]*$,,')
    # Without a web server in front, people reach the forum on its own port.
    case $url in https://*) return ;; http://*:*) port=${url##*:} ;; *) url=$url:$port ;; esac
    port_given=1
    return
  fi
  while ! check_domain "$domain"; do
    [ "$yes" = 0 ] || die "Say which address the forum has: --domain forum.example.org"
    [ -z "$domain" ] || say "'$domain' doesn't look like a domain." >&3
    ask "Domain of the forum, such as forum.example.org" ""
    domain=$answer
  done
  url="https://$domain"
}
check_values() {
  case "$smtp$mail_from" in *"
"*) die "The mail settings contain a line break." ;; esac
  if [ -n "$smtp" ]; then
    case $smtp in smtp://* | smtps://*) ;; *) die "SMTP_URL must start with smtp:// or smtps://." ;; esac
    [ -n "$mail_from" ] || die "SMTP_URL also needs a sender: --mail-from forum@$domain"
  fi
  [ -z "$mail_from" ] || printf %s "$mail_from" | grep -Eq '^[^ <>@"]+@[^ <>@"]+$' || die "The sender must be a plain address such as forum@example.org."
  printf %s "$port" | grep -Eq '^[0-9]{2,5}$' || die "The port must be a number."
}

# ---------- Downloads ----------

fetch() { # fetch <address> <file>
  case $1 in https:*) only="=https" ;; *) only="=http,https" ;; esac
  if have curl; then curl -fsSL --proto-redir "$only" --retry 2 --connect-timeout 20 -o "$2" "$1"; else wget -q -O "$2" "$1"; fi || die "$1 can't be downloaded. Is this server connected to the internet?"
}
at_least() { # at_least 24.1.0 22.20.0
  [ "$(printf '%s\n%s\n' "$1" "$2" | sort -t. -k1,1n -k2,2n -k3,3n | head -n 1)" = "$2" ]
}
version_of() { sed -n 's/^ *"version": *"\([0-9]*\.[0-9]*\.[0-9]*\)".*/\1/p' "$1/package.json" 2>/dev/null | head -n 1; }

# A Node.js that belongs to the system and that every user may run. One in somebody's home folder won't do.
system_node() {
  for n in "$node_given" "$(command -v node 2>/dev/null || true)" /usr/bin/node /usr/local/bin/node; do
    [ -n "$n" ] && [ -x "$n" ] || continue
    n=$(readlink -f "$n")
    case $n in /home/* | /root/* | /run/* | /tmp/*) [ -n "$node_given" ] || continue ;; esac
    [ -n "$node_given" ] || [ "$(id -u)" != 0 ] || [ "$(stat -c %u "$n")" = 0 ] || continue
    v=$("$n" --version 2>/dev/null | sed 's/^v//') || continue
    if at_least "$v" "$MIN_NODE"; then node_path=$n; node_version=$v; return 0; fi
    [ -z "$node_given" ] || die "$node_given is version $v, needed is $MIN_NODE or later."
  done
  return 1
}
own_node() { # One this script has fetched before
  for d in "$app"/node/v*; do
    [ -x "$d/bin/node" ] || continue
    v=$("$d/bin/node" --version | sed 's/^v//')
    if at_least "$v" "$MIN_NODE"; then node_path=$d/bin/node; node_version=$v; node_name=v$v; return 0; fi
  done
  return 1
}
fetch_node() {
  step "Getting Node.js from nodejs.org"
  mirror=${NODE_MIRROR:-https://nodejs.org/dist}
  fetch "$mirror/$NODE_LINE/SHASUMS256.txt" "$work/sums"
  line=$(grep -E "^[0-9a-f]{64}  node-v[0-9.]+-linux-$arch\.tar\.gz$" "$work/sums" | head -n 1)
  [ -n "$line" ] || die "The list of Node.js versions looks different than expected."
  archive=${line#*  }
  node_version=$(printf %s "$archive" | sed 's/^node-v\([0-9.]*\)-.*/\1/')
  fetch "$mirror/$NODE_LINE/$archive" "$work/$archive"
  (cd "$work" && printf '%s\n' "$line" | sha256sum -c - >/dev/null 2>&1) || die "The downloaded Node.js doesn't have the right checksum."
  mkdir -p "$work/node" "$app/node"
  tar -xzf "$work/$archive" -C "$work/node" --no-same-owner --strip-components=1 "${archive%.tar.gz}/bin/node" "${archive%.tar.gz}/LICENSE"
  "$work/node/bin/node" --version >/dev/null 2>&1 || die "Node.js from nodejs.org doesn't run on this system. Install Node.js $MIN_NODE or later with the package manager, then start again."
  node_name=v$node_version
  rm -rf "$app/node/$node_name"
  mv "$work/node" "$app/node/$node_name"
  node_path=$app/node/$node_name/bin/node
  say "Node.js $node_version is in $app/node. It is only for the forum."
}

# Checks the signature and the hash of a release. Reads KEYS and the file names from the environment. $1.. is how to start Node.js.
verify_release() {
  KEYS=$RELEASE_KEYS "$@" - <<'JS'
const fs = require("node:fs"), crypto = require("node:crypto"), dir = process.env.WORK;
const stop = (why) => { console.error(why); process.exit(1); };
const data = fs.readFileSync(dir + "/release.json"), sig = Buffer.from(fs.readFileSync(dir + "/release.json.sig", "utf8").trim(), "base64");
const good = (k) => { const raw = Buffer.from(k, "base64"); return raw.length === 32 && sig.length === 64 && crypto.verify(null, data, crypto.createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), raw]), format: "der", type: "spki" }), sig); };
if (!(process.env.KEYS || "").split(" ").filter(Boolean).some(good)) stop("The signature of the release doesn't fit.");
const m = JSON.parse(data), file = fs.readFileSync(dir + "/release.tar.gz");
if (m.name !== "denofy" || m.format !== 1 || m.version !== process.env.VERSION) stop("The description of the release doesn't fit.");
if (file.length !== m.size || crypto.createHash("sha256").update(file).digest("hex") !== m.sha256) stop("The downloaded archive is not the one that was signed.");
JS
}
fetch_release() { # Leaves the files in $work/denofy
  step "Getting the newest release"
  fetch "$releases/latest/download/release.json" "$work/release.json"
  version=$(sed -n 's/.*"version": *"\([0-9]*\.[0-9]*\.[0-9]*\)", *"date".*/\1/p' "$work/release.json" | head -n 1)
  [ -n "$version" ] || die "The description of the release can't be read."
  fetch "$releases/download/v$version/release.json.sig" "$work/release.json.sig"
  fetch "$releases/download/v$version/denofy-$version.tar.gz" "$work/release.tar.gz"
  export VERSION="$version"
  verify_release "$@" || die "Nothing was installed."
  mkdir "$work/denofy"
  tar -xzf "$work/release.tar.gz" -C "$work/denofy" --no-same-owner --strip-components=1
  source=$work/denofy
  say "Denofy $version, signature and checksum are right."
}
need_key() {
  [ -n "$RELEASE_KEYS" ] || die "Releases of Denofy aren't signed yet, so this script can't tell a real one from a forged one and downloads none.
Get the source code and start the script from there:

  git clone $REPO
  sudo sh DenofyForum/install.sh"
}

# ---------- Files ----------

copy_program() { # copy_program <from> <to>: only what belongs to the program
  mkdir -p "$2/docs"
  for f in $FILES; do
    [ -e "$1/$f" ] || die "$1/$f is missing."
    case $f in extensions | themes | languages) mkdir -p "$2/$f" ;; *) cp -R "$1/$f" "$2/$f" ;; esac
  done
  for f in $BUNDLED; do cp -R "$1/$f" "$2/$f"; done
  find "$2" -type l -exec rm -f {} +
  find "$2" -type d -exec chmod 755 {} +
  find "$2" -type f -exec chmod 644 {} +
  chmod 755 "$2/install.sh" "$2/uninstall.sh" "$2/server/denofy"
}
copy_own() { # copy_own <from>: extensions, themes and languages that don't come from Denofy
  for f in "$1"/extensions/* "$1"/themes/* "$1"/languages/*; do
    name=${f#"$1"/}
    [ -e "$f" ] || continue
    case " $BUNDLED $FORMER " in *" $name "*) continue ;; esac
    [ ! -e "$own/$name" ] || continue
    say "Yours: $name goes to $own, where updates leave it alone."
    cp -R "$f" "$own/$name"
  done
}
quoted() { printf '"%s"' "$(printf %s "$1" | sed 's/[\\"$`]/\\&/g')"; }

write_units() {
  mkdir -p "$units"
  cat > "$units/denofy.service" <<UNIT
# Written by install.sh. To change something, use: systemctl edit denofy
[Unit]
Description=Denofy
After=network.target

[Service]
User=$user
WorkingDirectory=$app/current
EnvironmentFile=$envfile
Environment=FORUM_OWN=$own UPDATE_DIR=$shared
ExecStart=$app/current/node/bin/node --disable-warning=ExperimentalWarning src/main.ts
Restart=on-failure
UMask=0077
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$data $shared/inbox$more

[Install]
WantedBy=multi-user.target
UNIT
  cat > "$units/denofy-update.path" <<UNIT
# Written by install.sh. Notices when somebody presses Install under Admin, System.
[Unit]
Description=Requests to update Denofy

[Path]
PathExists=$shared/inbox/request

[Install]
WantedBy=multi-user.target
UNIT
  cat > "$units/denofy-update.service" <<UNIT
# Written by install.sh. Runs as root, because the forum can't change its own program. Also starts with the
# server, to finish an update that a power cut interrupted. Without a request or such an update, it ends at once.
[Unit]
Description=Update of Denofy
After=network-online.target denofy.service
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=$app/current/node/bin/node --disable-warning=ExperimentalWarning $app/current/server/update.ts --service
TimeoutStartSec=infinity
NoNewPrivileges=true
ProtectSystem=full
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT
}

# ---------- Caddy ----------

caddy_site() {
  cat <<SITE
# Written by install.sh for Denofy
$domain {
	reverse_proxy 127.0.0.1:$port
	handle_errors {
		@away expression {http.error.status_code} in [502, 503, 504]
		handle @away {
			header Retry-After 20
			header Refresh 10
			respond "The forum is starting again. This page tries again by itself." 503
		}
	}
}
SITE
}
install_caddy() {
  step "Setting up Caddy"
  fresh=0
  if ! have caddy; then
    fresh=1
    if have apt-get; then DEBIAN_FRONTEND=noninteractive apt-get update -q >/dev/null 2>&1 || true; DEBIAN_FRONTEND=noninteractive apt-get install -y -q caddy >/dev/null 2>&1 || true
    elif have dnf; then dnf install -y -q caddy >/dev/null 2>&1 || true
    fi
    if ! have caddy; then
      say "This system has no package for Caddy. Install it as described on https://caddyserver.com/docs/install,"
      say "then run this script again with --caddy. The forum itself is not affected."
      caddy=0
      return
    fi
  fi
  conf=$prefix/etc/caddy
  mkdir -p "$conf"
  before=
  if [ -f "$conf/Caddyfile" ]; then before="$conf/Caddyfile.before-denofy"; [ -f "$before" ] || cp "$conf/Caddyfile" "$before"; fi
  caddy_site > "$conf/denofy.caddy"
  # A new Caddy only shows its welcome page. One that was here before keeps its sites and gets one more.
  if [ "$fresh" = 1 ] || [ -z "$before" ]; then echo "import denofy.caddy" > "$conf/Caddyfile"
  elif ! grep -q '^import denofy.caddy' "$conf/Caddyfile"; then printf '\nimport denofy.caddy\n' >> "$conf/Caddyfile"; fi
  if ! caddy validate --config "$conf/Caddyfile" --adapter caddyfile >"$work/caddy.log" 2>&1; then
    tail -n 3 "$work/caddy.log"
    [ -z "$before" ] || cp "$before" "$conf/Caddyfile"
    say "Caddy doesn't accept the new settings, so its old ones stay. The new part is in $conf/denofy.caddy."
    caddy=0
    return
  fi
  systemctl enable caddy >/dev/null 2>&1 || true
  systemctl reload-or-restart caddy || say "Caddy doesn't start. Look at: journalctl -u caddy"
}

# ---------- With systemd ----------

busy() { cat /proc/net/tcp /proc/net/tcp6 2>/dev/null | grep -q ":$(printf %04X "$1") [0-9A-F]*:0000 0A "; } # somebody listens there
wait_healthy() {
  i=0
  while [ "$i" -lt 90 ]; do
    if have curl; then curl -fs -m 5 "http://127.0.0.1:$1/health" >/dev/null 2>&1 && return 0; else wget -q -T 5 -O /dev/null "http://127.0.0.1:$1/health" 2>/dev/null && return 0; fi
    [ "$(systemctl show denofy -p ActiveState 2>/dev/null)" != ActiveState=failed ] || return 1
    i=$((i + 1)); sleep 1
  done
  return 1
}
setting() { sed -n "s/^$1=\"*\([^\"]*\)\"*\$/\1/p" "$envfile" 2>/dev/null | tail -n 1; }

install_server() {
  app=$prefix/opt/denofy; data=$prefix/var/lib/denofy; shared=$prefix/var/lib/denofy-update; envfile=$prefix/etc/denofy.env
  more=; units=$prefix/etc/systemd/system; own=$app/own; command=$prefix/usr/local/bin/denofy

  # Looking around, before anything changes
  [ "$(uname -s)" = Linux ] || die "This script is for Linux. For other systems, see docs/INSTALL.md."
  if [ -z "$prefix" ]; then
    [ "$(id -u)" = 0 ] || die "This needs root. Start it with sudo."
    [ -d /run/systemd/system ] || die "This system doesn't run systemd. Use --docker, or see docs/INSTALL.md for doing it by hand."
  fi
  for t in tar gzip sed sort sha256sum od stat readlink; do have "$t" || die "The program $t is missing."; done
  have curl || have wget || die "Install curl or wget first."
  case $(uname -m) in x86_64) arch=x64 ;; aarch64 | arm64) arch=arm64 ;; *) arch= ;; esac
  installed=
  [ ! -L "$app/current" ] || installed=$(version_of "$app/current")
  by_hand=
  if [ -z "$installed" ] && [ -f "$app/package.json" ]; then by_hand=$(version_of "$app"); [ -n "$by_hand" ] || die "$app contains something this script doesn't know. Move it away first."; fi
  [ -z "$by_hand" ] || [ ! -e "$app-by-hand" ] || die "$app-by-hand exists already. Delete or rename it first."
  # Without this, an installation that stopped halfway looks new, which is fine: nothing below is started before it is complete.
  # Started from the installed program itself: repair it, and look for a newer version
  if [ -n "$installed" ]; then case $(readlink -f "${source:-/}")/ in "$(readlink -f "$app")"/*) source= ;; esac; fi
  if [ -n "$source" ]; then
    version=$(version_of "$source")
    [ -n "$version" ] || die "$source has no version."
    [ -z "$installed$by_hand" ] || at_least "$version" "$installed$by_hand" || die "Installed is $installed$by_hand, and this would be the older version $version. An older version can't read the database of a newer one."
  elif [ -z "$installed" ]; then need_key; fi
  if system_node; then node_text="use Node.js $node_version from $node_path"; node_name=system
  elif own_node; then node_text="use Node.js $node_version from $app/node"
  else
    [ -n "$arch" ] || die "nodejs.org has no Node.js for $(uname -m). Install Node.js $MIN_NODE or later first."
    [ -z "$(ls /lib/ld-musl-* 2>/dev/null)" ] || die "Install Node.js $MIN_NODE or later with your package manager first."
    node_name=; node_text="get Node.js from nodejs.org, only for the forum, in $app/node"
  fi
  space=$(df -Pk "$(existing "$app")" | awk 'NR == 2 { print int($4 / 1024) }')
  [ "$space" -ge 600 ] || die "There are only $space MB of free space, 600 are needed."

  # Settings: those that are there stay
  if [ -f "$envfile" ]; then
    keep_env=1
    url=$(setting BASE_URL); port=$(setting PORT); port=${port:-8000}
    domain=$(printf %s "$url" | sed 's,^https*://,,; s,[:/].*$,,')
    db=$(setting FORUM_DB)
    [ -n "$db" ] || die "$envfile has no FORUM_DB, so the database would be inside the program and lost with the next update. Move it to $data and add FORUM_DB=$data/forum.db."
    case $db in "$app"/*) die "The database is in $app, together with the program. Stop the forum, move the folder of the database to $data and change FORUM_DB in $envfile." ;; esac
    data=$(dirname "$db")
    for v in FILES_DIR BACKUP_DIR; do case $(setting $v) in /*) more="$more $(setting $v)" ;; esac; done
    [ -n "$caddy" ] || caddy=0
  else
    keep_env=0
    get_address
    [ -n "$smtp" ] || [ "$yes" = 1 ] || ask_mail
    if busy "$port"; then
      [ "$port_given" = 0 ] || die "Something else uses port $port already."
      while busy "$port"; do port=$((port + 1)); done
    fi
  fi
  if [ -z "$caddy" ]; then
    if ! have caddy && { busy 80 || busy 443; }; then
      say "Another web server runs on this machine already, so Caddy is not needed. docs/INSTALL.md has the settings for nginx." >&3; caddy=0
    elif [ "$yes" = 1 ]; then caddy=0
    elif agree "Set up the web server Caddy? It gets the HTTPS certificate by itself" yes; then caddy=1
    else caddy=0; fi
  fi
  case $url in https://*) ;; *) [ "$caddy" = 0 ] || die "Caddy needs a domain with https." ;; esac
  check_values
  if [ "$caddy" = 1 ] && have getent && ! getent hosts "$domain" >/dev/null; then say "Note: $domain can't be found yet. It has to point to this server, or there will be no certificate." >&3; fi

  # The plan
  sed '/^$/d; s/^~$//' <<PLAN
~
This will happen on this server:
~
  - $node_text
  - put $([ -z "$source" ] && echo "the newest release" || echo "Denofy $version from $source") in $app. It belongs to root, the forum can't change its own program
$([ -z "$installed" ] || echo "  - replace version $installed. A backup comes first, and if the new version doesn't start, the old one comes back")
$([ -z "$by_hand" ] || echo "  - move the forum that was installed by hand from $app to $app-by-hand. It stays there until you delete it")
  - $(if id "$user" >/dev/null 2>&1; then echo "use the user $user"; else echo "create the user $user, who can't log in"; fi)
  - $([ "$keep_env" = 1 ] && echo "keep the settings in $envfile and the data in $data" || echo "write the settings to $envfile, only for root to read, and keep the data in $data")
  - ask for your account, if the forum has none
  - start the services denofy and denofy-update, and add the command $command
$([ "$caddy" = 0 ] || { have caddy && echo "  - add $domain to the settings of Caddy, which is installed already" || echo "  - install Caddy from the packages of this system, for $domain"; })
~
  Address: $url   Emails: $(if [ "$keep_env" = 1 ]; then echo "as before"; elif [ -n "$smtp" ]; then echo "from $mail_from"; else echo "not set up, can be added later"; fi)
PLAN
  [ "$yes" = 1 ] || agree "Go ahead?" yes || die "Nothing was changed."

  # From here on, things change
  umask 022
  if [ -n "$by_hand" ]; then
    step "Moving the old program away"
    systemctl stop denofy || true
    mv "$app" "$app-by-hand"
    [ "$source" != "$app" ] || source=$app-by-hand
    [ ! -f "$units/denofy.service" ] || cp "$units/denofy.service" "$app-by-hand/denofy.service.old"
  fi
  mkdir -p "$app/releases" "$app/node"
  chmod 755 "$app" "$app/releases" "$app/node"
  work=$app/releases/.install
  rm -rf "$work"; mkdir -m 700 "$work"
  # shellcheck disable=SC2064 # the folder of now is meant
  trap "rm -rf '$work'" EXIT
  export WORK="$work"

  if [ -z "$node_name" ]; then fetch_node; fi
  if [ "$node_name" = system ]; then mkdir -p "$app/node/system/bin"; ln -sfn "$node_path" "$app/node/system/bin/node"; fi

  if ! id "$user" >/dev/null 2>&1; then
    step "Creating the user $user"
    shell=/usr/sbin/nologin; [ -x "$shell" ] || shell=/sbin/nologin; [ -x "$shell" ] || shell=/bin/false
    useradd --system --user-group --home-dir "$data" --shell "$shell" "$user"
  fi
  uid=$(id -u "$user"); gid=$(id -g "$user")
  step "Folders and settings"
  mkdir -p "$data" "$shared/inbox" "$(dirname "$envfile")" "$(dirname "$command")"
  if [ "$(id -u)" = 0 ]; then
    chown "0:$gid" "$shared" "$shared/inbox"
    if [ "$data" = "$prefix/var/lib/denofy" ]; then
      # Data from before, whose user was removed and has another number now
      if [ -f "$data/forum.db" ] && [ "$(stat -c %u "$data/forum.db")" != "$uid" ]; then chown -Rh "$uid:$gid" "$data"; else chown -h "$uid:$gid" "$data"; fi
    fi
  fi
  [ "$data" != "$prefix/var/lib/denofy" ] || chmod 700 "$data"
  chmod 750 "$shared"; chmod 770 "$shared/inbox"
  mkdir -p "$own/extensions" "$own/themes" "$own/languages"
  [ -L "$own/src" ] || ln -s ../current/src "$own/src" # extensions import from ../../src
  if [ "$keep_env" = 0 ]; then
    (
      umask 077
      {
        echo "# Settings of Denofy, explained in docs/SETTINGS.md. After changing something: systemctl restart denofy"
        echo "NODE_ENV=production"
        echo "BASE_URL=$(quoted "$url")"
        echo "PORT=$port"
        [ "$caddy" = 1 ] || [ "${url#https}" != "$url" ] || echo "HOST=0.0.0.0"
        [ "${url#https}" = "$url" ] || echo "TRUST_PROXY=1"
        echo "FORUM_DB=$(quoted "$data/forum.db")"
        if [ -n "$smtp" ]; then echo "SMTP_URL=$(quoted "$smtp")"; echo "MAIL_FROM=$(quoted "$mail_from")"; else echo "#SMTP_URL=\"smtp://user:password@mail.example.org:587\""; echo "#MAIL_FROM=\"forum@$domain\""; fi
        for v in RELEASES_URL RELEASE_KEY PRIVATE_NETWORK NODE_MIRROR; do eval "x=\${$v:-}"; [ -z "$x" ] || echo "$v=$(quoted "$x")"; done
      } > "$envfile.new"
    )
    mv "$envfile.new" "$envfile"
  fi
  chmod 600 "$envfile"
  cat > "$app/install.json" <<JSON
{ "env": "$envfile", "shared": "$shared", "service": "denofy", "uid": $uid, "gid": $gid }
JSON
  [ -z "$by_hand" ] || copy_own "$app-by-hand"

  if [ -z "$source" ] && [ -z "$installed" ]; then fetch_release "$node_path"; fi
  if [ -n "$source" ]; then
    copy_own "$source"
    rm -rf "$app/releases/.new-local"
    copy_program "$source" "$app/releases/.new-local"
  fi
  forum() { "$command" "$@"; }
  write_units
  ln -sfn "$app/current/server/denofy" "$command"
  [ -z "$prefix" ] && have restorecon && restorecon -R "$app" "$units" >/dev/null 2>&1 || true
  systemctl daemon-reload

  if [ -n "$installed" ]; then
    [ -x "$app/current/node/bin/node" ] || ln -sfn "../../node/$node_name" "$app/current/node"
    systemctl enable denofy denofy-update.service denofy-update.path >/dev/null 2>&1 || true
    systemctl restart denofy || true
    if [ -n "$source" ]; then
      step "Updating from $installed to $version"
      "$node_path" --disable-warning=ExperimentalWarning "$app/releases/.new-local/server/update.ts" --app "$app" --staged "$app/releases/.new-local" --node "$node_name" --yes || die "The update didn't work, see above. The version from before is in use."
    else
      step "Looking for a newer version"
      "$node_path" --disable-warning=ExperimentalWarning "$app/current/server/update.ts" --yes || say "The forum itself is repaired and runs as before."
    fi
  else
    step "Starting Denofy $version"
    rm -rf "$app/releases/$version"
    mv "$app/releases/.new-local" "$app/releases/$version"
    ln -sfn "../../node/$node_name" "$app/releases/$version/node"
    ln -sfn "releases/$version" "$app/current"
    if no_account; then step "Your account"; make_account || true; fi
    systemctl enable denofy denofy-update.service denofy-update.path >/dev/null 2>&1
    systemctl restart denofy
  fi
  wait_healthy "$port" || { journalctl -u denofy -n 20 -o cat --no-pager || true; die "The forum doesn't answer. The lines above say why. After repairing it, run this script again, nothing is lost."; }
  systemctl restart denofy-update.path
  [ "$caddy" = 0 ] || install_caddy

  step "Done"
  how_to_begin "$url"
  if [ "$caddy" = 0 ] && [ "${url#https}" != "$url" ]; then
    say "A web server with HTTPS still has to pass requests for $domain on to http://127.0.0.1:$port."
    say "docs/INSTALL.md has the settings for Caddy and nginx."
    say ""
  fi
  say "Settings   $envfile"
  say "Data       $data   (copy the backups in it to another machine)"
  say "Commands   sudo denofy help"
  say "Remove     sudo sh $app/current/uninstall.sh"
}
existing() { d=$1; while [ ! -d "$d" ]; do d=$(dirname "$d"); done; printf %s "$d"; }

# ---------- With Docker ----------

install_docker() {
  have docker || die "Docker is missing. See https://docs.docker.com/engine/install/"
  docker compose version >/dev/null 2>&1 || die "Docker needs the Compose plugin. See https://docs.docker.com/compose/install/linux/"
  if [ -z "$dir" ]; then if [ -n "$source" ]; then dir=$source; else dir=$PWD/denofy; fi; fi
  case $dir in /*) ;; *) dir=$PWD/$dir ;; esac
  present=0; [ ! -f "$dir/compose.yaml" ] || present=1
  # Source code from git, or what --from names, is used as it is. Everything else comes from a signed release.
  download=1
  if [ "$release" = 0 ] && [ -n "$source" ] && { [ "$source" != "$dir" ] || [ -e "$dir/.git" ] || [ -z "$RELEASE_KEYS" ]; }; then download=0; fi
  if [ "$download" = 1 ]; then need_key; fi
  if [ ! -f "$dir/.env" ]; then
    get_address
    case $url in https://*) ;; *) die "With Docker, the forum needs a domain. For a trial at home, see the README." ;; esac
    [ -n "$smtp" ] || [ "$yes" = 1 ] || ask_mail
  fi
  check_values
  case "$smtp$mail_from" in *"'"*) die "Write the ' in SMTP_URL as %27." ;; esac
  sed '/^$/d; s/^~$//' <<PLAN
~
This will happen:
~
  - $(if [ "$download" = 1 ]; then echo "put the newest release in $dir"; else echo "use the source code in $source"; fi)
  - $([ -f "$dir/.env" ] && echo "keep the settings in $dir/.env" || echo "write the settings to $dir/.env")
$([ "$present" = 0 ] || echo "  - make a backup, if the forum is running")
  - ask for your account, if the forum has none
  - build the image and start the forum and Caddy, which needs the ports 80 and 443
PLAN
  [ "$yes" = 1 ] || agree "Go ahead?" yes || die "Nothing was changed."
  umask 022
  mkdir -p "$dir"
  work=$dir/.install
  rm -rf "$work"; mkdir -m 700 "$work"
  # shellcheck disable=SC2064
  trap "rm -rf '$work'" EXIT
  own=$dir/own
  mkdir -p "$own/extensions" "$own/themes" "$own/languages"
  if [ "$download" = 1 ]; then
    WORK=/work; export WORK
    fetch_release docker run --rm -i --network none -v "$work:/work:ro" -e WORK -e KEYS -e VERSION node:22-alpine node
    was=$(version_of "$dir")
    if [ -n "$was" ] && ! at_least "$version" "$was"; then die "$dir has version $was, which is newer than the release $version."; fi
  fi
  if [ "$present" = 1 ] && [ -n "$(cd "$dir" && docker compose ps -q forum 2>/dev/null)" ]; then
    step "Making a backup"
    (cd "$dir" && docker compose exec -T forum node src/make-backup.ts) || die "The backup failed, so nothing was changed."
  fi
  if [ "$source" != "$dir" ]; then
    copy_own "$source"
    [ "$present" = 0 ] || copy_own "$dir"
    copy_program "$source" "$work/new"
    for f in $FILES; do rm -rf "${dir:?}/$f"; mkdir -p "$dir/$(dirname "$f")"; mv "$work/new/$f" "$dir/$f"; done
  fi
  if [ ! -f "$dir/.env" ]; then
    (
      umask 077
      { echo "DOMAIN=$domain"; [ -z "$smtp" ] || { echo "SMTP_URL='$smtp'"; echo "MAIL_FROM='$mail_from'"; }; } > "$dir/.env"
    )
  fi
  step "Building and starting. The first time, this takes a few minutes"
  cd "$dir"
  forum() { docker compose exec -T forum node --disable-warning=ExperimentalWarning src/cli.ts "$@"; }
  docker compose up -d --build forum # still without Caddy, so nobody can reach it
  i=0
  until docker compose exec -T forum node -e "fetch('http://127.0.0.1:8000/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))" 2>/dev/null; do
    i=$((i + 1))
    [ "$i" -lt 60 ] || { docker compose logs --tail 20 forum; die "The forum doesn't answer. The lines above say why. How to go back to the version before is in docs/BACKUPS.md."; }
    sleep 2
  done
  if no_account; then step "Your account"; make_account || true; fi
  docker compose up -d
  step "Done"
  address="https://$(sed -n "s/^DOMAIN=['\"]*\([^'\"]*\)['\"]*\$/\1/p" .env)"
  how_to_begin "$address"
  say "Your own extensions and themes belong in $dir/own. Remove everything: sh uninstall.sh"
}

main() {
  domain=; url=; port=8000; port_given=0; caddy=; mail_from=${MAIL_FROM:-}; smtp=${SMTP_URL:-}; docker=0; dir=; source=; release=0; yes=0; prefix=; user=denofy; node_given=; node_name=; node_path=
  while [ $# -gt 0 ]; do
    case $1 in
      --domain | --url | --port | --mail-from | --dir | --from | --prefix | --user | --node) [ $# -gt 1 ] || die "$1 needs a value." ;;
    esac
    case $1 in
      --domain) domain=$2; check_domain "$2" || die "'$2' doesn't look like a domain."; shift ;;
      --url) url=${2%/}; shift ;;
      --port) port=$2; port_given=1; shift ;;
      --caddy) caddy=1 ;;
      --no-caddy) caddy=0 ;;
      --mail-from) mail_from=$2; shift ;;
      --docker) docker=1 ;;
      --dir) dir=$2; shift ;;
      --from) source=$2; shift ;;
      --release) release=1 ;;
      --yes | -y) yes=1 ;;
      --prefix) prefix=$2; shift ;;
      --user) user=$2; shift ;;
      --node) node_given=$2; shift ;;
      --help | -h) usage; exit 0 ;;
      *) usage >&2; die "Unknown option: $1" ;;
    esac
    shift
  done
  releases=${RELEASES_URL:-$REPO/releases}
  RELEASE_KEYS=${RELEASE_KEY:-$RELEASE_KEYS}
  # Questions go to the terminal, also when the script itself comes through a pipe.
  if [ "$yes" = 1 ]; then exec 3>&1 4</dev/null
  elif [ -t 0 ]; then exec 3>&1 4<&0
  elif (: </dev/tty) 2>/dev/null; then exec 3>/dev/tty 4</dev/tty
  else die "There is nobody to ask. Give the answers as options and add --yes, see --help."; fi
  if [ "$release" = 0 ] && [ -z "$source" ] && [ -f "$0" ]; then
    here=$(cd "$(dirname "$0")" && pwd)
    if [ -f "$here/src/main.ts" ] && grep -q '"name": "denofy"' "$here/package.json" 2>/dev/null; then source=$here; fi
  fi
  if [ -n "$source" ]; then source=$(cd "$source" 2>/dev/null && pwd) && [ -f "$source/src/main.ts" ] || die "There is no source code of Denofy in that folder."; fi
  say "Denofy, forum software. This script installs it$([ "$docker" = 1 ] && echo " with Docker")."
  if [ "$docker" = 1 ]; then install_docker; else install_server; fi
}

main "$@"
