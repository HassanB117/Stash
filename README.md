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
- **Docker-first hosting:** Run the Linux container or install on native Linux.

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

### Docker (recommended)

The x86-64 and ARM64 images use Node 24 on Debian and include FFmpeg, FFprobe and a
JPEG XR decoder. Stash runs as a non-root process, keeps state in a named volume,
and mounts captures read-only.

~~~bash
CAPTURES_PATH=/absolute/path/to/captures docker compose up -d
docker compose logs -f
~~~

Open http://localhost:7117, retrieve the first-run token from the logs, and
enter <code>/captures</code> as the capture path in setup.

### Native Linux

Install Node.js 22 or newer and util-linux (`/usr/bin/flock`). Put **ffmpeg** and **ffprobe** on the service's
`PATH`. Install your distribution's FFmpeg package, such as `sudo apt install
ffmpeg` on Debian or Ubuntu. Then run:

~~~bash
npm ci
npm run doctor
npm start
~~~

Open http://localhost:7117 and enter the token printed in the terminal. Choose
credentials, the absolute library path and a rendering preference. Keep the
library and state directory separate. Login, browsing and original-file sharing
work without media tools. Generated media and probe-based metadata require them.

### Hosting compatibility

Starting with v2.0.0, **native Windows and macOS hosting is discontinued**. Windows
and macOS desktop browsers and mobile browsers can still access a running server.
Docker Desktop may run the Linux container with a shared capture folder. See the
roadmap for verified combinations, and expect GPU support to depend on the host,
drivers and Docker runtime. Captures from game consoles, Windows and other
systems can still be imported and browsed on a Linux server.

## Docker configuration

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

The NVIDIA setup requires a working host driver and a configured NVIDIA container
runtime. AMD and Intel commonly use VAAPI. Stash checks each mounted
`/dev/dri/renderD*` candidate with a real encode. `VAAPI_DEVICE` selects a device.
`VIDEO_GID` and `RENDER_GID` can add device-group access when it differs from the
detected groups. The image includes the Intel media driver on x86-64. ARM64
acceleration depends on the board, host driver, device nodes and FFmpeg build.
Software rendering remains available whenever a hardware path is unavailable.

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

Linux candidates include NVIDIA NVENC, AMD or Intel VAAPI, Intel QSV, and AMD AMF
when supported by the installed Linux driver and FFmpeg build. Stash offers
encoders only after testing them. A saved encoder unavailable on the new host
falls back to automatic selection and then software.

### Background tasks

Open **Settings → Background Tasks** to follow library scans, legacy migration,
media rendering, metadata probes and cache cleanup. Render progress covers the
jobs that have entered the media queue so far. Scans and migration show their
own status when a total is unavailable.

**Pause media jobs** lets active media jobs finish and holds queued work until
you resume. Scans and metadata probes continue independently. Use **Retry failed
renders** to retry recent errors or **Rescan library** to reconcile capture storage.
The saved worker limit runs from 1 to 8 and takes effect immediately. **Media
diagnostics** shows available tools, qualified engines, recent output engines and
error summaries.

### Generated media cache

Stash stores new thumbnails and video previews under `STASH_DATA_DIR/media-cache-v2`.
Use a private, local Linux filesystem or a local Docker volume for state. One Stash
process owns each state directory. The kernel releases its lock when the process
exits. If startup reports another owner, stop the other instance or give it its
own state volume. Keep capture storage and state on separate directory trees.

Settings shows cache usage by category, including each entry's metadata, plus
temporary and retained legacy bytes. **Clear** removes generated entries in the
selected category across libraries. **Rebuild** clears that category and queues
available replacements for the configured library. Both actions ask for
confirmation. With background rendering enabled, later passes can refill a
cleared category. The compatible images category contains full-resolution JPEG XR previews.

### Upgrading a v1.5.0 media cache

Keep the old `thumbs/` directory inside your state volume. Stash inspects it
in the background on startup and during periodic maintenance. A reusable JPEG
or H.264 preview is copied into v2 after its filename, source revision, format,
dimensions and decoded image content pass verification. Same-stem collisions,
stale outputs, and uncertain matches go through normal background rendering.
Disabling `PREGENERATE_THUMBS` still allows verified imports. Replacements then
wait for an explicit rebuild or for background rendering to be enabled.

Settings and server logs report discovered and processed entries. Migrated
entries contain verified legacy bytes. Invalid and ambiguous entries are
subsets of those requiring regeneration. Ready counts entries for which every
candidate already has a validated replacement. Failed checks retry on a later
pass. Unmatched files remain available for review. Confirmed orphan counts
await mount-aware inventory in Phase 6.

Migration retains the legacy tree for rollback, including after successful
publication. Allow space for both trees. Keep `media-cache-v2/migration-v1/`
with the cache when restarting or moving the state volume. If the library is
offline or changes during inspection, Stash defers decisions until a later pass.
When relocating from a filesystem whose case behavior you have verified, the
relocation script accepts `--legacy-case sensitive` or `--legacy-case insensitive`
with `--apply`. With unknown case behavior, case-only matches are held for
regeneration.

### Grouped captures

By default, the gallery groups a PNG and JPEG XR when the files share an exact
stem and directory, have compatible timestamps and dimensions, and pass a
visual comparison. Inconclusive or ambiguous matches appear as separate items.
Verification runs in the background and rechecks changed sources.

A verified pair opens on its SDR PNG. Use **Capture format** in the lightbox to
choose the JPEG XR variant, then download or share the selected original.
**Settings → Group matching PNG and JPEG XR captures** switches between the
grouped gallery and individual files. Settings shows the gallery item count and
the original file count.

A star on either original appears as one favorite in the grouped gallery.
Starring or unstarring the group changes its grouped favorite. With grouping
off, the original files show their individual favorites again. Existing links
still download the original they were created for. A JPEG XR share can show a
generated JPEG from a verified companion. Its preview is prepared by background
work, so a new share may show a pending state briefly.

### Original media details

The lightbox shows size, dimensions when available, and clip duration. Open
**Details** to see codecs, frame rates, audio, color information and capture
date evidence. When you switch formats in a grouped capture, Details follows
the selected original. Stash leaves fields blank when the original provides
insufficient evidence, and still shows basic file details when probing fails.

### Capture dates

Stash sorts Recent, Games and Starred by capture date, using a manual correction,
then a recognized filename, then qualifying embedded capture metadata, then the
original file's modification time. The date in the lightbox opens the date editor.
It shows the detected date, its source and timezone when available, and the file
modification date. Save a correction or restore the detected date there.

Set **Settings → Capture timezone** to an IANA timezone such as `Europe/Paris`
when your capture filenames or camera metadata use that local clock. The default
is blank. Dates without a known timezone, including repeated and skipped local
times at daylight-saving transitions, fall back to the next source. You can add
`Z` or an offset such as `+02:00` when entering a correction. A correction with no
offset uses the configured timezone, or UTC if it is blank.

Date corrections live in `STASH_DATA_DIR/capture-dates.json` and leave originals
and generated media untouched. Include this file in state backups. Re-enter a
correction if you rename, replace or relocate its original. For grouped captures,
select an original format in the lightbox to edit that variant's date. The group
uses the strongest available date, with the PNG breaking ties.

### Library refresh and storage recovery

The gallery updates automatically as captures arrive, move or change. **Refresh**
requests an immediate rescan. Stash watches the library root and its game folders
where supported, and reconciles them periodically so missed events can recover.
New files become eligible for background previews after two observations of the
same physical signature. A writer that pauses and resumes later will trigger
another check and invalidate outputs from the earlier file revision.

If storage disconnects or a game folder becomes unreadable, the gallery keeps
the last available results for that configured library and displays a warning.
Originals and generated media still need an accessible, authorized original to
be served. Reconnect the storage or refresh after it returns. A populated root
that appears empty on a different mount or root identity is treated as offline.
If the replacement really is an empty library, confirm it by saving the capture
path again in Settings. The last available inventory is held in memory during
the running session.

### JPEG XR viewing

Stash renders JPEG XR thumbnails and full-resolution SDR JPEGs in the background.
The gallery uses thumbnails. The lightbox and public shares use the full-resolution
SDR preview and offer a separate original download. A JPEG XR file can still be
downloaded while its preview is pending or unavailable.

Stash tries a functional FFmpeg decode for qualified SDR JPEG XR inputs and falls
back to `JxrDecApp`. The Docker image bundles a pinned, checksum-verified build of
the maintained jxrlib fork and includes its license.
For a native Linux install, put a trusted compatible `JxrDecApp` on the service's
`PATH`, or build the same revision. A C compiler, `make`, `curl` and `sha256sum`
are needed at build time. Build tools stay out of the runtime image.

Untagged linear scRGB RGBA captures use the decoder’s native half-float or float
output and a highlight-compressing SDR tone curve. Previews are opaque. Custom ICC
profiles and unqualified pixel formats use a verified companion when available.
The original download remains available.
Run `npm run doctor` to exercise both the SDR and scRGB decoder paths.

~~~bash
# Debian or Ubuntu build prerequisites
sudo apt install build-essential curl ca-certificates
sh scripts/build-jpeg-xr.sh "$HOME/.local"
export PATH="$HOME/.local/bin:$PATH"
npm run doctor
~~~

Use a decoder build with current security fixes. The Debian security tracker
lists open vulnerabilities for its older packaged `jxrlib` source. Doctor
actually decodes a fixture and reports which path worked. A failed JPEG XR
decode leaves the original available and follows the rendering retry backoff.
[Pinned decoder source](https://github.com/mircomir/jxrlib/tree/0e9a58411bc876a2737963c54748cfc40744a326) · [Debian security tracker](https://security-tracker.debian.org/tracker/source-package/jxrlib)

## State and environment

Native Linux defaults to `data/` beside the app. Set `STASH_DATA_DIR` to an
absolute writable directory for a service install. Docker stores state and
generated media in `/app/data`. Keep that volume when recreating the container.

~~~bash
STASH_DATA_DIR=/var/lib/stash npm start
~~~

State directories are created with private permissions.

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
| **CAPTURE_CACHE_TTL** | 30000 | Periodic library reconciliation in milliseconds, minimum 1000 |
| **FILE_META_CACHE_LIMIT** | 500 | In-memory metadata cache entries |
| **PREGENERATE_THUMBS** | true | Background thumbnail and preview generation |
| **PREGENERATE_THUMBS_LIMIT** | unlimited | Files per pregeneration pass |
| **PREGENERATE_CONCURRENCY** | 3 | Default media worker limit, clamped to 1-8. Settings can save a new limit. |
| **RENDER_FAILURE_BACKOFF_MS** | 1800000 | Retry delay per failed cache revision, capped at 24 hours |
| **VAAPI_DEVICE** | Auto-detect | Override the Linux VAAPI render node |
| **VIDEO_GID** / **RENDER_GID** | Detected | Additional device-group IDs for Docker's runtime user |
| **NO_COLOR** | unset | Disable colored terminal logs |

Environment values override UI settings. The UI marks managed fields and asks
for a server restart after saved server-setting changes.

## Move a v1.5.0 library to Linux or Docker

1. Stop the old Stash instance and back up the entire active state directory.
   Transfer a copy of the backup and keep the original captures' folder structure,
   filenames and case. The backup includes credentials, session state, favorites,
   shares and generated media. Keep it private.
2. On Linux, restore that copy into a writable, separate `STASH_DATA_DIR`. For
   Docker, point `CAPTURES_PATH` at the restored captures and copy the backed-up
   state into the project's empty `stash-data` volume mounted at `/app/data`.
   Use the same Compose project for restore and startup.
3. Preview the relocation, then repeat with `--apply` after verifying the target.
   For native Linux, use the new absolute capture path. For Docker, use `/captures`.

~~~bash
STASH_DATA_DIR=/var/lib/stash node scripts/relocate-library.js --captures /srv/captures
STASH_DATA_DIR=/var/lib/stash node scripts/relocate-library.js --captures /srv/captures --apply
~~~

~~~bash
export CAPTURES_PATH=/srv/captures
docker compose build stash
# Restore into an empty state volume while the app is stopped.
docker compose run --rm --no-deps --user 0 --entrypoint /bin/sh \
  --volume /srv/stash-state-backup:/backup:ro stash -c 'cp -a /backup/. /app/data/'
docker compose run --rm --no-deps stash node scripts/relocate-library.js --captures /captures
docker compose run --rm --no-deps stash node scripts/relocate-library.js --captures /captures --apply
docker compose up -d
~~~

If the old capture root was an alias such as a mapped drive, supply the old
canonical root recorded by Stash as `--old-real-root PATH` on both runs. The
command remaps existing unexpired shares whose stored paths agree with that
root and a matching original in the destination. It preserves token and expiry.
Unresolved records remain in state. Restore missing files or correct the root
mapping before retrying. If `--apply` already changed the root and a retry needs
the original mapping, supply the old root explicitly. Existing URLs need their
original hostname to continue reaching Stash. If the browser origin changed,
sign in again.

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
npm run smoke:media -- --require-jpeg-xr
~~~

Doctor exits nonzero on unsupported native hosts, unsupported Node versions,
inaccessible state or captures, malformed configuration or missing FFmpeg tools.
Missing hardware or JPEG XR decoding produces a warning. For GPU problems, run
doctor as the account that runs Stash or inside the container, verify device
group access, and check the Settings hardware selection. Choose software while
working on the driver setup. On a moved library, check `CAPTURES_PATH`, the
configured in-container `/captures` path, and `PUID`/`PGID` before retrying setup.

CI is configured for Linux x86-64 and ARM64 on Node 22 and 24, and for Docker
media, health, runtime identity, read-only originals and persistence checks.
Actual GPU capability checks require hardware and are recorded separately.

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
