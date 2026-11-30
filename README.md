# Stash

Stash is a self-hosted gallery for game screenshots and clips. Point it at a folder of captures to browse by date or game, star favorites, and create expiring links. It keeps originals read-only and stores thumbnails, previews, settings, and shares separately.

## Quick start with Docker

You need Docker with Compose and an existing capture folder. From a checkout of this repository:

~~~sh
CAPTURES_PATH=/absolute/path/to/captures docker compose up -d --build
docker compose logs stash
~~~

Open [http://localhost:7117](http://localhost:7117), enter the setup token printed in the logs, and set the library path to **`/captures`**. Compose mounts your host folder there read-only and keeps app state in the `stash-data` volume. Put `CAPTURES_PATH` in a local `.env` file if you want Compose to remember it.

Stash reads one library with each game's files directly inside its folder:

~~~text
captures/
  Game One/
    screenshot.png
    clip.mp4
  Game Two/
    screenshot.jxr
~~~

The gallery opens while background workers build media. Settings → Background Tasks shows progress, failures, and cache usage. You can pause work, retry failures, rescan, and rebuild a cache category. Original downloads remain available. Compatible JPEG XR captures get an SDR preview, including supported linear scRGB captures.

## Configuration

| Setting | Default | Use |
| --- | --- | --- |
| `CAPTURES_PATH` | `./captures` | Host folder mounted at `/captures` by Compose |
| `STASH_PORT` | `7117` | Host port published by Compose |
| `PUID`, `PGID` | `1000`, `1000` | Container runtime user and group. Set them to IDs with access to your captures. |
| `SESSION_COOKIE_SECURE` | `auto` in Compose | Secure cookie behavior. Keep enabled for HTTPS deployments. |
| `TRUST_PROXY` | `false` | Configure only for a trusted reverse proxy. |
| `STASH_DATA_DIR` | `./data` on native Linux | Absolute path to writable app state outside the capture library. Compose uses `/app/data`. |

For access over the internet, use an HTTPS reverse proxy and set the public site URL in Settings. Share links grant access to the selected capture and expire after 24 hours.

### Native Linux

Install Node.js 22 or newer, FFmpeg and FFprobe, and util-linux for `flock`. Docker and native Linux are the supported hosting options. Windows and macOS browsers can still access the gallery.

~~~sh
npm ci
STASH_DATA_DIR=/absolute/path/to/stash-state npm start
~~~

Use the host's absolute capture path during native setup. For JPEG XR support, the Docker image includes the qualified fallback. On Debian or Ubuntu, install `build-essential` and `curl`, then run `sh scripts/build-jpeg-xr.sh /absolute/path/to/stash-jpeg-xr` and add that installation's `bin` directory to the service's PATH.

### GPU rendering

Software rendering works without a GPU. For a configured Linux host, Compose includes overlays for VAAPI and NVIDIA. Select hardware rendering in Settings after the encoder passes its probe.

~~~sh
docker compose -f docker-compose.yml -f docker-compose.vaapi.yml up -d
# Or, with NVIDIA Container Toolkit configured:
docker compose -f docker-compose.yml -f docker-compose.nvidia.yml up -d
~~~

## Troubleshooting

- **Setup token missing:** Run `docker compose logs stash`. The token is printed during first-run startup.
- **Library empty or unavailable:** Check the host mount, use `/captures` in Docker, and confirm the runtime UID/GID can read the folder.
- **Missing previews:** Check Background Tasks for queued work or errors. The app can fall back to software if hardware encoding fails.
- **JPEG XR opens only as a download:** Check decoder support with `npm run doctor` and `npm run smoke:media -- --require-jpeg-xr`. Unsupported JPEG XR variants remain downloadable.
- **Dates look wrong:** Set the library timezone in Settings. Recognized capture names and metadata can supply the capture time. You can correct an individual date in the viewer without changing the original.

## Development

Use Linux or a Linux container and a disposable state directory for development and diagnostics.

~~~sh
npm ci
npm run verify
STASH_DATA_DIR=$(mktemp -d) npm run doctor
npm run smoke:media -- --require-jpeg-xr
docker compose config --quiet
~~~

[Changelog](docs/2.0.0%20CHANGELOG.md) · [Architecture](docs/ARCHITECTURE.md) · [Roadmap and verification results](docs/2.0.0%20ROADMAP.md) · [Contributor instructions](AGENTS.md)
