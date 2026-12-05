# Stash architecture

This document preserves the v1.5.0 baseline (`82922a8`), records the implemented v2.0.0 backend and platform architecture ([2.0.0 roadmap](2.0.0%20ROADMAP.md)), and defines the planned v2.1.0 frontend and routing architecture ([2.1.0 design](2.1.0%20DESIGN.md) · [2.1.0 roadmap](2.1.0%20ROADMAP.md)). Docker is the recommended deployment and native Linux remains supported on x86-64 and ARM64. Native Windows and macOS hosting ended in v2.0.0. Stash preserves one configured capture library, a single-user Express app, local JSON state, a vanilla client, and background media workers.

The hosting policy applies to the server process. Windows and macOS desktop browsers and mobile browsers still access Stash. Docker Desktop may run the same Linux container, with test and support coverage only where documented. Game captures from Windows, Xbox, PlayStation, Nintendo Switch and other platforms retain the same media, filename and metadata handling regardless of the server host.

## Historical v1.5.0 system

| File or area | Responsibility |
| --- | --- |
| `server.js` | Express setup, authenticated settings and media routes, file-based sessions, config, favorites and shares, capture scans, version and Recent APIs, metadata, and startup and render timers. |
| `thumbs.js` | Cache paths, file-level pregeneration queue, FFmpeg image and video rendering, WIC fallback, hardware probing and fallback, temporary publication, render backoff, and image dimensions via FFprobe. |
| `lib/runtime.js`, `lib/validation.js` | Data and thumbnail paths, private-directory and process helpers, Node tooling probes, safe path resolution, password and share URL validation. |
| `term.js` | CLI banners, statuses, color-aware logs, and shortened paths. |
| `public/index.html`, `public/app.js`, `public/style.css` | Responsive gallery, tabs and filters, game drilldowns, lightbox, favorites, sharing and Settings. Styles use the existing dark HUD design and mobile overrides. |
| `public/common.js` | Same-origin CSRF fetch wrapper, app version badge, and shared video player. |
| `public/setup.html`, `public/setup.js`, `public/login.html`, `public/login.js` | Initial setup with a one-time token and render capability probe, plus login. |
| `public/share.html`, `public/share.js`, `public/expired.html`, `public/favicon.svg` | Public share and expired views and existing brand asset. |
| `package.json`, `package-lock.json` | Node 22+ floor, scripts, and locked Express, express-session, express-rate-limit, bcryptjs and Helmet dependencies. The server and browser report the version from the manifest. |
| `Dockerfile`, Compose overlays, `scripts/docker-entrypoint.sh` | Node 24 Alpine, FFmpeg/FFprobe, GPU support, health check, `/app/data` state, `/captures` read-only bind, UID/GID handling, device group access, and privilege drop. |
| `scripts/check.js`, `scripts/doctor.js`, `scripts/media-smoke.js`, `test/`, `.github/workflows/ci.yml` | JS syntax checks, local diagnostics, real temporary video smoke test, runtime/validation/setup tests, Windows/Linux/macOS matrix on Node 22 and 24, and Docker health, mount and identity smoke tests. |

### Startup, state, authentication, and sharing

`lib/runtime.js` resolves `STASH_DATA_DIR` or the app-local `data/` default. `server.js` verifies state-directory writability and serves `/healthz`, setup, login, and the authenticated app. The setup wizard validates a one-time token, CSRF token and capture path, tests available encoders, and creates `config.json`. Config carries the username, bcrypt hash, capture path, session secret, render settings and optional URL/security settings. The file-backed session store persists under `sessions/`. `session.secret` and `setup.token` support older or unconfigured state. Application JSON writes for config, favorites and shares use a private temporary file and rename. The session writer currently writes its per-session file directly.

Favorites are relative physical paths in `favorites.json`. Public tokens are random 64-character hex values with a 24-hour lifetime in `shares.json`. Current share rows contain `file_path`, optional stored `abs_path` and `root_real_path`, plus numeric timestamps. Existing links use `/s/:token`, `/s/:token/meta` and `/s/:token/file`. The file route resolves the recorded original and returns it with a private, no-store policy. Relative-only legacy rows resolve against the active library. Absolute rows with a root retain that root, including after a settings change. The hourly share cleanup handles expiry and malformed records independently of capture scans.

Helmet, CSP, secure-cookie and trusted-proxy settings, authenticated private routes, CSRF middleware for mutations, and route-specific rate limits provide reusable boundaries. Authenticated original/derivative routes check media extensions, source existence, and real path containment. Legacy absolute share rows without a recorded root need explicit compatibility tests and a trusted-root strategy before using them to serve a new derivative. The existing global HTTP error logger includes the original URL. Adding routes with public tokens requires reviewing log redaction. The setup wizard limits path checking with its token. Actual media access continues through the canonical resolver. The existing pages load Google Fonts when reachable and have local fallback font stacks.

### Scanning, rendering, and serving

1. The scanner reads one directory level of game folders and one level of media within each game. Up to eight game workers enumerate entries, and a `Promise.all` can submit a stat for every candidate within a single game. It retains regular supported files and sorts per game by `mtimeMs`.
2. `getCapturesSnapshot()` coalesces concurrent scans by configured root and caches results for `CAPTURE_CACHE_TTL` (default five seconds). A root read failure returns `{}`. Game and file failures are skipped. The resulting snapshot lacks scan health, size, file identity and a strong revision.
3. A configured server schedules a render pass on startup and every five minutes if pregeneration is enabled. A render mode update clears preview files and queues a follow-up pass. Setup completion and a capture path update do not directly initialize that timer or trigger a fresh render. Manual gallery refresh requests scans, while media GET routes only serve existing files.
4. The renderer walks the snapshot, checks cache existence, sorts work by newest filesystem time, caps the selected files, and distributes them across one active pass with one replaceable follow-up pass. A failure is remembered by relative path and mtime. A backoff for one output affects other outputs for the same source, and the finite pass limit can repeatedly select recent backoff entries ahead of older work.
5. Image thumbnails use a maximum 480-pixel bounding box. Video thumbnails seek to one second and retry at zero if the first attempt fails or produces no frame. Previews are up to two seconds, 480 pixels wide, silent, and encoded as H.264 MP4 with fast start. Current hardware candidates are NVENC, AMF, QSV, VAAPI and VideoToolbox on their supported platforms. Encoder detection runs a synthetic encode, caches results for five minutes and coalesces probes. A failed hardware preview encode retries in software.
6. `data/thumbs/<game>/<stem>.jpg` and `data/thumbs/<game>/<stem>_preview_480.mp4` omit the source extension and library. Work writes to `_tmp` and renames a nonempty output. The pass cleans old temporary files. Existing outputs are reused by existence and can survive edits, source replacement, or a library switch. A preview clear can overlap an active writer. The worker receives the lexical path sanitizer, while the HTTP routes check canonical source containment. Both paths need the same source authorization contract.
7. JPEG XR first runs through FFmpeg. Windows fallback invokes fixed PowerShell code with paths supplied in environment variables to decode via `WmpBitmapDecoder` and save a temporary PNG. This intermediate does not prove preservation of HDR values or a controlled tone map. The gallery uses a thumbnail where available and falls back to the original. The lightbox and public share use the raw JXR URL. There is no full-resolution conversion cache.

### Listing, metadata, and browser refresh

- `/api/captures` returns the whole map. `/api/captures/recent` merges the already-sorted per-game lists by repeatedly walking the games up to `offset + limit`. Equal timestamps follow the game iteration order. `/api/captures/version` reports capture count, game count and maximum mtime, so a same-count rename, old-file edit, or same-timestamp replacement can go unnoticed.
- `/api/file-meta` returns formatted size, video duration or image dimensions. Its in-memory entry limit defaults to 500, keyed by absolute path, mtime and size. Identical concurrent misses each launch a probe. Partial responses after probe failure are cached as successes. The browser also retains an unbounded path-keyed cache and can reuse stale or failed results across library switches and revisions.
- `public/app.js` loads config and favorites, the full gallery map, and a paged Recent slice. Every 30 seconds it polls the version summary and resets Recent to one page on changes. The active tab and a copied lightbox queue already survive many refreshes. Full grid replacement can lose scroll/focus and hovered playback. Missing game data exits the drilldown. The frontend drops favorites from its displayed set when their paths disappear and does not reload them on routine refresh.
- Recent renders 120 at a time. Game drilldown and Starred render all items. Intersection observers already defer game card art and video badge metadata. Hover lazily loads the video preview. Preserve these useful fetch patterns while measuring the cost of large DOM replacements and repeat probes.

## Phase 0 platform consolidation

### Platform inventory and change sequence

| Files | Current platform coupling and Phase 0 action |
| --- | --- |
| `thumbs.js` | Remove the `powershell.exe` path, embedded WPF `WmpBitmapDecoder` script, WIC intermediate, Windows dispatch and VideoToolbox factory. Keep functional encoder probes, common FFmpeg recipes, Linux device enumeration, NVENC, VAAPI, qualifying QSV or Linux AMF, and the software fallback. Replace JPEG XR fallback only after a Linux decoder works with a real fixture. |
| `lib/runtime.js`, `server.js`, `scripts/doctor.js` | Review platform labels and Windows-only chmod branches. Centralize the Linux host diagnostic for startup and doctor so an unsupported native host receives useful guidance before state initialization. Retain architecture and runtime reporting, `STASH_DATA_DIR`, existing settings/response fields, and useful process errors. A Linux process inside Docker Desktop follows the Linux runtime path. |
| `lib/validation.js`, `server.js`, `thumbs.js`, `term.js` | Use POSIX filesystem behavior for live paths. Review legacy separator normalization, drive/UNC paths, case differences and symlink containment at import and source boundaries. Preserve portable presentation helpers as needed. Never apply Windows-style normalization to an arbitrary live POSIX path or weaken canonical-root checks. |
| `public/index.html`, `public/app.js`, `public/setup.html`, `public/setup.js` | Remove VideoToolbox and unsupported encoder claims from copy, surface tested Linux capabilities and software fallback, and handle stored encoder IDs from a previous host. Preserve browser/player support and desktop/mobile layouts. |
| `Dockerfile`, `docker-compose.yml`, `docker-compose.nvidia.yml`, `docker-compose.vaapi.yml`, `scripts/docker-entrypoint.sh`, `.dockerignore`, `.gitattributes` | Qualify decoder packaging and both architecture builds. Review each APK or equivalent package against rendering, health checks, user/group handling and device support. Preserve `init`, `/app/data`, read-only captures, tested non-root identity and device passthrough. Change entrypoint commands and ownership handling only when required by the chosen base. Keep shell scripts LF. |
| `.github/workflows/ci.yml`, `test/runtime.test.js`, `test/setup-capabilities.test.js`, `test/validation.test.js`, `scripts/media-smoke.js`, `scripts/check.js` | Replace the native Windows/macOS matrix with Linux on Node 22 and 24. Remove obsolete encoder and WIC dispatch tests. Keep runtime bounds, Linux path/symlink checks, API protections, short-video fallback and probe coalescing. Add functional Linux JPEG XR and Docker amd64/arm64 checks, including state persistence and read-only mounts. |
| `README.md`, `docs/2.0.0 ROADMAP.md`, `docs/ARCHITECTURE.md`, `AGENTS.md`, future `docs/2.0.0 CHANGELOG.md` | Document Docker first, native Linux, platform-independent browser/client access, legacy host relocation, decoder and GPU installation/limits, and the breaking hosting change. Phase 11 handles release version references. |

Capture a v1.5.0 Linux and Docker baseline and build disposable backup/relocation fixtures before editing runtime code. Then qualify decoder and image candidates, simplify the server and rendering paths, and test container privileges and persistence. Verify both CPU architectures and document actual hardware capabilities before completing Phase 0. Leave cache schema migration, rendition routes, new grouping and date features, and the dashboards to their existing phases.

### Linux rendering and container constraints

The current Windows branch uses shared NVENC, AMF and QSV factories. The existing Linux branch already offers the same shared factories alongside VAAPI. Remove native Windows dispatch and assess each Linux encoder against available builds, drivers, device permissions and actual encoding. AMD and Intel have a Linux VAAPI path and NVIDIA has the NVENC path to qualify. An AMF listing alone proves neither Linux runtime support nor a working driver. Preserve the synthetic encoder probe, explicit device selection, sensible auto-selection and software retry on encode failure. With no usable GPU, software thumbnails and previews remain available. Track hardware validation separately from required software coverage.

The Phase 0 image uses Debian Trixie. Its FFmpeg package lists NVENC, VAAPI and QSV in the tested amd64 image. The Alpine prototype decoded JPEG XR but its packaged FFmpeg lacked NVENC. Debian retains the NVIDIA Compose path alongside VAAPI without requiring two runtime images. The image installs the Intel media driver conditionally on x86-64, uses Mesa VA drivers on both targets, grants device group access through `groupadd` and `usermod`, and drops privileges with `gosu`. Verify `/dev/dri/renderD*` and relevant NVIDIA devices under default and custom `PUID`/`PGID` on real Linux GPU hosts. Keep generated outputs and configuration in `/app/data` and `/captures` read-only. The Docker smoke test exercises identity, supplemental groups, health, fallback, relocation and media persistence independently of hardware success.

### Relocating v1.5.0 state from an existing host

1. Document stopping the source instance, taking a private backup of the entire active state directory, and preserving the original capture tree with its relative folder names. Copy state into the target Linux path or `/app/data` volume before running any migration. Configure the target capture root, such as `/captures`, while preserving account credentials, configuration keys, session secrets and valid security settings. The instance owner must also retain the existing public URL or arrange routing to the new instance for already-issued URLs.
2. Detect relocated capture roots explicitly. The current config stores `capturesPath`, while shares created by v1.5.0 can store `abs_path` and `root_real_path`. The existing resolver uses the stored absolute entry when present, so changing the configured capture folder alone cannot restore those shares. Plan an authorized, idempotent remap of old canonical root to new root using known path semantics and stored relative paths. Require the old absolute path to agree with the legacy root and relative path when those fields exist. Re-resolve the proposed target under the new canonical root, verify the original exists and that containment holds, preserve token and expiry, and publish state atomically. Keep relative-only rows on their existing scoped path. Retain unresolved or ambiguous rows and surface a diagnostic. Never match by basename or silently fall back from an absolute record with insufficient provenance.
3. Preserve physical relative favorites and verify separator/encoding behavior and case collisions. Distinguish imported legacy notation from valid Linux names. Preserve the `thumbs` tree byte-for-byte wherever possible. Phase 0 relocation should retain cached bytes and information that helps prove provenance. Phase 2 decides which thumbnails and previews meet the reuse rules under the new library identity.
4. Verify with Windows drive and UNC paths, macOS absolute paths, case and Unicode edge cases, Linux and Docker mount path changes, default/custom UID/GID, stale hardware selections, and valid/expired/missing/out-of-root share fixtures. Keep browser session caveats explicit when the public hostname, scheme or secure-cookie settings change. Document recovery from the backup and provide a path for records whose original location cannot be established safely.

## Proposed v2.0.0 data flow

```text
Configured capture root (read access)
  → scanner and health-aware physical inventory
  → metadata and date evidence → logical captures → revisioned gallery APIs
  → inventory changes → background job scheduler
                      → cache migration / renderers / bounded cleanup
                      → atomically published derivatives in app state

Private and public media routes → source authorization → original or published artifact
Settings → authenticated status and controls → scheduler, scanner and cache
```

### Physical identity and cache schema

- A physical record includes a stable library namespace, normalized relative path with the extension, type and source stat signature. Use actual size and high-resolution modification/change times and `dev`/`ino` where meaningful. For filesystems that cannot distinguish replacements through stats, document the limits and consider targeted content evidence on suspicious changes. Scan, serve, and render must agree on the same definition. Use content evidence where needed to substantiate migration reuse.
- Derive the library namespace from a versioned canonical-root identity and preserve any persistent association needed across restart. Investigate root replacement and unreliable network identifiers separately from file revisions. Treat a new configured root as a new namespace, regardless of overlapping paths. Never present a previous root's artifacts for the same relative path. Keep authorization tied to the intended library or the share's recorded original.
- Use opaque disk-safe hashes of the complete identity and category recipe, including cache schema and pipeline versions. A thumbnail depends on still extraction, scale and output settings. A preview depends on its encode/filter policy. A JXR rendition depends on decoder constraints, target profile and tone map. Keep account settings, concurrency, grouping, and dates out of output identities when they leave the rendered bytes unaffected. Record actual encoder or decoder used separately from the recipe, and ensure an approved software fallback remains compatible with the selected preview policy.
- Place v2 under a managed cache root in `STASH_DATA_DIR`, separate from v1.5.0's `thumbs` tree. Persist a version marker and enough source, recipe and artifact metadata to validate and account for everything. Prefer bounded per-item manifests or sharded indexes over rewriting the entire index for each output. Check generated roots for overlap with capture storage and reject symlink or junction redirection during mutation. Use strict generated-root enumeration and file type/ownership checks.
- Render to unique temporary files on the destination volume. Apply category-specific structural validation and expected codec/dimensions where relevant. Revalidate the source signature before publication. Publish the artifact and expose a manifest or commit marker last so readers ignore incomplete transactions. Prefer immutable output keys and generation-aware invalidation. Coordinate clear/rebuild with active workers so completed stale work cannot resurrect a cleared category. Keep bounded temp recovery for restarts.
- Use media URLs carrying an opaque revision or private revalidation policy so cached browser responses follow generated media updates. Keep public token routes `no-store`. A supplied cache key never substitutes for resolving and authorizing the associated source. Cache lookup should use indexed metadata and avoid FFprobe or scans on the media GET hot path.

### Legacy cache migration and cleanup

1. Open the v2 store and scan the legacy `thumbs` tree with path containment and inventory limits. Start browsing and serving originals independently. Use Phase 0's relocation evidence when a v1.5.0 library changes host or mount path. Reverse-map the exact old thumbnail and preview naming rules against a complete physical inventory before grouping. Identify collisions across extensions, case and path equivalence using known source filesystem semantics for legacy imports. Treat legacy subpaths and unusual endings as untrusted inputs.
2. For a single candidate, validate file structure and plausible relation between artifact time and actual source time. Check dimensions, aspect, duration, codec, pixel format, flags and known v1.5.0 recipe behavior appropriate to the artifact. Historical render settings usually cannot be reconstructed from today's config alone. Confirm identity using trustworthy local provenance when available, or compare normalized source/output image or frame samples with validated thresholds. For previews, source correlation supplements the container/stream checks. Bound the cost and compare reuse with fresh encoding. A timestamp, recipe match, or filename by itself leaves the source uncertain.
3. Copy plausible artifacts to v2 staging, validate and publish, then record the per-entry outcome atomically. Use deterministic keys and recover from an artifact published before its journal entry. Schedule regeneration for ambiguous, invalid, and unprovable entries. Keep legacy collision entries until every applicable replacement has been validated. Keep legacy orphans visible for separate, confirmed cleanup when no replacement can exist. If the capture root becomes unavailable, suspend provenance and orphan decisions and resume after a complete reconciliation.
4. Record discovered, processed, reused, regeneration-required, ambiguous, invalid, orphaned, and failed counts. Track retries and regeneration completion independently from the first migration decision. Release design needs an explicit, safe retirement rule and a way to distinguish rollback retention from reclaimable data. Operators should see legacy and temporary bytes during coexistence.

### Inventory, watching, and jobs

- Publish health and inventory separately. `healthy`, `partial` and `unavailable` are useful states, with empty recorded as a valid count when the root is trustworthy. On failure keep the last successful inventory for the same root where safe, mark it stale, and leave authorization and original existence checks in place. An unavailable new root must not inherit a previous root's view. Decide whether an atomically persisted, versioned last-good snapshot is justified to support restart during an outage. Avoid storing secrets in any inventory.
- A successful directory read can expose a bare mountpoint after a network unmount. Compare available root/mount signals and use conservative deletion deferral when an established nonempty root suddenly reads empty or mostly disappears. Require reliable positive evidence or explicit confirmation for ambiguous cleanup. Separate mount health from the revision so recovery and warnings can change independently of capture count. `fs.watch` is a low-latency hint and periodic reconciliation is necessary for SMB, NFS and bind-mounted environments. [Node filesystem watching](https://nodejs.org/api/fs.html#fswatchfilename-options-listener) · [Docker bind mounts](https://docs.docker.com/engine/storage/bind-mounts/)
- Capture a scan generation and root at start. Publish valid snapshots in generation order. Bound global enumeration/stat concurrency, deduplicate queued events, debounce bursts, and require quiet or stable stats before dispatching newly observed media. Recheck signatures after subprocess work. Results include an opaque revision of authoritative, deterministically ordered physical and logical fields. Use it in page responses so the client can reject mixed-revision loads. Index the global and per-game sort orders once per snapshot if baseline profiling justifies it.
- Use a bounded process-local scheduler with pending and running maps keyed by category and immutable cache identity, independent retries and actionable failure reasons. Dispatch on stable scan events and admin intents. Persist durable migration decisions and reconstruct missing render work from inventory/cache at restart. Detect another instance using the same writable state directory and decide whether to reject it with a recoverable ownership lock or coordinate with per-entry claims and fencing. Document stale-lock recovery and test against PID reuse and network filesystem semantics where relevant.
- Track scanning, migration, media categories, metadata and cleanup using real counters and timestamps. Record current worker use, tool/engine choice and fallback, and bounded recent errors. Stage labels should distinguish inventory, migration checks and completed renders. Define overall queue progress with a stable batch denominator and show genuinely unknown totals as indeterminate. Status polls read recorded state and cached statistics. Explicit admin actions are authenticated, CSRF-protected and rate-limited.

### JPEG XR and HDR

The earlier v1.5.0 audit verified the legacy WIC fallback with a synthetic SDR fixture after direct decoding failed on that host's FFmpeg build. This is historical evidence for the path being removed. Phase 0 must verify the Linux replacement with real decoding and a successful thumbnail. Phase 3 must qualify the high-precision intermediate and tone mapping against known SDR and HDR fixtures. Distinguish missing tools, unsupported formats, decode errors, and actual output capabilities.

| Platform | Proposed decoder path and remaining evidence |
| --- | --- |
| Native Linux | Try verified FFmpeg support, then a trusted `JxrDecApp` or compatible Linux tool. The earlier package audit identified Debian `libjxr-tools` for amd64 and arm64. Qualify maintenance and patch availability, binary and format compatibility, and actual intermediate formats for SDR and HDR. |
| Docker | Node 24 on Debian Trixie Slim. `scripts/build-jpeg-xr.sh` builds a checksum-pinned revision of the maintained jxrlib fork. The runtime image copies only `JxrDecApp` and its license from the build stage. |

Both the musl Alpine prototype and the glibc Linux prototype built and decoded the synthetic 32×24 SDR fixture. The build pins jxrlib 1.4.7 at `0e9a58411bc876a2737963c54748cfc40744a326` and verifies the source archive checksum. The distro `libjxr-tools` option was excluded because Debian's tracker flags open vulnerabilities in the packaged source. Track fixes in the fork and update the revision, checksum and tests together. On Linux the external decoder runs with an address-space limit, file-size limit, wall-time limit and bounded diagnostics. The generated `lib/fixtures/jpeg-xr-sdr.jxr` fixture uses FFmpeg `testsrc=size=32x24` converted to 24-bit BGR BMP and the pinned fork's `JxrEncApp -c 0`. It contains synthetic pixels suitable for redistribution. [Pinned decoder source](https://github.com/mircomir/jxrlib/tree/0e9a58411bc876a2737963c54748cfc40744a326) · [Debian security tracker](https://security-tracker.debian.org/tracker/source-package/jxrlib)

Classify color from source pixel format, profile/primaries, transfer and applicable HDR metadata. Use a high-precision intermediate with a tested interpretation for linear scRGB or other genuinely identified sources. Validate SDR tone mapping in linear light and convert/tag the result for SDR browser use. Check highlight behavior, neutral colors, dark values, dimensions, orientation and aspect ratio with reference outputs. Keep unknown dynamic range explicit. Investigate browser HDR delivery with a verifiable color-managed path and qualified hardware before adding an HDR viewing claim. Microsoft's capture color documentation remains relevant when interpreting source files made on Windows. [Microsoft Advanced Color](https://learn.microsoft.com/en-us/windows/win32/direct3darticles/high-dynamic-range) · [FFmpeg filters](https://ffmpeg.org/ffmpeg-filters.html#tonemap)

Give thumbnails and full-size compatible images independent cache policies. Let the private viewer use a verified companion where appropriate. Public tokens stay scoped to a single original and its derivative. If a verified companion contributes pixels to the shared visual representation, validate the relationship and scope before publishing the derivative and keep sibling originals private. Preserve `/s/:token/file` and add an explicit original download action. Show a pending or unsupported state when compatible pixels are unavailable.

### Capture grouping, dates and metadata

- Derive logical records from the physical inventory. Match exact same-directory PNG/JXR stems and require timestamp or capture identifier agreement with corroborating dimensions, tags or content evidence. Use the browsing PNG as the primary SDR presentation for verified pairs. Where evidence is inconclusive, retain independent items. Keep variant IDs for downloads and shares. Compute logical favorites from existing relative paths, and consider explicit group-level state for new grouped actions so prior per-file favorites can survive an off/on toggle. Verify grouped unstar semantics and active versus dormant library favorite behavior before choosing a persistence change.
- Store the logical `capturedAt`, source, confidence and platform evidence alongside physical `mtime`. Manual overrides are scoped to library and stable capture/variant identity and stored in local state, with a reset to detected date. Decide whether an override follows a renamed source only with sufficient identity evidence. Sort on effective dates and a portable, deterministic tie-breaker. Keep actual filesystem times in source and cache signatures.
- Implement platform-shaped filename parsers. The brief supplies Steam clip and screenshot, Xbox, and Switch export examples. Published Steam Deck acquisition reproduces the Steam screenshot `YYYYMMDDHHMMSS_<n>.jpg` shape. Nintendo Switch acquisition research and capture service reverse engineering support the timestamp prefix, with an additional collision ID in the standard Album filename. Treat `_c` as an export-style variant to substantiate. Valve describes exporting MP4 clips independently of the initial capture. Confirm whether exported clip filenames encode recording or export time and compare Steam, Xbox and Switch samples from devices set to known zones. The tracked repository contains no representative capture corpus. Acquire anonymized examples before generalizing ambiguous numeric or 12-hour PC formats. [Steam Deck acquisition research](https://dfrws.org/wp-content/uploads/2024/03/Well-Played-Suspect-Forensic-examination_2024_Forensic-Science-Internati.pdf) · [Nintendo Switch acquisition research](https://www.sciencedirect.com/science/article/pii/S2666281721000044) · [Switch capture service observations](https://switchbrew.org/wiki/Capture_services#AlbumFileDateTime) · [Valve Game Recording](https://store.steampowered.com/gamerecording) · [Nintendo capture support](https://en-americas-support.nintendo.com/app/answers/detail/a_id/22343/~/how-to-capture-and-view-screenshots-on-nintendo-switch)
- Parse explicit UTC or offsets directly. Use user-configured IANA timezone for recognized timezone-less formats where evidence supports local wall time. Default unresolved interpretation to reliable embedded metadata or filesystem `mtime`, and make the selected source visible. Check calendar components without rollover, reject DST gaps and ambiguous repeated times without disambiguating evidence, and test plausible platform/date ranges and future tolerances. Never infer UTC from a digit pattern alone.
- Share one bounded FFprobe service across file detail, date enrichment, and migration checks where practical. Narrow subprocess fields and enforce latency, output and concurrency limits. Normalize valid values into typed API fields and preserve the current formatted fields while the UI migrates. Distinguish measured average and nominal frame rate, stream and container bitrate, and unknown source characteristics. Extract trusted EXIF, QuickTime or other format-specific capture metadata where the tool exposes it. For JXR, use source-level codec information when available. Coalesce by physical signature and allow negative results to expire so installing tools or correcting files can recover.
- Preserve the current app's tab, game, scroll anchor, and active lightbox/player. Reconcile gallery pages by stable identity and snapshot revision. Use lightbox metadata requests keyed by selected original and source revision, including stale-response guards. Add incremental game rendering after measuring. Design a mobile technical-details disclosure and a task dashboard based on the current Settings modal, with polling limited to when it is visible.

## Implemented Phase 1 cache

`lib/cache-identity.js` hashes the configured and canonical library paths, root device and inode, full canonical relative filename, source device and inode, size and nanosecond mtime/ctime, category, schema and render recipe. A remount with different identifiers safely produces new keys. Filesystems that report identical identifiers and timestamps for different same-size bytes cannot distinguish that replacement through stats alone. Files from a retired library retain their namespace.

`lib/background-jobs.js` coalesces pending and running jobs and bounds workers and failure retention. The preview recipe includes the active render policy and the device when hardware is selected. Each receipt records the actual decoder or encoder, including software fallback. `thumbs.js` pins the source file descriptor for the subprocess, checks the source again after rendering and compares the category generation before publication.

`lib/media-cache.js` owns `media-cache-v2/{thumbnail,preview,rendition}/<key>/`. A single directory rename publishes the output and JSON receipt together. `lib/cache-files.js` verifies streams with FFprobe and records artifact size, stat identity and SHA-256. A changed artifact can be requalified by its digest during maintenance. Reads pin the published file descriptor and support HTTP byte ranges. Private responses revalidate against an ETag that includes the source/recipe key and artifact digest. A kernel flock on the state directory fences other Stash servers and is released on process exit, including SIGKILL. State must support local Linux flock and same-filesystem atomic rename. Cache traversal uses pinned directories, checks Linux mount IDs, and excludes redirected directories. Operators should keep the state directory private to the Stash runtime account.

Periodic maintenance reclaims abandoned stages and invalid objects. It retires a superseded revision when the current source has a published replacement. Confirmed orphan classification accepts a current, healthy, mount-verified complete inventory for the same namespace and rechecks source absence. Phase 6 will supply that proof. Current scans have no orphan-deletion authority. The v1.5.0 tree contributes read-only size statistics during migration. Settings cache controls operate across namespaces within the selected category. Clearing fences pending and running work, and rebuilding queues replacements for the configured library. Status reads serve the last measured snapshot.

## Implemented Phase 2 migration

`lib/cache-migration.js` discovers legacy files through open directory descriptors and builds a reverse index from the two-level physical library. A failed directory read, changing inventory or unavailable root defers the pass. Migration compares both exact and potentially colliding names. An explicit relocation case policy is scoped to the destination library namespace and legacy directory identity.

A versioned, atomically replaced decision per legacy name lives under `media-cache-v2/migration-v1/`. Its evidence includes the legacy stat revision, case policy, collision state and candidate v2 keys. A migrated v2 receipt carries the same evidence token. This lets a restarted worker recover a publish that preceded its journal write. The worker yields between files and shares the renderer's job identity, concurrency budget, source descriptor pinning, generation checks and atomic publication. Settings reads recorded counters. The inventory caps legacy media and physical files at 250,000 per pass. A legacy object over 32 MiB goes through normal regeneration.

`lib/legacy-media.js` validates the staged artifact with FFprobe and compares decoded 48×48 RGB frames against the current source. A preview must be a compatible silent H.264 MP4 with fast start, matching frame rate, dimensions and duration, and an identifiable software encoder. At most 240 frames are accepted. Each compared frame must average at most three intensity levels of absolute error per channel with a maximum of 36. The content must include spatial detail. The thresholds favor regeneration for uncertain matches. JPEG XR inputs can use the existing bounded SDR decoder. Visual corroboration can qualify equivalent rendered content from captures that look alike. Legacy files remain available throughout migration and rollback.

## Implemented Phase 3 JPEG XR viewing

The JPEG XR reader checks the container signature, dimensions, orientation, pixel GUID and embedded ICC tag before conversion. Qualified integer SDR uses FFmpeg when a decode produces a valid JPEG of the expected dimensions, with the pinned `JxrDecApp` as fallback. For untagged linear scRGB RGBA, `JxrDecApp` writes uncompressed TIFF in the source sample precision. The application reads float32 directly and widens half-float samples itself. The decoder's half-to-float32 TIFF conversion shifted samples in the reference fixture. JPEG previews use the RGB samples and are opaque.

The tone curve preserves the linear RGB channels up to a peak of 0.75 scRGB (60 nits). It applies a smooth highlight shoulder above that threshold and scales the channels together before converting to sRGB. This preserves hue within the display gamut and separates bright patches. The source's original bytes remain available. Captures with custom ICC profiles or unqualified pixel formats have an unavailable preview and an original download. The app reports SDR previews. Chrome’s AVIF and JPEG XL support offers a future HDR delivery path. The browser’s `dynamic-range` media query can signal display capability, and end-to-end display validation would still be needed. [Chrome HDR image formats](https://developer.chrome.com/blog/jpeg-xl-in-chrome?hl=en) · [Chrome display capability queries](https://developer.chrome.com/docs/css-ui/migrate-hd-color?authuser=48) · [Microsoft scRGB reference](https://learn.microsoft.com/en-us/windows/win32/direct3darticles/high-dynamic-range) · [Pinned decoder source](https://github.com/mircomir/jxrlib/tree/0e9a58411bc876a2737963c54748cfc40744a326)

The synthetic scRGB fixture uses eight vertical patches in a 640×360 little-endian uncompressed TIFF with four half-float channels and alpha 1. The RGB patch values are black, neutral levels 0.18, 0.75, 1, 2 and 6, followed by (2, 1, 0.25) and (0.3, 0.05, 0.8). The pinned encoder creates `jpeg-xr-scrgb.jxr` with `JxrEncApp -i patches.tif -o jpeg-xr-scrgb.jxr -c 25 -q 1 -a 2`. Regression tests check neutral patch centers after rendering and the highlight curve's saturated-color behavior. The fixture has synthetic content suitable for redistribution.

Renditions reuse the Phase 1 worker bounds, generation fencing, backoff and atomic cache. The JPEG XR thumbnail recipe is bumped independently of other thumbnail recipes. Migration retains old JPEG XR bytes and schedules fresh color-qualified outputs. Public rendition lookups resolve the token's original and use a private no-store policy. Phase 4 uses verified companion evidence for private previews and token-scoped JPEG derivatives.

## Implemented Phase 4 capture grouping

`lib/capture-groups.js` verifies pairs in the background. A candidate requires an
exact case-sensitive stem in one directory, one PNG, one JPEG XR, and source
mtimes within two seconds. The PNG must have 8-bit samples and compatible color metadata. The verifier checks source and oriented dimensions,
then compares 64×64 RGB samples from the PNG and the qualified JPEG XR thumbnail.
It uses luminance and edge correlation, with a path for tone curves that preserve
local contrast order across the image. A chroma check rejects color conflicts.
Low-detail or inconclusive results remain independent. A bounded decision cache
stores positive and negative evidence by the library namespace and the two
physical signatures. Failed checks retry after backoff. Publication checks the
current source signatures. Before using a companion for a request, the server
also checks that the directory stamp matches the complete scan.

The gallery opts in to the logical projection with `view=gallery`. Config
controls grouping, which defaults to enabled. The PNG is the primary gallery
item and the JPEG XR remains a selectable original. Verified pairs skip
redundant JPEG XR generation during general pregeneration. Separate background
work prepares a compatible JPEG for an active share when needed. The JPEG's
cache identity includes both the shared original and the verified PNG
revision. A private request can use the verified PNG directly. A public token
gets only its original or its generated JPEG. Existing physical API calls and
download endpoints keep their original ownership rules.

Grouped favorites live in `group-favorites.json` under app state. A group
inherits the star on either original until explicitly overridden. Switching
grouping off reveals the individual stars from `favorites.json`. Overrides are
scoped to the library namespace and the exact two variant paths.

## Implemented Phase 5 capture dates

`lib/capture-dates.js` projects a logical `capturedAt` with date source,
confidence, detected fallback, and capture-platform evidence. Physical `mtime`
and the signed original identity continue to drive cache validation. Exact
filename rules cover Steam, Xbox-style exports, Nintendo Switch Album and `_c`
exports, and observed PC clocks. A matching capture in an Xbox Series-labelled
directory uses the UTC convention observed in the backup. Other clock readings
without an explicit offset require the configured IANA library timezone. The
parser rejects nonexistent and repeated local times, impossible and implausible
dates, and ambiguous numeric date order without exporter context.

`lib/media-probe.js` uses a shared, bounded FFprobe queue. Date enrichment reads
only EXIF `DateTimeOriginal` and its associated offset when available from
JPEG/PNG, or the explicit QuickTime content creation date with offset from
MOV/MP4. It ignores generic container `creation_time` and falls through on
conflicting or unavailable evidence. Probe results are cached by original
identity, and negative results expire. [CIPA EXIF specification](https://www.cipa.jp/std/documents/e/DC-X008-Translation-2019-E.pdf) · [Apple QuickTime content creation metadata](https://developer.apple.com/documentation/avfoundation/avmetadataidentifier/quicktimemetadatacreationdate)

`lib/capture-date-state.js` writes corrections atomically to `capture-dates.json`
under the existing state lock. Library namespace, exact relative path and the
physical signature fence a correction to one original. A replacement, rename
or relocation requires confirmation with a new correction. Verified PNG/JXR
groups use their strongest date evidence and prefer PNG on ties. The full
physical view remains available with date fields added. Both gallery projections
sort descending by `capturedAt` and then by exact path. The Recent API returns
an ordering revision and rejects continuation against a stale revision. Phase 6
extends the library revision to filesystem changes beyond the date projection.

## Implemented Phase 6 library refresh

`lib/library-inventory.js` reconciles the configured root and its game folders
with bounded game and file stat concurrency. Its inventory digest orders exact
paths and physical signatures deterministically. The API combines that digest
with logical dates, groups, and published gallery fields. It exposes an opaque
per-original revision for media URLs and a separate storage health status.

Debounced, nonrecursive watchers cover the root and up to 511 game folders.
Periodic reconciliation provides recovery after missed events, watch failures,
or exhaustion. Scans are coalesced per configured root. A scan from an abandoned
root cannot publish into the active inventory. New and changed originals need
two matching physical observations separated by at least 500 ms before dispatch.
Render workers also check the signature and current library before publishing.
Stable changes, setup, path changes, and manual rescans queue bounded render
batches. A capped batch skips work already completed and continues toward older
captures. Authenticated original and derivative requests validate the original
independently of the gallery snapshot.

The inventory holds the last safe rows in memory for an unreadable directory or
missing root. It compares Linux mount IDs and root identities before treating a
formerly populated root as empty. Partial or unavailable inventory defers
automatic cache maintenance. A different configured path starts fresh. The
browser keeps loaded Recent depth, deduplicates pages against one revision,
restores its scroll anchor and focus where the item still exists, and updates
lightbox navigation without replacing an active media element.

## Implemented Phase 7 original media details

`lib/media-metadata.js` reads original-media properties through the existing
bounded FFprobe pool and the JPEG XR header inspector. Stream and container
rates are represented separately. PQ and HLG labels follow explicit transfer
signaling. Linear scRGB identifies the encoding without asserting the pixel
range. The authenticated API preserves its formatted size, dimensions and
duration fields and adds typed metadata, date evidence and verified variants.

Probe requests coalesce by library, relative path, and physical source
signature. The in-memory cache is bounded by `FILE_META_CACHE_LIMIT` and
retries failed probes after 30 seconds. Capture dates and relationships are
resolved from current state and the original is checked again before responding.
The gallery listing remains independent of probing. The lightbox rejects a
response if it belongs to another original or physical revision.

## Implemented Phase 8 background tasks dashboard

`GET /api/cache` returns the last measured cache inventory and copies of in-memory
task counters. Polling it does not scan the library, probe tools or walk the
cache. Settings uses a single request while visible, time-limits it, and backs
off after errors. Diagnostic snapshots come from the bounded tool probes and
retain only version tokens, qualified engine names and fixed error summaries.

`BackgroundJobs` counts distinct admitted jobs. A render batch covers the
derivative queue from its first admission until its last admitted job settles.
Migration shares media workers and reports its own totals. The metadata probe
pool and library reconciler retain independent limits. Pausing stops media
dispatch while active jobs drain. Retry can admit up to 64 recent failed render
jobs with the original source and generation checks. Paused state and counters
reset on restart. The saved worker limit applies at startup and defaults to
`PREGENERATE_CONCURRENCY` before a limit has been saved.

## Implemented Phase 8A session renewal

`lib/file-session-store.js` keeps the existing on-disk session format. A
request that finishes after sign-out can neither renew nor save its earlier
session. Renewal reads the live row and updates its expiry while preserving the
stored payload. Stash's state-directory lock gives the server exclusive access
to session files. It checks and writes each row in one event-loop turn, and
publishes JSON atomically so readers see a complete row.

## Implemented Phase 9 gallery scaling and media handling

Game drilldowns render 120 tiles initially and append ordered pages to their
existing date sections. The full ordered game remains available to the viewer,
which can navigate beyond the rendered tiles. Refresh restores the displayed
depth and the existing scroll and focus anchors where the capture still exists.

`lib/gallery-view.js` owns the ordered physical and logical gallery views,
group projections and per-source URL revisions. The listing and rendering
coordinators reuse that state with the inventory, group and date revisions.

Original download responses hold the validated source descriptor for the life
of the response and preserve HTTP ranges. Absolute shares check the recorded
path against their canonical root. Public JPEG XR derivative reads keep the
original signature established by share authorization. Thumbnail and preview
workers use input demuxer allowlists and bound decoding and process output.

## Expected file changes

| Likely existing files | Planned responsibility |
| --- | --- |
| `server.js`, `thumbs.js` | Delegate inventory, jobs and metadata. Keep authentication and route contracts, original serving, existing media recipes and encoder fallback. Remove preview sweeping only after coordinated invalidation is verified. |
| `lib/runtime.js`, `lib/validation.js`, `term.js` | Extend safe storage/process helpers, policy validation, and diagnostics. Preserve platform-specific paths and existing output conventions. |
| `public/app.js`, `public/index.html`, `public/style.css` | Implement revision-aware gallery, variants, overrides and mobile metadata, warnings, and task controls. Keep styles and structure consistent with current UI. |
| `public/common.js`, `public/share.js`, `public/share.html` | Extend shared display and download behavior where useful. Continue using the CSRF wrapper and compatible video player. `public/expired.html` may need updated state copy if regression tests identify ambiguity. |
| `public/setup.js`, `public/setup.html` | Optional diagnostics/setup disclosure depending on the decoder and timezone decisions. Keep login flow and branding stable. |
| `Dockerfile`, `scripts/docker-entrypoint.sh`, `docker-compose.yml`, `docker-compose.nvidia.yml`, `docker-compose.vaapi.yml`, `.dockerignore`, `.gitattributes` | Review package/runtime changes, new bundled module or fixture paths, entrypoint permissions, read-only mount and GPU overrides. Apply edits only where the chosen implementation needs them. |
| `scripts/doctor.js`, `scripts/media-smoke.js`, `scripts/check.js`, `test/runtime.test.js`, `test/setup-capabilities.test.js`, `test/validation.test.js`, `.github/workflows/ci.yml` | Qualify functional decoders, real media, state migration and browser/API safety. Preserve existing test coverage and add tests for cache, migration, library, dates, grouping, metadata, and jobs. Extend syntax discovery if new code falls outside its roots. |
| `README.md`, `docs/2.0.0 ROADMAP.md`, `docs/ARCHITECTURE.md`, `.gitignore`, `package.json`, `package-lock.json` | Maintain implementation and environment docs, track the new `docs/2.0.0 CHANGELOG.md` after removing its ignore rule, and verify the `2.0.0` package and runtime version at release preparation. |

Proposed `lib/` boundaries are `media-cache.js` for lookup, publication and inventory, `cache-migration.js` for evidence and recovery, `library.js` for scanning and revision, `capture-dates.js` and `capture-groups.js` for projection, `media-metadata.js` for source probes, `jpeg-xr.js` for decoding and color, and `background-jobs.js` for scheduling and task state. Use a small frontend module for dashboard wiring if `public/app.js` would otherwise grow substantially. Adopt boundaries incrementally as real callers appear.

## Phase 0 verification and later release gates

Phase 0 passed native Linux tests on Node 22 and 24 and Docker checks on amd64 and emulated arm64. The maintainer accepted the tested scope and deferred physical GPU encodes to Phase 10. Phase 1 added cache identity, publication, interruption, HTTP and scan-health fixtures to the standard suite. Docker results are recorded in the roadmap. The hosted Phase 1 native Linux and Docker jobs passed. Phase 2 passed native Linux and Docker CI on amd64 and ARM64. [Phase 2 CI](https://github.com/HassanB117/Stash/actions/runs/46316220691)

Before later release gates, obtain representative permission-cleared SDR and HDR JPEG XR captures or reproducibly synthesize them, sample exporter/timezone evidence, and run native Linux and Docker jobs with real media. Benchmark v1.5.0 and proposed changes on equivalent 100, 1,000, 5,000 and 10,000 capture datasets. Report cold and warm runs, initial and incremental scans, Recent API latency, gallery load, process memory, worker throughput, legacy reuse and bytes, plus any environmental limitations. Record hardware tests separately from automated software smoke tests. [2.0.0 roadmap](2.0.0%20ROADMAP.md#preparation-checklist-and-baseline) records the Windows and Linux v1.5.0 baselines and Phase 0 verification results.

## Implemented v2.1.0 frontend, routing, and media preview architecture

Stash v2.1.0 (**The Polish Update**) preserves the v2.0.0 storage, scanning, rendering, grouping, capture-date, metadata, session, and sharing backend while modernizing the client architecture, Express page routing, and gallery thumbnail/hover-preview pipeline. See [2.1.0 design](2.1.0%20DESIGN.md) and [2.1.0 roadmap](2.1.0%20ROADMAP.md) for the full specification and verification records.

### Unified stylesheet and component layers

- Replaced `public/style.css` and the four v2.0.0 patch stylesheets (`library-tokens.css`, `library.css`, `collections.css`, `system.css`) with cascade-layered vanilla stylesheets under `public/css/` (`tokens.css`, `base.css`, `components.css`, `shell.css`, `views.css`), and tightened Helmet CSP `styleSrc`/`fontSrc` in `server.js` to `'self'`.
- Added zero-dependency BoardUI-aligned primitives in `public/ui.js` (buttons, form inputs, switches and switch cards, radio cards, sliding-thumb segmented controls, menus, modal and destructive confirmation dialogs, mobile drawer, tooltips, toast notifications, progress bars, skeletons, and status badges) styled via Obsidian Violet dark and complementary light semantic tokens.
- Expanded `public/assets/library-icons.svg` to 54 local Lucide/geometric symbols used across all UI chrome, dialogs, and the upgraded custom video player (`public/common.js`, including keyboard-accessible `role="slider"` seek bar and volume slider) with zero external font or icon requests.

### Page routing and client state boundaries

- **Express page routes (`server.js`):** Redirect authenticated `GET /` → `/recent` and `GET /settings` → `/settings/appearance`. Serve `public/index.html` (`Cache-Control: no-store`) for authenticated requests to `/recent`, `/games`, `/games/:gameId`, `/starred`, `/settings/:category` (`appearance`, `library`, `rendering`, `storage`, `sharing`, `security`, `about`), and `/tasks`. Preserve `/setup`, `/login`, `/logout`, `/s/:token*`, `/healthz`, `/api/*`, `/files/*`, `/thumb/*`, `/preview/*`, and `/rendition/*`.
- **Auth redirects and 404 boundaries:** Unauthenticated requests to protected page routes redirect to `/login?next=<encoded-path>` with strict same-origin allowlist validation (`sanitizeNextPath` in `server.js` and `public/login.js`) to prevent open redirects. Unknown authenticated HTML routes return HTTP `404` with the app shell (`#panelNotFound`); unknown unauthenticated HTML routes return HTTP `404` with `public/not-found.html`; unknown `/api/*` routes return JSON `404`.
- **History API router (`public/router.js`):** Uses semantic `<a href>` navigation and `history.pushState` / `popstate` so direct links, refresh, Back/Forward, bookmarks, and new tabs work seamlessly. `:gameId` encodes the physical game folder name with `encodeURIComponent` for lossless 1:1 resolution without backend slug state.
- **Persistent state and polling discipline:** In-memory gallery snapshots, favorites, metadata cache, per-route scroll positions, and active filters persist across client route changes without triggering duplicate `/api/captures` fetches. `/api/captures/version` polls from a single visibility-aware timer; `/api/cache` polls only while `/tasks`, `/settings/storage`, `/settings/about`, or `/settings/rendering` is active and visible.

### Responsive WebP thumbnails, smart video moments, and intentional hover previews

- **Responsive WebP thumbnails (`thumbs.js`, `lib/cache-identity.js`, `lib/cache-files.js`, `lib/media-cache.js`, `server.js`):** Generates `320 px` and `640 px` WebP thumbnail variants (`libwebp` quality 85, Lanczos scaling, aspect ratio preserved, no upscaling on small captures) while preserving existing HDR / JPEG XR scRGB → SDR tone-mapping (`lib/jpeg-xr.js`). `/thumb/*?w=320|640` serves versioned WebP outputs with matching `Content-Type` (`image/webp`), degrading seamlessly to existing v2.0.0 cached JPEG thumbnails (`image/jpeg`) during live upgrades until replacements finish.
- **No original-image fallback on tile error (`public/app.js`):** Tiles use responsive `srcset`/`sizes`, prioritize the first 8 visible tiles (`loading="eager" fetchpriority="high"`), and lazy-load offscreen images. Unavailable thumbnails display a stable `.tile-fallback` placeholder (never downloading `/files/*` originals) and recover automatically without page reload when `X-Cache-Revision` advances.
- **Smart video moment selection (`lib/video-moment.js`):** Samples a few inexpensive `64×36` frames (early-exiting on rich opening frames) to skip black or nearly blank intros while handling short clips and dark gameplay cleanly. The chosen timestamp is cached per source signature and shared by both the WebP video poster and the start of the `2 s` (`480 px`, `≤24 fps`, fast-start H.264) hover clip.
- **Preview validation and hardware fallback (`thumbs.js`, `lib/cache-files.js`):** Accepts both limited-range (`yuv420p`) and full-range (`yuvj420p`) 8-bit 4:2:0 H.264 previews so full-range PC/Steam/capture recordings render cleanly on both hardware (e.g., VAAPI) and software encoders. Hardware preview output is validated inside the software fallback boundary so nonconforming hardware encodes discard only the staged attempt and retry with `libx264` (including the `t=0` retry on empty seek output), while cache publication still performs full integrity validation before atomic rename. Validation failures log exact failed rules and measured FFprobe fields. Unchanged normalized render settings retain cached and in-flight hardware capability probes, with probe TTL anchored on completion.
- **Intentional single-active hover playback (`public/app.js`):** Requests `/preview/*` only after a 200 ms pointer dwell, enforces a single active hover preview with monotonic cancellation tokens (`hoverSeq`) so quick sweeps emit zero video requests and late responses never play, keeps the poster visible until the first video frame is ready, and stays poster-only on touch-only devices and `prefers-reduced-motion: reduce`.

### Dedicated Settings, Background Tasks, legacy thumbs cleanup, and visual testing

- Promoted Settings (`/settings/:category`) and Background Tasks (`/tasks`) from `#settingsModal` to dedicated full pages backed exclusively by existing endpoints, replacing `window.confirm` and `window.alert` with BoardUI dialogs and toast notifications.
- Removed the transitional v1.5.0 → v2.0.0 legacy thumbs migration pipeline (`lib/cache-migration.js`, `lib/legacy-media.js`, `migration-v1/` journal scanning, `legacyBytes` accounting, and `--legacy-case` in `scripts/relocate-library.js`) while preserving `config.json`, `favorites.json`, `shares.json`, and `scripts/relocate-library.js` path relocation. Pre-existing `data/thumbs/` folders are left untouched on disk while `media-cache-v2/` generates fresh derivatives.
- Added a dev-only Playwright visual regression and WCAG 2.2 AA (`@axe-core/playwright`) suite (`playwright.config.js`, `test/visual/stash.spec.js`, `test/visual/__screenshots__/`) covering Light and Dark themes across mobile (`390×844`), tablet (`768×1024`), desktop (`1440×900`), and ultrawide (`2560×1080`) viewports, excluded from production Docker images via `npm ci --omit=dev` and `.dockerignore`.
