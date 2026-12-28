# Stash

Stash is a self-hosted gallery for game screenshots and clips. Point it at a folder of captures to browse by date or game, star favorites, and create expiring links. It keeps originals read-only and stores thumbnails, previews, settings, and shares separately.

## Install with Docker Compose

You need Docker with Compose and an existing capture folder. Save [docker-compose.yml](docker-compose.yml) in a folder for Stash, then create a `.env` file beside it:

~~~dotenv
CAPTURES_PATH=/absolute/path/to/captures
STASH_TAG=latest
~~~

From that folder, pull and start Stash:

~~~sh
docker compose pull
docker compose up -d
docker compose logs stash
~~~

Open [http://localhost:7117](http://localhost:7117), create your account, and set the library path to **`/captures`**. Compose mounts your host folder there read-only and keeps app state in the `stash-data` volume.

Compose uses `ghcr.io/hassanb117/stash`. The registry serves the matching Linux amd64 or arm64 image. For a private package, sign in with `docker login ghcr.io` using credentials with package read access.

### Update an existing Docker install

If your Compose file still builds Stash locally, replace the service's `build: .` entry with `image: ghcr.io/hassanb117/stash:${STASH_TAG:-latest}`. Keep your existing mounts and settings. Run these commands from the same Compose project, using the same GPU overrides if applicable:

~~~sh
docker compose pull
docker compose up -d
~~~

`latest` follows the latest stable GitHub release once its image has passed CI and published. Set `STASH_TAG=2.1.3` in `.env` to stay on a specific version. To upgrade a pinned install, change the tag to a published version and run both commands again. Back up the state volume before upgrading.

## Capture library

Stash reads one library with each game's files directly inside its folder:

~~~text
captures/
  Game One/
    screenshot.png
    clip.mp4
  Game Two/
    screenshot.jxr
~~~

The gallery opens while background workers build responsive `320 px` and `640 px` WebP thumbnails, smart-sampled video posters, and smooth `480 px` (`2 s`, `≤24 fps`) H.264 hover previews. **Background Tasks** (`/tasks`) shows scan and render progress, failures, and cache status, and **Settings** (`/settings`) organizes Appearance, Library, Rendering, Storage & cache, Sharing, Security, and Diagnostics into dedicated categories. You can pause work, retry failures, rescan, and clear or rebuild a cache category. Original downloads remain available. Compatible JPEG XR captures get an SDR preview, including supported linear scRGB captures.

## Configuration

| Setting | Default | Use |
| --- | --- | --- |
| `CAPTURES_PATH` | `./captures` | Host folder mounted at `/captures` by Compose |
| `STASH_PORT` | `7117` | Host port published by Compose |
| `STASH_TAG` | `latest` | Published image tag. Use a version such as `2.1.3` to pin an install. |
| `PUID`, `PGID` | `1000`, `1000` | Container runtime user and group. Set them to IDs with access to your captures. |
| `SESSION_COOKIE_SECURE` | `auto` (editable in Settings) | Optional env override for secure cookie behavior (`auto`, `true`, `false`). Leave unset to manage in Settings → Security. |
| `TRUST_PROXY` | `false` (editable in Settings) | Optional env override for a trusted reverse proxy. Leave unset to manage in Settings → Security. |
| `REQUIRE_SETUP_TOKEN` | `false` | Set to `true` to require a one-time setup token from server logs during first-run setup. |
| `STASH_DATA_DIR` | `./data` on native Linux | Absolute path to writable app state outside the capture library. Compose uses `/app/data`. |

For access over the internet, use an HTTPS reverse proxy and set the public site URL in Settings. Share links grant access to the selected capture and expire after 24 hours.

### Native Linux

Install Node.js 24 or newer, FFmpeg and FFprobe, and util-linux for `flock`. Docker and native Linux are the supported hosting options. Windows and macOS browsers can still access the gallery.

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

- **Setup token required:** If you enabled `REQUIRE_SETUP_TOKEN=true`, run `docker compose logs stash` to view the token printed during first-run startup.
- **Library empty or unavailable:** Check the host mount, use `/captures` in Docker, and confirm the runtime UID/GID can read the folder.
- **Missing previews:** Check Background Tasks for queued work or errors. The app can fall back to software if hardware encoding fails.
- **JPEG XR opens only as a download:** Check decoder support with `npm run doctor` and `npm run smoke:media -- --require-jpeg-xr`. Unsupported JPEG XR variants remain downloadable.
- **Dates look wrong:** Set the library timezone in Settings. Recognized capture names and metadata can supply the capture time. You can correct an individual date in the viewer without changing the original.

## Development

Use Linux or a Linux container and a disposable state directory for development and diagnostics.

To build the checkout instead of pulling a release image, use the build override:

~~~sh
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
~~~

~~~sh
npm ci
npm run verify
STASH_DATA_DIR=$(mktemp -d) npm run doctor
npm run smoke:media -- --require-jpeg-xr
docker compose config --quiet
# Dev-only Playwright visual regression & WCAG 2.2 AA suite (against a disposable running instance):
STASH_BASE_URL=http://127.0.0.1:7118 npm run test:visual
~~~

[2.1.3 Changelog](docs/2.1.3%20CHANGELOG.md) · [2.1.2 Changelog](docs/2.1.2%20CHANGELOG.md) · [2.1.1 Changelog](docs/2.1.1%20CHANGELOG.md) · [2.1.0 Changelog](docs/2.1.0%20CHANGELOG.md) · [2.0.0 Changelog](docs/2.0.0%20CHANGELOG.md) · [Architecture](docs/ARCHITECTURE.md) · [2.1.0 Roadmap](docs/2.1.0%20ROADMAP.md) · [Contributor instructions](AGENTS.md)
