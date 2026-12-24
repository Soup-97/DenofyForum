#!/bin/sh
# Removes Denofy. Database, uploads, backups, settings and your own extensions stay, unless you add --delete-data.
#
#   sudo sh uninstall.sh                  a forum set up with install.sh
#   sh uninstall.sh                       in the folder of a forum with Docker
set -eu

die() { printf '\nStopped: %s\n' "$*" >&2; exit 1; }
sure() { # sure <question> <word that has to be typed>
  [ "$yes" = 0 ] || return 0
  printf '%s\nType "%s" to go on: ' "$1" "$2"
  if [ -t 0 ]; then IFS= read -r answer || true
  elif (: </dev/tty) 2>/dev/null; then IFS= read -r answer </dev/tty || true
  else die "There is nobody to ask. Add --yes."; fi
  [ "$answer" = "$2" ] || die "Nothing was removed."
}

main() {
  yes=0; delete=0; prefix=; answer=
  while [ $# -gt 0 ]; do
    case $1 in
      --yes | -y) yes=1 ;;
      --delete-data) delete=1 ;;
      --prefix) [ $# -gt 1 ] || die "--prefix needs a value."; prefix=$2; shift ;;
      *) echo "Usage: sudo sh uninstall.sh [--delete-data] [--yes]"; [ "$1" = --help ] || exit 1; exit 0 ;;
    esac
    shift
  done
  here=$(cd "$(dirname "$0")" && pwd)
  app=$prefix/opt/denofy
  if [ ! -f "$app/install.json" ] && [ -f "$here/compose.yaml" ] && [ -f "$here/.env" ]; then docker_too; return; fi
  [ -f "$app/install.json" ] || die "There is no forum here that install.sh has set up."
  [ -n "$prefix" ] || [ "$(id -u)" = 0 ] || die "This needs root. Start it with sudo."
  envfile=$(sed -n 's/.*"env": *"\([^"]*\)".*/\1/p' "$app/install.json")
  shared=$(sed -n 's/.*"shared": *"\([^"]*\)".*/\1/p' "$app/install.json")
  units=$prefix/etc/systemd/system
  user=$(sed -n 's/^User=//p' "$units/denofy.service" 2>/dev/null || true)
  # Only the folder that install.sh itself creates. A database somewhere else is never deleted.
  data=$prefix/var/lib/denofy
  if [ "$delete" = 1 ]; then
    sure "This deletes the forum with ALL accounts, posts, uploads, backups in $data, settings and own extensions. Nobody can bring them back." "delete everything"
  else sure "This removes the program. The data in $data, the settings in $envfile and your own extensions in $app/own stay." yes; fi

  systemctl disable --now denofy-update.path denofy-update.service denofy >/dev/null 2>&1 || true
  rm -f "$units/denofy.service" "$units/denofy-update.path" "$units/denofy-update.service" "$prefix/usr/local/bin/denofy"
  systemctl daemon-reload || true
  if [ -f "$prefix/etc/caddy/denofy.caddy" ]; then
    rm -f "$prefix/etc/caddy/denofy.caddy"
    sed -i '/^import denofy\.caddy$/d' "$prefix/etc/caddy/Caddyfile" || true
    # If nothing else was in it, the one from before comes back.
    [ -s "$prefix/etc/caddy/Caddyfile" ] || mv "$prefix/etc/caddy/Caddyfile.before-denofy" "$prefix/etc/caddy/Caddyfile" 2>/dev/null || true
    systemctl reload-or-restart caddy || true
    echo "Caddy itself stays installed."
  fi
  rm -rf "$app/releases" "$app/node" "$app/current" "$app/install.json" "$app/update-pending.json" "$app/update.lock"
  [ -z "$shared" ] || rm -rf "$shared"
  if [ "$delete" = 1 ]; then
    rm -rf "$app" "$data" "$envfile"
    if [ -z "$prefix" ] && [ "$user" = denofy ]; then userdel "$user" || true; fi
    echo "Denofy and all of its data are gone. Copies of backups on other machines are not."
  else
    rm -f "$app/own/src"
    rmdir "$app/own/extensions" "$app/own/themes" "$app/own/languages" "$app/own" "$app" 2>/dev/null || true
    echo "Denofy is removed. The data is still in $data and the settings in $envfile. install.sh finds both again."
  fi
}
docker_too() {
  cd "$here"
  if [ "$delete" = 1 ]; then
    sure "This deletes the forum with ALL accounts, posts, uploads and backups. Nobody can bring them back." "delete everything"
    docker compose down --volumes --rmi local
    echo "The containers and all data are gone. The folder $here with your settings is still there, delete it yourself."
  else
    sure "This removes the containers. The data stays in the volume 'forum', and the settings in $here/.env." yes
    docker compose down --rmi local
    echo "The containers are removed. To bring the forum back with all its data: docker compose up -d --build"
  fi
}

main "$@"
