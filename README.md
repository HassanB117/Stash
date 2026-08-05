# Stash

**Your game captures, in one private gallery.**

Stash is a self-hosted archive for screenshots and video clips. Point it at a
capture library and get a fast, private web app for browsing, searching,
previewing, favoriting, and sharing the moments worth keeping. Original files
stay on your disk.

![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-339933?logo=nodedotjs&logoColor=white)
![Docker ready](https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)

## Why Stash

- **Private by default:** no cloud sync, uploads, analytics, hosted account, or
  database service. State is local JSON files.
- **A library built for captures:** Recent, Games, and Starred views; search;
  platform filters; game grouping; and large-library pagination.
- **A proper viewer:** full-screen image and video lightbox, metadata,
  keyboard navigation, playback controls, mute, seek, and fullscreen.
- **Fast media:** ffmpeg produces thumbnails, short video previews, and media
  metadata. Rendering failure backoff prevents a bad file from monopolizing work.
- **Selective sharing:** make an expiring public link for one capture, without
  exposing the rest of your archive.
- **Run anywhere:** Windows, Linux, and macOS are native targets. Docker is
  supported for Linux-based deployments.

| Area | Included |
| --- | --- |
| Library | Recent feed, Games library, Starred collection, game search, platform filters |
| Viewer | Images and video, lightbox, metadata, keyboard control, fullscreen |
| Media | Thumbnails, previews, ffprobe metadata, software fallback, hardware detection |
| Sharing | Random per-file links, 24-hour expiry, no-store responses, rate limits |
| Setup | Protected wizard, library-path validation, encoder probes, render recommendation |
| Security | bcrypt, sessions, CSRF, rate limits, safe paths, Helmet and CSP |
| Operations | Node runtime, Docker Compose, GPU overrides, health checks, doctor and smoke tests |

## Start in minutes

### Native Windows, Linux, or macOS

Install Node.js 22 or newer and make sure **ffmpeg** and **ffprobe** are
available on PATH.

~~~bash
npm ci
npm run doctor
npm start
~~~

Open http://localhost:7117. On a new installation, Stash prints a one-time
setup token in the terminal. Enter it in the setup wizard, then choose a
username, password, capture folder, and rendering preference.

Stash never moves, renames, uploads, or changes your originals. It keeps
configuration, favorites, shares, sessions, thumbnails, and previews in a
separate state directory.

### Media tools

Verify the media tools after installation:

~~~bash
ffmpeg -version
ffprobe -version
~~~

Common Linux installs:

~~~bash
# Debian / Ubuntu
sudo apt install ffmpeg

# Fedora
sudo dnf install ffmpeg

# Arch
sudo pacman -S ffmpeg
~~~

On macOS, Homebrew users can install ffmpeg with <code>brew install ffmpeg</code>.
On Windows, install a trusted ffmpeg build and add its <code>bin</code>
directory to PATH.

Missing media tools do not block login, browsing, setup, or sharing. Features
that require them provide a clear error and can recover once the tools are
installed.

## Docker

The Docker image uses Node 24 Alpine and contains ffmpeg. It runs Stash as a
non-root process, stores state in a named volume, and mounts captures read-only.

~~~bash
# Linux / macOS shell
CAPTURES_PATH=/absolute/path/to/captures docker compose up -d
docker compose logs -f
~~~

~~~powershell
# PowerShell
$env:CAPTURES_PATH = 'C:\Captures'
docker compose up -d
docker compose logs -f
~~~

Open http://localhost:7117, retrieve the first-run token from the logs, and
enter <code>/captures</code> as the capture path in setup.

### Docker permissions

Set **PUID** and **PGID** when UID/GID 1000 cannot read the host capture
directory:

~~~bash
PUID=$(id -u) PGID=$(id -g) CAPTURES_PATH=/srv/captures docker compose up -d
~~~

At startup, the container validates the IDs, updates its runtime user, repairs
ownership of <code>/app/data</code> only when the requested identity changes,
adds detected GPU-device groups, and then drops privileges. It warns if the
runtime user cannot read <code>/captures</code>.

On SELinux hosts, use a labeled Docker bind mount such as
<code>/srv/captures:/captures:ro,Z</code>. Docker Desktop must be allowed to
share the chosen capture folder on Windows or macOS.

| Docker variable | Default | Description |
| --- | ---: | --- |
| **STASH_PORT** | 7117 | Published host port |
| **CAPTURES_PATH** | ./captures | Host folder mounted at <code>/captures</code> |
| **PUID** / **PGID** | 1000 / 1000 | Docker runtime identity |
| **SESSION_COOKIE_SECURE** | auto | Secure-cookie mode |
| **TRUST_PROXY** | false | Trust proxy headers only behind a trusted proxy |
| **REQUIRE_SETUP_TOKEN** | true | Require a first-run setup token |

### Docker GPU rendering

~~~bash
# NVIDIA
docker compose -f docker-compose.yml -f docker-compose.nvidia.yml up -d --build

# AMD or Intel on Linux through VAAPI
docker compose -f docker-compose.yml -f docker-compose.vaapi.yml up -d --build
~~~

For VAAPI, Stash checks every mounted <code>/dev/dri/renderD*</code> device and
only advertises it after a synthetic encode succeeds. **VAAPI_DEVICE** selects a
specific device; **VIDEO_GID** and **RENDER_GID** override detected group IDs.
Hardware failure is never fatal: software rendering stays available.

## Library structure

Use one top-level folder per game or category:

~~~text
Captures/
|-- Elden Ring/
|   |-- malenia-kill.mp4
|   \-- erdtree.png
|-- Cyberpunk 2077/
|   \-- night-city.jpg
\-- Hollow Knight/
    \-- radiance.webm
~~~

Files are sorted newest first. New captures appear after background refresh or
a manual refresh. Supported file types:

~~~text
jpg jpeg png webp gif mp4 webm mov jxr avif heic heif
~~~

## Rendering

Stash recommends hardware only after a real encoder test. Use setup or Settings
to choose software or a tested encoder. Encoder probes have a five-minute cache,
so a newly installed tool or changed device is discovered without a restart.

| Platform | Encoder candidates |
| --- | --- |
| Windows | NVENC, AMD AMF, Intel QSV |
| Linux | NVENC, VAAPI, Intel QSV, AMD AMF |
| macOS | VideoToolbox |

VideoToolbox uses compatible H.264 output at 1 Mbps with yuv420p. JPEG XR first
uses ffmpeg everywhere; Windows may fall back to WIC. Linux and macOS need an
ffmpeg build with a JPEG XR decoder for generated thumbnails.

## State and environment

By default state lives in <code>data/</code> beside the app. Existing
installations therefore need no migration. Set **STASH_DATA_DIR** to an
absolute writable directory for service-style deployments:

~~~powershell
$env:STASH_DATA_DIR = 'C:\Users\Alex\AppData\Local\Stash'
npm start
~~~

~~~bash
STASH_DATA_DIR=/var/lib/stash npm start
~~~

On POSIX, state directories are created with private permissions.

| Variable | Default | Description |
| --- | ---: | --- |
| **PORT** | 7117 | HTTP port |
| **STASH_DATA_DIR** | app-local data | Absolute state directory |
| **NODE_ENV** | unset | Use production in production |
| **TRUST_PROXY** | false | Express proxy configuration |
| **SESSION_COOKIE_SECURE** | environment dependent | true, false, or auto |
| **REQUIRE_SETUP_TOKEN** | true | Guard the setup APIs |
| **SETUP_TOKEN** | generated | Explicit first-run token |
| **MIN_PASSWORD_LENGTH** | 8 | Minimum password length |
| **MAX_PASSWORD_LENGTH** | 1024 | Maximum password length |
| **SESSION_MAX_AGE** | 604800000 | Session lifetime in milliseconds |
| **ALLOW_INSECURE_SITE_URL** | false | Allow non-local HTTP share URLs |
| **CAPTURE_CACHE_TTL** | 5000 | Capture scan cache in milliseconds |
| **FILE_META_CACHE_LIMIT** | 500 | In-memory metadata cache entries |
| **PREGENERATE_THUMBS** | true | Background thumbnail and preview generation |
| **PREGENERATE_THUMBS_LIMIT** | unlimited | Files per pregeneration pass |
| **PREGENERATE_CONCURRENCY** | 3 | Workers, clamped to 1-8 |
| **RENDER_FAILURE_BACKOFF_MS** | 1800000 | Retry delay for failed render |
| **NO_COLOR** | unset | Disable colored terminal logs |

Environment values override UI settings. The UI marks managed fields and asks
for a server restart after saved server-setting changes.

## Secure sharing

Public sharing is deliberately narrow: each generated link addresses one file,
uses a random token, expires after 24 hours, and is rate-limited.

To share outside a private network:

1. Put Stash behind HTTPS through a trusted reverse proxy or tunnel.
2. Set the public HTTPS URL in **Settings -> Security**.
3. When TLS terminates at the proxy, set **TRUST_PROXY=1** and keep
   **SESSION_COOKIE_SECURE=auto**.

Only trust proxy headers if Stash is reachable solely through that proxy. Do not
expose a personal archive directly to the public internet over plain HTTP.

## Security model

- bcrypt password hashing and local server-side sessions
- setup token on a fresh installation
- CSRF protection for every mutation
- targeted rate limits for login, setup, file work, mutations, and public shares
- path traversal and symlink-escape rejection
- supported-media allowlist and no upload endpoint
- Helmet headers, restrictive content security policy, and no-store share files

## Diagnostics, tests, and CI

~~~bash
npm run check       # static project checks
npm test            # unit and API tests
npm run verify      # check plus tests
npm run doctor      # runtime, paths, media tools, and encoders
npm run smoke:media # temporary software thumbnail, preview, and metadata test
~~~

Doctor exits nonzero for unsupported Node, malformed configuration,
inaccessible state or captures, and missing media tools. Missing hardware is a
warning because software rendering is a complete fallback.

CI runs on Windows, Ubuntu, and macOS with Node 22 and 24. Every platform runs
ffmpeg-backed checks, doctor, tests, and the software media smoke test. Ubuntu
also builds and runs the container with default and custom runtime identities.
GPU checks remain manual: NVENC, AMF, and QSV on Windows; VAAPI and NVENC on
Linux; and VideoToolbox on macOS.

## Reset setup

Stop Stash and delete <code>config.json</code> from the active state directory:

- Native default: <code>data/config.json</code>
- Custom native state: <code>STASH_DATA_DIR/config.json</code>
- Docker Compose: the <code>stash-data</code> volume

Starting Stash again creates a new setup token. Your originals are untouched;
generated thumbnails and previews can always be regenerated.

## Stack

Node.js, Express, vanilla HTML/CSS/JavaScript, ffmpeg/ffprobe, local JSON state,
Docker, and Docker Compose.

## License

[MIT](LICENSE)
