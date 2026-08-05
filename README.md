# Stash

A self-hosted gallery for game captures, screenshots, and clips. Point Stash at a folder, browse everything in a fast web UI, favorite the good stuff, and create disposable share links without uploading your files anywhere.

![Node](https://img.shields.io/badge/node-%3E%3D22-green)
![Docker](https://img.shields.io/badge/docker-ready-blue)
![License](https://img.shields.io/badge/license-MIT-blue)

## What It Does

Stash turns a capture folder into a private media gallery:

- Browse captures by Recent, Games, or Starred.
- Open images and videos in a keyboard-friendly lightbox.
- Generate thumbnails and short video hover previews with ffmpeg.
- Share one capture at a time with random 24-hour links.
- Keep all app state on disk as JSON files. No database required.
- Run locally with Node or self-host with Docker Compose.

Stash does not upload, sync, index into a cloud service, or modify your original capture files.

## Quick Start

```bash
npm ci
npm start
```

Open `http://localhost:7117` and complete the setup wizard. On first run,
Stash prints a one-time setup token in the server log; enter it in the wizard
before choosing your captures folder.

1. Create a username.
2. Create a password.
3. Choose your captures folder.
4. Pick software or hardware video preview rendering.

### Native Platform Setup

Stash supports Windows, Linux, and macOS with Node.js 22 or newer. Install
`ffmpeg` and `ffprobe` on the server's `PATH`, then verify the environment before
starting:

```bash
npm run doctor
npm start
```

Common media-tool installation commands:

```text
Windows:        install an ffmpeg build, then confirm `ffmpeg -version` in PowerShell
Debian/Ubuntu:  sudo apt install ffmpeg
Fedora:         sudo dnf install ffmpeg
Arch Linux:     sudo pacman -S ffmpeg
macOS:          brew install ffmpeg
```

By default, state remains under `data/` beside the application for compatibility.
For a service-style or read-only installation, set `STASH_DATA_DIR` to an absolute,
writable directory such as `/var/lib/stash`,
`C:\Users\Alex\AppData\Local\Stash`, or
`/Users/alex/Library/Application Support/Stash`.

## Docker Compose

```bash
CAPTURES_PATH=/path/to/your/captures docker compose up -d
```

Then open `http://localhost:7117`. In the setup wizard, use `/captures` as the captures path. The compose file mounts your host captures folder there as read-only.

App state is stored in the `stash-data` Docker volume:

- `config.json`
- `favorites.json`
- `shares.json`
- generated thumbnails and previews
- session secret
- server-side sessions

### Docker Environment Variables

| Variable | Default | Purpose |
|---|---:|---|
| `STASH_PORT` | `7117` | Host port published by Docker Compose |
| `CAPTURES_PATH` | `./captures` | Host folder mounted into the container as `/captures` |
| `PUID` | `1000` | UID used by the non-root Stash process inside the container |
| `PGID` | `1000` | Primary GID used by the non-root Stash process inside the container |
| `TRUST_PROXY` | `false` | Express trust-proxy setting; set to `1` only behind a trusted reverse proxy |
| `SESSION_COOKIE_SECURE` | `auto` | Cookie secure mode for Docker: `true`, `false`, or `auto` |
| `REQUIRE_SETUP_TOKEN` | `true` | Require the first-run setup token |

### Docker Run

```bash
docker run -d \
  --name stash \
  -p 7117:7117 \
  -v /path/to/your/captures:/captures:ro \
  -v stash-data:/app/data \
  -e PUID=1000 \
  -e PGID=1000 \
  -e SESSION_COOKIE_SECURE=auto \
  ghcr.io/hassanb117/stash:latest
```

Read the setup token with `docker logs stash` before completing setup.

On Linux, set `PUID` and `PGID` to the owner of the capture library when it is
not readable by UID/GID 1000. The entrypoint prepares `/app/data`, discovers
supplementary groups for mounted `/dev/dri` devices, and then starts Stash as a
non-root user. On SELinux hosts, label the capture bind mount for the container,
for example `/path/to/captures:/captures:ro,Z` with `docker run`.

## Capture Folder Layout

Stash expects one folder per game or category:

```text
Captures/
|-- Elden Ring/
|   |-- malenia-kill.mp4
|   `-- erdtree.png
|-- Cyberpunk 2077/
|   `-- night-city.jpg
`-- Hollow Knight/
    `-- radiance.webm
```

Files are sorted newest-first by modified time. New files appear after the next background poll or manual refresh.

Supported formats:

```text
jpg jpeg png webp gif mp4 webm mov jxr avif heic heif
```

## Features

- Recent feed with pagination for large capture libraries.
- Game-grouped browsing based on top-level folders.
- Starred view backed by a local favorites JSON file.
- Full-screen lightbox for images and videos.
- Video controls for play/pause, seek, mute, fullscreen, and keyboard navigation.
- ffmpeg-generated thumbnails and video previews.
- Software/hardware rendering mode with hardware encoder detection where available.
- Disposable public share links that expire after 24 hours.
- Web settings for password, capture path, site URL, render mode, and hardware device.

## Sharing Outside Your Network

For temporary public sharing, run Stash behind an HTTPS tunnel or reverse proxy. A simple option is Cloudflare Tunnel:

```bash
cloudflared tunnel --url http://localhost:7117
```

Set your public tunnel URL in Stash settings so generated share links use the external URL.
Public site URLs must use HTTPS, except for localhost.

For a reverse proxy that terminates HTTPS, set:

```bash
TRUST_PROXY=1
SESSION_COOKIE_SECURE=auto
```

Only set `TRUST_PROXY` when the Node process is reachable solely through that
trusted proxy. Do not expose Stash directly to the public internet over plain HTTP.

Both settings can also be configured from **Settings → Security** in the web UI
and persisted to `config.json` in the active data directory. Environment variables always take precedence
when set — the UI displays a "managed by env" notice and disables the input in
that case. Changes saved through the UI require a server restart to take effect.

## App Environment Variables

| Variable | Default | Purpose |
|---|---:|---|
| `PORT` | `7117` | HTTP port used by the Node server |
| `STASH_DATA_DIR` | `<app>/data` | Absolute writable directory for config, sessions, and generated media |
| `NODE_ENV` | empty | Set to `production` for production runtime behavior |
| `TRUST_PROXY` | `false` | Express trust-proxy setting; set to `1` only behind a trusted reverse proxy |
| `SESSION_COOKIE_SECURE` | `NODE_ENV === production` | Session cookie secure mode: `true`, `false`, or `auto` |
| `REQUIRE_SETUP_TOKEN` | `true` | Require the first-run setup token before setup APIs work |
| `SETUP_TOKEN` | generated | Optional explicit first-run setup token |
| `MIN_PASSWORD_LENGTH` | `8` | Minimum length for new passwords |
| `MAX_PASSWORD_LENGTH` | `1024` | Maximum accepted password length |
| `SESSION_MAX_AGE` | `604800000` | Session lifetime in milliseconds |
| `ALLOW_INSECURE_SITE_URL` | `false` | Allow non-local `http://` public share URLs |
| `CAPTURE_CACHE_TTL` | `5000` | Filesystem scan cache TTL in milliseconds |
| `FILE_META_CACHE_LIMIT` | `500` | Max entries in the in-memory metadata cache |
| `PREGENERATE_THUMBS` | `true` | Enable background thumbnail and preview generation |
| `PREGENERATE_THUMBS_LIMIT` | unlimited | Max files processed per pregeneration pass |
| `PREGENERATE_CONCURRENCY` | `3` | Concurrent thumbnail/preview render workers, clamped from `1` to `8` |
| `RENDER_FAILURE_BACKOFF_MS` | `1800000` | Time to skip retrying the same failing media file and mtime |
| `NO_COLOR` | empty | Disable colored terminal output |

## Requirements

- Node.js 22 or newer. Node.js 22 and 24 are tested in CI.
- ffmpeg and ffprobe available on `PATH` for thumbnails, previews, and video metadata.
- Docker users do not need to install ffmpeg on the host; the image includes it.

### Hardware Encoding in Docker

Docker does not expose hardware encoders to containers by default. Use the
matching override when you want hardware preview rendering:

```bash
# NVIDIA
docker compose -f docker-compose.yml -f docker-compose.nvidia.yml up -d --build

# AMD / Intel on Linux through VAAPI
docker compose -f docker-compose.yml -f docker-compose.vaapi.yml up -d --build
```

For VAAPI, Stash discovers and tests every `/dev/dri/renderD*` device. Set
`VAAPI_DEVICE` to select one explicitly. Device group IDs are detected from the
mounted device; `VIDEO_GID` and `RENDER_GID` remain available as overrides.
If the app still reports software-only, check the startup log for the encoder
probe result; hardware mode intentionally falls back to software when ffmpeg cannot open a
hardware encoder.

Native macOS uses VideoToolbox when the installed ffmpeg build exposes a working
`h264_videotoolbox` encoder. Windows tests NVENC, AMF, and QSV; Linux tests
NVENC, VAAPI, QSV, and AMF in platform-preferred order.

JPEG XR (`.jxr`) thumbnails first use ffmpeg on every platform. Windows falls
back to the WIC JPEG XR codec when needed. Linux and macOS require an ffmpeg
build with a JPEG XR decoder; the original file can still be listed and served
when thumbnail decoding is unavailable.

## Security Model

- Passwords are hashed with bcrypt.
- Sessions are stored under the active data directory with private file permissions.
- Login attempts are rate-limited.
- Mutating requests require CSRF tokens.
- First-run setup requires a setup token by default.
- File access is restricted to the configured captures folder.
- File-serving routes only serve supported media extensions and reject symlinks that resolve outside the captures folder.
- Share tokens are random, scoped to one file, and expire after 24 hours.
- Public share files are served with no-store caching and rate limiting.
- Helmet sets security headers and a restrictive CSP.
- There is no upload endpoint.

Stash is designed for personal self-hosting. Put it behind HTTPS before exposing it outside your LAN.

## Development

```bash
npm install
npm start
```

Useful checks:

```bash
npm run check
npm test
npm run verify
npm run doctor
npm run smoke:media
docker build -t stash:local .
docker compose config
```

The test suite uses Node's built-in `node:test` runner and covers validation,
cross-platform runtime paths, encoder selection, probe caching, and the secured
first-run capability API. CI runs it on Windows, Ubuntu, and macOS with Node.js
22 and 24. The media smoke test creates temporary source media and verifies a
software thumbnail, preview, and ffprobe metadata without touching captures.
GPU release checks remain manual: verify NVENC/AMF/QSV on Windows,
VAAPI/NVENC on Linux, and VideoToolbox on macOS when matching hardware is
available.

### Terminal Output

Startup logs show the local URL, setup state, setup token when needed, render
mode, sharing status, and public-web security hints. Render logs emit one line
per file with an HW/SW badge, a compact capture path, and elapsed time — the
same format in Docker and interactive terminals. Pregeneration prioritizes
newest captures first and backs off temporarily from files that fail to render.
Set `NO_COLOR=1` to disable ANSI colors.

## Reset Setup

Stop the app, delete `config.json` from `STASH_DATA_DIR` (or `data/config.json`
when the variable is unset), and start it again. The setup wizard will run on
the next visit.

For Docker Compose, the config lives in the `stash-data` volume.

## Stack

- Node.js and Express
- Plain HTML, CSS, and vanilla JavaScript
- ffmpeg / ffprobe for media processing
- JSON files for local state
- Docker and Docker Compose for self-hosted deployment

## License

MIT
