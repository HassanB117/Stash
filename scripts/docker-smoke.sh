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
if docker run --rm -e PUID=00 "$image" true; then
  echo 'The entrypoint accepted a zero runtime UID' >&2
  exit 1
fi
# The two lexical paths can expose the same backing directory.
docker run --rm --entrypoint node -v "$captures:/captures:ro" -v "$captures:/alias:ro" "$image" -e '
  const { libraryIdentity, requireSeparateStorage } = require("./lib/cache-identity");
  require("node:assert/strict").throws(() => requireSeparateStorage(libraryIdentity("/captures"), "/alias"), /separate/);
'
docker run --rm --entrypoint sh -v "$state:/app/data" "$image" -ec '
  ln -s /captures /app/data/media-cache-v2
'
docker run --rm -e PUID=12345 -e PGID=12346 -v "$captures:/captures:ro" -v "$state:/app/data" "$image" node -e '
  const assert = require("node:assert/strict");
  const fs = require("node:fs");
  const { getCache } = require("./thumbs");
  const { libraryIdentity } = require("./lib/cache-identity");
  assert.equal(process.getuid(), 12345);
  assert.equal(process.getgid(), 12346);
  assert.throws(() => getCache().prepare(libraryIdentity("/captures")), /ENOTDIR|ELOOP|symbolic link/);
  assert.deepEqual(fs.readdirSync("/captures"), []);
  assert.throws(() => fs.writeFileSync("/captures/write-check", "fixture"), { code: "EROFS" });
  fs.unlinkSync("/app/data/media-cache-v2");
'
docker run --rm --entrypoint /bin/sh -v "$captures:/captures" -v "$state:/app/data" "$image" -ec '
  mkdir -p /captures/Game
  ffmpeg -v error -f lavfi -i testsrc=size=320x240:rate=25 -t 1 -c:v libx264 -pix_fmt yuv420p /captures/Game/clip.mp4
  cp /app/lib/fixtures/jpeg-xr-sdr.jxr /captures/Game/image.jxr
  cp /app/lib/fixtures/jpeg-xr-scrgb.jxr /captures/Game/hdr.jxr
  printf "%s\n" '\''{"username":"fixture","passwordHash":"fixture-hash","capturesPath":"/legacy/captures","renderMode":"hardware","hardwareDevice":"fixture:unavailable"}'\'' > /app/data/config.json
  printf "%s\n" '\''["Game/image.jxr"]'\'' > /app/data/favorites.json
  node -e '\''
    const fs = require("node:fs");
    const shares = {};
    for (const [key, name] of [["a", "image"], ["b", "hdr"]]) {
      const file_path = "Game/" + name + ".jxr";
      shares[key.repeat(64)] = { file_path, abs_path: "/legacy/captures/" + file_path,
        root_real_path: "/legacy/captures", expires_at: 4102444800000 };
    }
    fs.writeFileSync("/app/data/shares.json", JSON.stringify(shares));
  '\''
  mkdir -p /app/data/thumbs/Game
  ffmpeg -v error -i /captures/Game/clip.mp4 -frames:v 1 -q:v 4 /app/data/thumbs/Game/clip.jpg
  sha256sum /app/data/thumbs/Game/clip.jpg > /app/data/legacy.sha256
  sha256sum /captures/Game/* > /app/data/originals.sha256
'
docker run --rm -v "$captures:/captures:ro" -v "$state:/app/data" "$image" \
  node scripts/relocate-library.js --captures /captures --apply | grep -F 'Shares remapped: 2.'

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
        test "$#" = 3 && test -s "$1" && test -s "$2" && test -s "$3" &&
        test -s /app/data/media-cache-v2/preview/[0-9a-f]*/output.mp4 || exit 1
        set -- /app/data/media-cache-v2/rendition/[0-9a-f]*/output.jpg
        test "$#" = 2 && test -s "$1" && test -s "$2"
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
    test "$(stat -c %a /app/data)" = 700
    sha256sum -c /app/data/originals.sha256
    sha256sum -c /app/data/legacy.sha256
    grep -q "legacy-v1/" /app/data/media-cache-v2/thumbnail/*/record.json
    grep -q "Game/image.jxr" /app/data/favorites.json
    grep -q "/captures/Game/image.jxr" /app/data/shares.json
    test -s /app/data/session.secret
    node --input-type=module -e "
      const { default: assert } = await import(\"node:assert/strict\");
      const { execFileSync } = await import(\"node:child_process\");
      const { readFile } = await import(\"node:fs/promises\");
      for (const [key, name, width, height] of [[\"a\", \"image\", 32, 24], [\"b\", \"hdr\", 640, 360]]) {
        const url = \"http://127.0.0.1:7117/s/\" + key.repeat(64);
        const original = await fetch(url + \"/file\");
        assert.equal(original.status, 200);
        assert.deepEqual(Buffer.from(await original.arrayBuffer()), await readFile(\"/captures/Game/\" + name + \".jxr\"));
        const rendition = await fetch(url + \"/rendition\");
        assert.equal(rendition.status, 200);
        assert.equal(rendition.headers.get(\"content-type\"), \"image/jpeg\");
        assert.match(rendition.headers.get(\"cache-control\"), /no-store/);
        const jpeg = Buffer.from(await rendition.arrayBuffer());
        const probed = execFileSync(\"ffprobe\", [\"-v\", \"error\", \"-show_entries\", \"stream=width,height\", \"-of\", \"json\", \"pipe:0\"],
          { input: jpeg, timeout: 15000, maxBuffer: 65536 });
        assert.deepEqual(JSON.parse(probed).streams[0], { width, height });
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
