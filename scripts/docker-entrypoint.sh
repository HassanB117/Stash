#!/bin/sh
set -eu

stash_uid="${PUID:-1000}"
stash_gid="${PGID:-1000}"
state_dir="${STASH_DATA_DIR:-/app/data}"

validate_id() {
  name="$1"
  value="$2"
  case "$value" in
    ''|*[!0-9]*|0*)
      echo "[entrypoint] $name must be a positive numeric ID; received '$value'" >&2
      exit 64
      ;;
  esac
}

validate_id PUID "$stash_uid"
validate_id PGID "$stash_gid"

current_gid="$(id -g node)"
current_uid="$(id -u node)"
if [ "$current_gid" != "$stash_gid" ]; then
  groupmod -o -g "$stash_gid" node
fi
if [ "$current_uid" != "$stash_uid" ]; then
  usermod -o -u "$stash_uid" -g "$stash_gid" node
elif [ "$current_gid" != "$stash_gid" ]; then
  usermod -g "$stash_gid" node
fi

add_device_group() {
  device_gid="$1"
  case "$device_gid" in
    ''|*[!0-9]*|0*) return ;;
  esac
  group_name="$(awk -F: -v gid="$device_gid" '$3 == gid { print $1; exit }' /etc/group)"
  if [ -z "$group_name" ]; then
    group_name="stash-device-$device_gid"
    groupadd -g "$device_gid" "$group_name" >/dev/null 2>&1 || true
    group_name="$(awk -F: -v gid="$device_gid" '$3 == gid { print $1; exit }' /etc/group)"
  fi
  if [ -n "$group_name" ]; then
    if ! usermod -a -G "$group_name" node; then
      echo "[entrypoint] warning: could not grant GPU group $device_gid to the runtime user" >&2
    fi
  fi
}

if [ -d /dev/dri ]; then
  for device in /dev/dri/*; do
    [ -e "$device" ] || continue
    add_device_group "$(stat -c '%g' "$device" 2>/dev/null || true)"
  done
fi
add_device_group "${VIDEO_GID:-}"
add_device_group "${RENDER_GID:-}"

mkdir -p "$state_dir"
owner_marker="$state_dir/.stash-owner"
desired_owner="$stash_uid:$stash_gid"
recorded_owner=""
if [ -f "$owner_marker" ] && [ ! -L "$owner_marker" ]; then
  recorded_owner="$(head -n 1 "$owner_marker" 2>/dev/null || true)"
fi
actual_owner="$(stat -c '%u:%g' "$state_dir" 2>/dev/null || true)"
if [ "$recorded_owner" != "$desired_owner" ] || [ "$actual_owner" != "$desired_owner" ]; then
  echo "[entrypoint] preparing $state_dir for $desired_owner"
  chown -hR "$stash_uid:$stash_gid" "$state_dir"
  owner_tmp=$(mktemp "$state_dir/.stash-owner.XXXXXX")
  printf '%s\n' "$desired_owner" > "$owner_tmp"
  chown -h "$stash_uid:$stash_gid" "$owner_tmp"
  mv -fT "$owner_tmp" "$owner_marker"
fi
chmod 700 "$state_dir"

if [ -d /captures ] && ! gosu node sh -c 'test -r /captures && test -x /captures'; then
  echo "[entrypoint] warning: PUID=$stash_uid PGID=$stash_gid cannot read /captures; adjust IDs or host ACLs" >&2
fi

exec gosu node "$@"
