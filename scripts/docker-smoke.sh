#!/bin/sh
set -eu

image=${1:?Usage: sh scripts/docker-smoke.sh IMAGE}
platform=${2:-}
if [ -n "$platform" ]; then
  export DOCKER_DEFAULT_PLATFORM=$platform
fi

container=''
captures=''
state=''
cleanup() {
  if [ -n "$container" ]; then
    if [ "$1" -ne 0 ]; then docker logs "$container" >&2 || true; fi
    docker rm -f "$container" >/dev/null || true
  fi
  if [ -n "$captures" ]; then docker volume rm "$captures" >/dev/null || true; fi
  if [ -n "$state" ]; then docker volume rm "$state" >/dev/null || true; fi
}
trap 'cleanup $?' EXIT

docker run --rm "$image" npm run smoke:media -- --require-jpeg-xr
docker run --rm --entrypoint /bin/sh "$image" -ec '
  encoders=$(ffmpeg -hide_banner -encoders 2>/dev/null)
  printf "%s\n" "$encoders" | grep -q "h264_vaapi "
  if [ "$(node -p process.arch)" = x64 ]; then
    printf "%s\n" "$encoders" | grep -q "h264_nvenc "
  fi
'
captures=$(docker volume create)
state=$(docker volume create)
# The two lexical paths can expose the same backing directory.
docker run --rm --entrypoint node -v "$captures:/captures:ro" -v "$captures:/alias:ro" "$image" -e '
  const { libraryIdentity, requireSeparateStorage } = require("./lib/cache-identity");
  require("node:assert/strict").throws(() => requireSeparateStorage(libraryIdentity("/captures"), "/alias"), /separate/);
'
docker run --rm --entrypoint /bin/sh -v "$captures:/captures" -v "$state:/app/data" "$image" -ec '
  mkdir -p /captures/Game
  ffmpeg -v error -f lavfi -i testsrc=size=320x240:rate=25 -t 1 -c:v libx264 -pix_fmt yuv420p /captures/Game/clip.mp4
  cp /app/lib/fixtures/jpeg-xr-sdr.jxr /captures/Game/image.jxr
  printf "%s\n" '\''{"username":"fixture","passwordHash":"fixture-hash","capturesPath":"/legacy/captures","renderMode":"hardware","hardwareDevice":"fixture:unavailable"}'\'' > /app/data/config.json
  printf "%s\n" '\''["Game/image.jxr"]'\'' > /app/data/favorites.json
  printf "%s\n" '\''{"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa":{"file_path":"Game/image.jxr","abs_path":"/legacy/captures/Game/image.jxr","root_real_path":"/legacy/captures","expires_at":4102444800000}}'\'' > /app/data/shares.json
  mkdir -p /app/data/thumbs/Game
  ffmpeg -v error -i /captures/Game/clip.mp4 -frames:v 1 -q:v 4 /app/data/thumbs/Game/clip.jpg
  sha256sum /app/data/thumbs/Game/clip.jpg > /app/data/legacy.sha256
  sha256sum /captures/Game/* > /app/data/originals.sha256
'
docker run --rm -v "$captures:/captures:ro" -v "$state:/app/data" "$image" \
  node scripts/relocate-library.js --captures /captures --apply | grep -F 'Shares remapped: 1.'

verify_runtime() {
  uid=$1
  gid=$2
  shift 2
  container=$(docker run -d --init --health-interval 2s --health-start-period 2s "$@" \
    -v "$captures:/captures:ro" -v "$state:/app/data" "$image")
  ready=false
  for attempt in $(seq 1 40); do
    if [ "$(docker inspect --format '{{.State.Health.Status}}' "$container")" = healthy ] &&
      docker exec --user "$uid:$gid" "$container" sh -ec '
        set -- /app/data/media-cache-v2/thumbnail/[0-9a-f]*/output.jpg
        test "$#" = 2 && test -s "$1" && test -s "$2" &&
        test -s /app/data/media-cache-v2/preview/[0-9a-f]*/output.mp4 &&
        test -s /app/data/media-cache-v2/rendition/[0-9a-f]*/output.jpg
      '; then
      ready=true
      break
    fi
    sleep 1
  done
  test "$ready" = true
  test "$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/captures"}}{{.RW}}{{end}}{{end}}' "$container")" = false
  docker exec "$container" sh -ec '
    expected_uid=$1
    expected_gid=$2
    set -- $(cat /proc/1/task/1/children)
    test "$#" = 1
    status="/proc/$1/status"
    set -- $(grep "^Uid:" "$status")
    test "$3" = "$expected_uid"
    set -- $(grep "^Gid:" "$status")
    test "$3" = "$expected_gid"
  ' verify-identity "$uid" "$gid"
  docker exec --user "$uid:$gid" "$container" sh -ec '
    test -w /app/data && test -r /captures/Game/image.jxr
    sha256sum -c /app/data/originals.sha256
    sha256sum -c /app/data/legacy.sha256
    grep -q "legacy-v1/" /app/data/media-cache-v2/thumbnail/*/record.json
    grep -q "Game/image.jxr" /app/data/favorites.json
    grep -q "/captures/Game/image.jxr" /app/data/shares.json
    test -s /app/data/session.secret
    node --input-type=module -e "
      const { readFile } = await import(\"node:fs/promises\");
      const token = \"a\".repeat(64);
      const response = await fetch(\"http://127.0.0.1:7117/s/\" + token + \"/file\");
      if (!response.ok || !Buffer.from(await response.arrayBuffer()).equals(await readFile(\"/captures/Game/image.jxr\"))) {
        throw new Error(\"Relocated share did not return the original JPEG XR\");
      }
    "
  '
}

verify_runtime 1000 1000
docker logs "$container" 2>&1 | grep -q 'hardware mode selected but no hardware encoder available - using software'
docker exec --user 1000:1000 "$container" sh -ec '
  sha256sum /app/data/config.json /app/data/favorites.json /app/data/shares.json /app/data/session.secret \
    /app/data/media-cache-v2/thumbnail/*/output.jpg /app/data/media-cache-v2/preview/*/output.mp4 /app/data/media-cache-v2/rendition/*/output.jpg > /app/data/persisted.sha256
'
docker rm -f "$container" >/dev/null
container=''

verify_runtime 12345 12346 -e PUID=12345 -e PGID=12346 -e VIDEO_GID=12347 -e RENDER_GID=12348
docker exec "$container" sh -ec '
  set -- $(cat /proc/1/task/1/children)
  groups=$(grep "^Groups:" "/proc/$1/status")
  printf "%s\n" "$groups" | grep -Eq "[[:space:]]12347([[:space:]]|$)"
  printf "%s\n" "$groups" | grep -Eq "[[:space:]]12348([[:space:]]|$)"
'
docker exec --user 12345:12346 "$container" sha256sum -c /app/data/persisted.sha256
