# Stash v2.0.0 — Library Reliability Update

- **Release status** — Phases 0 through 6 are complete. Physical GPU encoding checks are deferred to Phase 10.
- **Development progress** — 45 of 56 numbered implementation work items verified. Subtasks and release gates are tracked separately.
- **Current phase** — Phase 8A frontend migration is implemented and ready for GitHub CI. Final browser acceptance remains open. The maintainer deferred diagnosis of sign-out during concurrent media requests to a follow-up. [Phase 6 native Linux and Docker CI passed](https://github.com/HassanB117/Stash/actions/runs/46376984406).

Docker is the recommended deployment. Docker and native Linux are the supported hosting environments on x86-64 and ARM64, with GPU support dependent on the hardware, driver, and image. v2.0.0 ends native Windows and macOS hosting support. Desktop browsers on Windows and macOS and mobile browsers remain supported. Docker Desktop can run the Linux container, with support or test guarantees only where explicitly documented. Captures from Windows, Xbox, PlayStation, Nintendo Switch and other sources remain supported within the media allowlist. Capture origin, filename recognition and metadata parsing are independent of the host policy.

Check a subtask immediately after implementing and verifying it. Record the command, fixture, result, or CI run in the relevant phase. Check a numbered work item only after all its subtasks and acceptance criteria pass. Record changes in scope and keep unresolved requirements visible. See [ARCHITECTURE.md](ARCHITECTURE.md) for the design and [AGENTS.md](AGENTS.md) for repo conventions.

## Preparation checklist and baseline

- [x] Inventory the tracked repository and trace setup, state, authentication, sharing, scanning, rendering, serving, metadata, and browser refresh.
- [x] Review deployment, CI, tests, and the existing dependency lock. Run the local v1.5.0 baseline in disposable state with synthetic media.
- [x] Assess legacy provenance, JPEG XR decoder options, HDR conversion, filename timestamps, and phase dependencies. Record remaining verification needs below.
- [x] Verify the three preparation documents, phase coverage, local links and the scope of the working-tree changes. Confirmed all 12 phase headings and 52 unchecked numbered work items after the Linux/Docker planning update.

The checks below are the historical v1.5.0 baseline. Phase 0 establishes the Linux and Docker baseline before platform cleanup and verifies it again after the change.

| Historical v1.5.0 check | Result on Windows x64, Node 26.13.0 |
| --- | --- |
| `npm ci` | Locked dependencies installed |
| `npm run verify` | 16 JavaScript files checked. 20 tests passed, 1 POSIX-only symlink test skipped, 0 failed. The API test required loopback access outside the default sandbox. |
| `npm run doctor` | Passed with isolated, unconfigured state. FFmpeg and FFprobe detected. AMD AMF passed its synthetic probe. NVENC and QSV did not pass on this host. |
| `npm run smoke:media` | Passed. Generated a software JPEG thumbnail and H.264 preview and probed the synthetic clip. |
| Exploratory cache check | Confirmed same-stem PNG, JPEG XR and MP4 share a thumbnail path, and same-stem MP4 and WebM share a preview path. The check wrote no media. |
| Exploratory JPEG XR check | Generated a 16×16 SDR JPEG XR in a temporary directory using Windows WIC. This build of FFmpeg failed direct decoding. The existing Stash WIC path produced a 16×16 JPEG verified by FFprobe. |
| `docker compose config --quiet` | Passed for the base, NVIDIA and VAAPI Compose configurations. Docker's Linux engine was unavailable during that audit. |

**Phase 0 baseline:** Built the unmodified v1.5.0 Alpine image on Docker Desktop's Linux amd64 engine. In the image with the original tests copied in, `npm run verify` passed 21/21 tests on Node 24.22.3. `npm run doctor` and `npm run smoke:media` passed with software rendering. No working GPU was exposed to that container. This verifies v1.5.0 in Linux containers, with native-host and ARM64 checks recorded separately.

**Phase 0 package and media findings:** Alpine and Debian prototypes both decoded the synthetic JPEG XR fixture using the pinned fork. Alpine's FFmpeg exposed VAAPI and QSV on amd64. The Debian build also exposed NVENC, so the final image uses Debian Trixie Slim to preserve that Docker path. Docker reported 831.7 MB for the v1.5.0 amd64 image and 1,012.5 MB for the Phase 0 amd64 image, an increase of about 181 MB. The bundled decoder comes from a pinned source build because the older Debian `libjxr-tools` source has open vulnerabilities. `npm audit --omit=dev` reported zero after compatible Express 4 lockfile updates. [Debian decoder security tracker](https://security-tracker.debian.org/tracker/source-package/jxrlib)

| Phase 0 local verification | Result |
| --- | --- |
| `npm run verify` and `npm run doctor` | 23/23 tests passed on Linux amd64 in containers with Node 22.23.5 and Node 24.22.3, and on emulated arm64 with Node 24.22.3. Doctor decoded the real SDR fixture. |
| `sh scripts/docker-smoke.sh IMAGE` | Passed for Debian amd64 and Debian arm64 under local emulation. Checks cover software fallback, real JPEG XR and MP4 output, original checksums, read-only mounts, default and custom runtime IDs, supplemental device groups, state persistence and download of a relocated share. |
| CI and Compose configuration | `actionlint` passed. `docker compose config --quiet` passed for the base, NVIDIA and VAAPI configurations. Native hosted jobs await execution. |
| Native Linux Mint 22.3 x86-64 | The v1.5.0 baseline passed 21/21 tests, doctor and the software media smoke on Node 24. Phase 0 passed 23/23 tests on both Node 22.23.5 and 24.22.3, plus doctor and the real JPEG XR and software video smoke tests on each version. |
| Physical Linux GPU verification | Skipped for Phase 0 with maintainer approval. The verification account lacked access to the Intel HD Graphics 530 render device. The detected GeForce GTX 950M had no active driver or device node. The Docker configuration, encoder probes, and software fallback were verified separately. |

## Dependencies and execution order

| Order | Dependencies and handoff |
| --- | --- |
| 0. Platform consolidation | Establish Linux/Docker baselines and v1.5.0 relocation fixtures. Qualify packaging and decoder alternatives, then simplify the runtime, validate container and native Linux behavior, and document the breaking hosting change and migration. Complete all Phase 0 gates before starting any Phase 1–11 implementation. |
| 1. Cache architecture | Starts after Phase 0 passes. Define source and library identity, output publication, validation, job identity, and cache categories. Coordinate scan completeness with Phase 6. Phase 1 can test cleanup guards with injected scan outcomes. |
| 2. Migration | Uses Phase 0's host-relocation contract and Phase 1 keys, validators, and jobs. Enable automatic orphan decisions only after Phase 6 supplies trustworthy inventory and availability. Expose migration state for Phase 8. |
| 3. JPEG XR | Builds on the Linux/Docker decoder and functional smoke test established in Phase 0 and the Phase 1 rendition cache and jobs. Validate SDR and HDR behavior, add full-size rendition handling and token-scoped delivery, and provide evidence for Phase 4. |
| 4. Grouping | Uses verified dimensions and dates from Phase 3 and the reusable parts of Phases 5 and 7. Implement the physical-to-logical projection early, then verify grouping with those inputs. |
| 5. Capture dates | Filename fixtures and timezone rules can be validated independently. Embedded fallback uses the Phase 7 probe service. Date and grouping changes feed the Phase 6 revision. |
| 6. Refresh | Uses shared source signatures and logical records. Establishes the complete-scan contract for Phase 1 and 2 cleanup and publishes inventory changes to the queue. |
| 7. Metadata | Extract the bounded probe service early for Phases 3–5. Finish routes and the mobile lightbox once the logical records stabilize. |
| 8. Dashboard | Consumes real scanner, migration, queue, decoder, metadata, cleanup, and cache statistics. |
| 8A. Website redesign | Start after the Phase 8 dashboard is complete. Complete the redesign before Phase 9 hardening and Phase 10 regression and browser verification. |
| 9–11. Hardening and release | Complete Runtime and Dependency Modernization (9.4) before the final Phase 10 regression and performance runs. Add regression tests incrementally. Measure the v1.5.0 baseline before significant optimization. Complete security review, Linux and Docker compatibility tests, browser checks, docs, and versioning before release approval. |

## Phase 0 — Platform Consolidation and Codebase Cleanup

- [x] **0.1 Audit and simplify platform-specific code.**
  - [x] Inventory runtime and startup, filesystem handling, media subprocesses, encoder selection, diagnostics, frontend capability labels, Docker packaging, dependencies, tests, and CI for native Windows and macOS branches or assumptions. Verified against `git ls-files` and `git grep` for platform symbols. See the Phase 0 file inventory in `ARCHITECTURE.md`.
  - [x] Remove Windows PowerShell integrations, WIC/WPF, native Windows encoder dispatch and macOS VideoToolbox. Verified by source search, the Linux encoder list test and functional JPEG XR smoke tests. Shared AMF remains conditional on a real Linux probe. This host did not exercise AMF hardware.
  - [x] Remove obsolete host detection branches, dependencies, utilities, and platform workarounds. Retain shared Linux and Docker helpers. Verified with the Linux `npm run verify` suites and the unsupported-host test for startup and doctor.
  - [x] Simplify POSIX source resolution and scope legacy path handling to relocation. `test/relocate-library.test.js` covers UNC and drive data, names with spaces and Unicode, case mismatches and a symlink escape. v1.5.0 derivative naming stays in place until Phase 1 so existing entries remain reachable.
  - [x] Verify the resulting source and exposed encoder list match the support policy. Linux `npm run verify` passed on Node 22.23.5 and Node 24.22.3. Browser Settings now describes tested Linux encoders.
- [x] **0.2 Establish Docker-first and native Linux hosting.**
  - [x] Make the Linux container the primary deployment and document native Linux. Software rendering passed locally on Debian amd64 and emulated arm64, and on the glibc Node 22 installation path. The README documents architecture and GPU limits.
  - [x] Verify Linux encoder discovery and software fallback. Mint fell back to software without Intel render-device access. The Debian image exposes NVENC and its Compose overlay validates. The maintainer deferred successful hardware encodes to Phase 10.
  - [x] Review `/dev/dri` access, NVIDIA passthrough configuration, supplemental groups, UID/GID handling, and Docker image packages. The configuration checks and Docker smoke tests verified health, privilege drop, group handling, and JPEG XR decoding.
  - [x] Verify non-root runtime, a read-only capture mount, and persistent configuration, session secret, favorites, valid shares and generated media. Both image smoke tests passed. Runtime tests verify `STASH_DATA_DIR` compatibility.
- [x] **0.3 Qualify the Linux JPEG XR decoder and base image.**
  - [x] Investigate a trusted Linux-compatible decoder for native installations and Docker. `npm run smoke:media -- --require-jpeg-xr` verified the pinned `JxrDecApp` build and the app thumbnail on glibc Linux with Node 22. Unit tests verify FFmpeg-first and missing-tool behavior.
  - [x] Compare Alpine and Debian. Local image builds and FFmpeg encoder listings showed that Debian keeps NVENC available. The architecture records packaging, license, maintenance ownership, and glibc/musl trade-offs. The bundled decoder is checksum-pinned and built against the selected runtime's libc.
  - [x] Verify real JPEG XR decoding and thumbnails with a reproducible SDR fixture. `npm run smoke:media -- --require-jpeg-xr` passed on glibc Linux and in both Docker architectures, including malformed input and source integrity. Unit tests cover absent decoder behavior. Full-resolution renditions and HDR color qualification remain in Phase 3.
- [x] **0.4 Consolidate tests and CI around Linux.**
  - [x] Record a v1.5.0 Linux and Docker baseline before cleanup. Original Linux Docker checks passed 21/21 tests. Replaced the native Windows/macOS CI matrix, platform install steps and obsolete host tests. Retained tests pass on Linux Node 22 and 24.
  - [x] Run native Linux checks on Node 22 and 24. Linux Mint passed on both. The workflow is linted and Docker integration checks passed separately on amd64 and emulated arm64. Hosted runs remain part of release CI verification in Phase 10.
  - [x] Preserve media rendering, authentication, authorization, CSRF, path safety, state relocation and upgrade regression tests. `npm run verify` passed 23/23 tests on Linux Node 22 and 24. See the separate Docker and hardware verification notes.
  - [x] Verify startup and doctor give Linux/Docker guidance before state initialization. The Linux test injects an unsupported native platform and asserts that neither command creates state.
- [x] **0.5 Document supported hosting and migration.**
  - [x] Document Docker first and retain native Linux setup. Reviewed README for the supported hosting matrix, desktop/mobile browsers, unchanged capture inputs and conditional Docker Desktop coverage.
  - [x] Document Linux GPU setup, JPEG XR decoder installation, environment variables and troubleshooting. The README records the breaking v2.0.0 hosting change and the Phase 11 changelog requirement remains in the roadmap. Verified against implemented commands and settings.
  - [x] Document and verify relocation from native v1.5.0 Windows/macOS and Linux/container mount path changes. `test/relocate-library.test.js` passed on Node 22 and 24 and the Docker smoke checked the original bytes and migrated public share over HTTP. Fixtures cover retained credentials, favorites, token expiry and cache bytes.

## Phase 1 — Media cache architecture

- [x] **1.1 Prevent generated media collisions.**
  - [x] Include the complete relative filename, including extension, and the source library namespace in every thumbnail, preview, and rendition identity. Keep output filenames portable for case-sensitive and case-insensitive filesystems.
  - [x] Verify same-stem PNG/JXR and PNG/MP4 thumbnails, different video extensions, and equivalent relative paths in different libraries produce distinct keys.
- [x] **1.2 Invalidate generated media from source and recipe changes.**
  - [x] Track library, source identity, relative path, size, actual filesystem modification time, schema version, and relevant rendering configuration and pipeline version. Use supported file identity and change-time signals to detect replacements.
  - [x] Verify file replacement and relevant recipe changes invalidate output. Verify capture-date overrides and unrelated settings leave valid output reusable.
- [x] **1.3 Deduplicate background work and publish atomically.**
  - [x] Give every category and source revision a unique job identity. Track pending and in-flight jobs, prevent duplicate workers, and define the supported state-directory ownership model.
  - [x] Validate temporary output, recheck source identity before publishing, and atomically expose completed output. Clean temporaries safely and recover interrupted work on restart.
  - [x] Preserve hardware/software fallback and use bounded per-job failure backoff. Verify duplicates, interrupted jobs, and stale-worker publication races.
- [x] **1.4 Reclaim generated files safely.**
  - [x] Classify orphan thumbnails, previews, and renditions, invalid or corrupt cache objects, and abandoned temporary files. Scope deletion to managed cache roots and exclude active work.
  - [x] Allow orphan cleanup only after a trustworthy, complete inventory with appropriate outage safeguards. Verify temporarily missing or partial storage cannot cause deletion.
- [x] **1.5 Expose cache statistics and controls.**
  - [x] Report total bytes, per-category counts and bytes for thumbnails, previews and compatible image renditions, temporary bytes, and confirmed orphan counts. Account for retained legacy data.
  - [x] Add authenticated clear and rebuild operations per category and explicit UI confirmation for destructive actions. Verify category isolation, races with workers, and original-file integrity. Phase 8 integrates these controls into Settings.

Linux Node 22 passed both fixtures in `node --test test/cache-identity.test.js`, including hard links with distinct names, a same-size same-mtime replacement, and render-setting isolation. The Linux real-media smoke published and looked up thumbnail and preview records, including the JPEG XR fallback. The Linux Node 22 suite passed 25/25 at this stage.

Linux Node 24 passed all six tests in `node --test test/media-cache.test.js` on a disposable Docker volume. Fixtures covered category fencing, source replacement, same-size corruption, retained legacy bytes, active and abandoned temporaries, a killed writer, and missing, partial, ambiguous and positively verified inventories. Live orphan decisions await the Phase 6 inventory contract.

A headless Edge Settings check with fixture API responses verified category statistics, canceling a clear, confirming a rebuild, the CSRF header and completion feedback. The authenticated HTTP integration test passed on Linux Node 24 with real H.264 and JPEG output. It covered CSRF and confirmation, category-specific clear/rebuild, conditional and byte-range delivery, library switches, replacement and source removal.

`npm run verify` passed all 32 tests on Linux amd64 with Node 22 and 24 and emulated Linux ARM64 with Node 24. The amd64 Docker smoke exercised the real JPEG XR fallback and software H.264, read-only originals, two non-root identities and persistence over restart. The maintainer chose the existing native Linux CI jobs for separate host coverage after the next approved push. Physical GPU checks remain in Phase 10.

## Phase 2 — Automatic cache migration

- [x] **2.1 Persist the cache schema.**
  - [x] Introduce a versioned cache store and extensible migration journal. Linux Node 24 migration fixtures passed for fresh state, v1.5.0 input, repeat runs and a missing post-publication decision.
- [x] **2.2 Determine which legacy artifacts can be reused.**
  - [x] Reverse-map legacy filenames using exact v1.5.0 naming rules and the complete physical inventory. Include all same-stem candidates. Apply source filesystem case and path semantics only to legacy state with known provenance, including data relocated from Windows or macOS.
  - [x] Require nonempty, structurally valid output, compatible source timestamps and render characteristics, and corroborating source evidence. A unique filename match alone supplies insufficient provenance.
  - [x] Reuse validated compatible JPEG thumbnails and video previews where identity is supported. Regenerate stale, corrupt, incompatible, and ambiguous outputs. Treat a shared PNG/JXR legacy thumbnail as ambiguous and never infer which source produced it.
  - [x] Verify the reuse and regeneration decisions with real generated artifacts, including same-name files from a different library.
- [x] **2.3 Make migration automatic and restart-safe.**
  - [x] Migrate in bounded background batches. Publish and validate each replacement before considering retirement of its legacy object. Keep unpaired legacy orphans visible for separate confirmed management.
  - [x] Verify interruption at publication and journal updates, repeated startup, offline or partial scans, native Linux and Docker state directories, and preserved settings, authentication, favorites and valid shares.
- [x] **2.4 Show migration progress and outcomes.**
  - [x] Report discovered entries, migrated entries, regeneration required, ambiguous, invalid, orphaned, failed, processed, and total in terminal logs and Settings. Explain which counters overlap.
  - [x] Verify counts reconcile across interruption and retry, unknown totals are shown correctly, and the gallery remains usable during migration.

Linux Node 22 passed six migration fixtures, including extension collisions, explicit case semantics after relocation, an unrelated same-name capture under another root, byte-identical JPEG/MP4 imports, recovery after publication, transient failures and inventory changes. A read-only Docker mount supplied one real image for a separate disposable-copy test. Its thumbnail migrated and the original SHA-256 was unchanged. The amd64 packaged Docker smoke preserved the legacy JPEG, both originals, state files and relocated share through two runtime identities.

The authenticated API fixture held a migration worker mid-check while login, capture browsing and progress reads succeeded. Headless Edge displayed both indeterminate and known progress totals from fixture API responses. The Linux amd64 Node 22 and 24 suites and the emulated ARM64 Node 24 suite passed 38/38 each. Native Linux CI passed on amd64 and ARM64 with Node 22 and 24. The packaged Docker upgrade smoke passed on both architectures. [Phase 2 CI](https://github.com/HassanB117/Stash/actions/runs/46316220691)

## Phase 3 — Proper JPEG XR support

- [x] **3.1 Support functional decoder detection per platform.**
  - [x] Use the verified Linux decoder paths and Docker packaging selected in Phase 0. Try FFmpeg when an actual JPEG XR decode proves support, and use the qualified Linux fallback where needed.
  - [x] Verify the selected decoder and intermediate across supported native Linux and container architectures and pixel formats. Reopen the Phase 0 packaging decision if the decoder cannot produce the precision needed for the approved HDR-to-SDR pipeline.
  - [x] Verify actual fixture decoding, detection caching, and diagnostics for missing tools, unsupported pixel formats, and corrupt input.
- [x] **3.2 Generate browser-compatible images.**
  - [x] Generate distinct thumbnail and full-resolution viewing renditions in the cache. Wire gallery, lightbox, and public share display to the appropriate assets with original downloads available.
  - [x] Verify resolution, aspect ratio, content type, browser display, and byte-for-byte original download on supported environments.
- [x] **3.3 Handle dynamic range and color.**
  - [x] Inspect source color metadata and pixel format. Preserve precision through the intermediate stage, apply a validated HDR-to-SDR tone map when warranted, and label SDR output accurately.
  - [x] Verify representative SDR and HDR fixtures against reference dimensions and color or luminance checks. Investigate browser HDR support and advertise HDR display only after end-to-end validation.
- [x] **3.4 Degrade gracefully.**
  - [x] Fall back to a verified SDR companion when authorized and available. Phase 4 verified private fallback and the token-scoped JPEG derivative after restart with the JPEG XR decoder absent from PATH. Pending and unavailable states and original downloads remain covered.
  - [x] Verify missing decoder and malformed input are reported with backoff and do not affect startup or unrelated files.
- [x] **3.5 Preserve public share compatibility.**
  - [x] Validate the share token, expiry, and associated original for the new rendition route. Preserve existing links, file endpoint behavior, authentication boundaries, no-store responses, and public rate limits.
  - [x] Verify a token cannot retrieve another capture or its original variants, and test expiry, source absence, reinstated storage, and legacy token layouts.

Phase 3 verification includes the synthetic SDR fixture, a 640×360 scRGB half-float fixture with reference intensity patches, and a rotated 360×640 output. A read-only review counted 577 untagged half-float RGBA captures. Three 2560×1440 samples produced full-resolution SDR JPEGs and 480×270 thumbnails with matching original SHA-256 checksums.

The JPEG XR HTTP suite verified byte-identical original downloads, valid and legacy token delivery, expired tokens, missing and reinstated sources, symlink substitution, and inaccessible authenticated routes. Headless Edge verified desktop gallery and lightbox rendering and mobile share rendering, original download links, and the failure placeholder. The browser tests used synthetic captures and a local test server. `npm run verify` passed 41/41 on Linux amd64 with Node 22 and 24, and on emulated Linux ARM64 with Node 24. The packaged image passed `npm run doctor` with both JPEG XR fixture probes. The Docker smoke verified that the full-resolution rendition checksum persisted across restart and a changed runtime UID.

## Phase 4 — HDR and SDR capture grouping

- [x] **4.1 Verify companions conservatively.**
  - [x] Require same directory, exact original stem, PNG/JXR combination, compatible timestamps or capture identifiers, and corroborating metadata where available. Define handling of ambiguity, inconsistent dimensions, conflicting evidence, and inaccessible metadata.
  - [x] Verify true pairs, same-stem but unrelated files, case behavior, standalone JXR, and decoder-unavailable fallback.
- [x] **4.2 Add the logical capture projection.**
  - [x] Preserve the physical file records and stable variant references. Represent the SDR original, JXR original, thumbnail, compatible rendition and any proven HDR rendition in a logical record.
  - [x] Verify physical paths and bytes survive rescans, grouping changes, and upgrades.
- [x] **4.3 Update gallery and viewer behavior.**
  - [x] Show one tile per verified pair with grouping enabled. Use the PNG for ordinary SDR viewing and avoid redundant JXR rendering while preserving access to JXR variant viewing and downloads.
  - [x] Provide a grouping toggle and evidence-based format or HDR/SDR indicators. Verify the independent view restores every original.
- [x] **4.4 Preserve favorites, counts, and shares.**
  - [x] Project favorites on either variant onto one grouped item. Define explicit favorite toggling and ungrouping behavior that preserves pre-upgrade variant state. Distinguish logical capture counts from physical file counts.
  - [x] Verify v1.5.0 favorites on either or both originals, grouping off/on, and legacy share tokens that point to either file.

`npm run verify` passed 43/43 on Linux amd64 with Node 22 and 24 and on emulated ARM64 with Node 24. Fixtures verified exact-case matching, extension ambiguity, dimension and content conflicts, high-bit-depth PNG rejection, standalone JPEG XR, durable evidence invalidation, a restart without the JPEG XR decoder on PATH, grouped and individual favorites, byte-identical downloads, and token-scoped previews. Headless Edge exercised the grouping toggle, variant selection, favorite restoration, and a mobile share. In a read-only sample from the backup, the verifier accepted 11 of 12 candidate pairs and preserved all 24 original SHA-256 checksums. The packaged amd64 Docker smoke passed with persisted thumbnails, previews, renditions, and an existing share. Native Linux and Docker CI passed. [Phase 4 CI](https://github.com/HassanB117/Stash/actions/runs/46371392741)

## Phase 5 — Intelligent capture-date detection

- [x] **5.1 Separate capture date and file timestamps.**
  - [x] Expose `mtime`, `capturedAt`, `dateSource`, `dateConfidence`, and platform evidence. Keep actual source times in signatures and logical time in the gallery.
- [x] **5.2 Implement the evidence hierarchy.**
  - [x] Prefer manual override, validated recognized filename, trustworthy embedded creation metadata, then filesystem `mtime`. Keep candidate provenance and reject metadata that represents transfer or export time without capture evidence.
  - [x] Verify missing, conflicting, and unreliable metadata uses the appropriate fallback.
- [x] **5.3 Support recognized filename formats.**
  - [x] Test Steam clips such as `clip_250320_20261127_121848.mp4` and Steam screenshots such as `20261127121848_1.jpg`.
  - [x] Test Xbox PNG/MP4 such as `Game-2024_03_01-11_17_36.png` and matching JXR names. Test Nintendo Switch `2024070316134900_c.jpg` and verified standard suffixes.
  - [x] Inspect real PC captures before supporting recognizable underscore-separated, conventional and AM/PM formats. Write fixtures and rejection cases for each parser.
- [x] **5.4 Interpret timezones explicitly.**
  - [x] Verify platform/exporter timestamp semantics with evidence. Parse explicit UTC or offset separately from timezone-less wall times and add a configurable IANA capture timezone for the latter.
  - [x] Test UTC, offsets, differing configured and host zones, and DST gaps and overlaps. Use conservative fallback for unresolved cases and document which source timezone appeared in the UI.
- [x] **5.5 Reject invalid and ambiguous dates.**
  - [x] Validate calendar dates, clock ranges, plausible platform dates, future tolerance, placeholders, and ambiguous numeric filenames. Cover the 1601 sentinel and `19_28_60` examples, leap days, and fallback behavior.
- [x] **5.6 Add persistent manual overrides.**
  - [x] Show detected capture date, file modification date, and date source. Allow correction and reset with authenticated validation and durable local state scoped to the source library.
  - [x] Verify restart persistence, grouping behavior, fallback on reset, and that original bytes and timestamps remain intact.
- [x] **5.7 Use one deterministic sort order.**
  - [x] Apply logical date sorting to Recent, game galleries, Starred, game cards, lightbox dates and relevant API responses. Use a stable secondary key and verify pagination with equal timestamps and revision changes.

The focused Phase 5 suite passed 6/6 on Linux amd64 with Node 24. It verifies clock and format parsing, DST gaps and overlaps, EXIF offsets, explicit QuickTime content dates, generic container dates, scoped overrides, restart and reset, physical time preservation, and revision-aware pagination.

`npm run verify` passed 49/49 on Linux amd64 with Node 22 and 24 and on emulated ARM64 with Node 24. `sh scripts/docker-smoke.sh stash:phase5-check` passed, including original-file checksums, media persistence, and an existing share. A headless Edge browser fixture verified the timezone setting, date provenance and correction, Recent, Starred and Games ordering, and lightbox updates. A 390 × 844 mobile viewport verified that the editor fits and reset restores the detected date and ordering.

A read-only inspection of the capture backup established the observed PC month-first and local-clock conventions and UTC for matching Xbox Series-labelled exports. Steam screenshot names also tracked the sampled local clock. Steam clip filenames use the configured capture timezone at medium confidence because the inspected exports could have been transferred and did not corroborate when recording began. Nintendo Switch coverage uses the documented Album format and a synthetic `_c` export fixture. [Switch capture service observations](https://switchbrew.org/wiki/Capture_services#AlbumFileDateTime) · [Valve Game Recording](https://store.steampowered.com/gamerecording)

## Phase 6 — Reliable library refresh

- [x] **6.1 Publish a reliable library revision.**
  - [x] Compare a deterministically ordered inventory of paths, physical signatures, logical dates, grouping, and relevant indexed metadata. Detect additions, deletions, same-count renames/replacements, changes to old files, and updates that leave the newest timestamp unchanged.
- [x] **6.2 Watch and reconcile filesystem changes.**
  - [x] Use debounced, batched watching where supported, bounded stat concurrency, and periodic reconciliation. Treat watch events as hints and settle partially written files before rendering.
  - [x] Verify bursts, missed events, watch restart, platforms without reliable recursive watching, and writes during a scan.
- [x] **6.3 Schedule renders on discovery.**
  - [x] Queue missing output from stable inventory events and setup, path changes, and rescans. Prioritize recent captures, retain bounded configurable concurrency, and avoid duplicate and request-triggered media rendering.
  - [x] Verify new captures reach workers promptly and that a capped pass still reaches older work.
- [x] **6.4 Distinguish empty, partial, and unavailable storage.**
  - [x] Surface clear warnings and retain the last safe view, configuration, favorites, cache, and unexpired share records. Gate destructive cleanup on trustworthy inventory and reconcile after recovery.
  - [x] Verify root and game-directory failures, temporary disconnect/reconnect, empty mount fallback and a genuinely empty library. Recheck source authorization and existence before serving any original or derivative.
- [x] **6.5 Synchronize the frontend.**
  - [x] Keep tab, game, focus, and scroll anchor where practical. Preserve active video playback and the open lightbox. Deduplicate tiles and reconcile loaded pages and counts against one revision.
  - [x] Verify refresh while paging, scrolling, playing a clip, viewing a game, and starring a capture, including failure and recovery.

The focused Linux suite passed 4/4 with `node --test test/library-inventory.test.js`. Fixtures exercised debounced watcher bursts, watch restart, polling without events, changing signatures before dispatch, and fencing a scan of an abandoned root. API coverage verified same-mtime replacement, same-count rename, revision-aware pagination, a one-file render cap that reaches older work, storage disconnect and reconnection, a bare replacement mountpoint, and an empty library on the original storage. Favorites, share records, original bytes, and valid cached media survived recovery.

Headless Edge verified scroll anchors, focused tiles, loaded pages and deduplication with a page request in flight. It also verified an open game, continuous lightbox playback, favorite state, and keyboard focus after simulated mount loss and reconnection. A failed API poll preserved the Starred view and a successful poll cleared its warning. A 390 × 844 mobile viewport retained the selected game during refresh.

`npm run verify` passed 53/53 on Linux amd64 with Node 22 and 24 and on emulated ARM64 with Node 24. `sh scripts/docker-smoke.sh stash:phase6-check` passed after sequencing initial rendering behind legacy migration. The packaged test verified reused legacy media, original checksums, persisted state, share relocation, and non-root execution. Network storage failures and replacement mountpoints were simulated with disposable fixtures. Physical NAS testing remains unverified.

## Phase 7 — Extended media metadata

- [x] **7.1 Expose measured video metadata.**
  - [x] Return original filename, bytes, duration, resolution, average and nominal frame rates, video codec and stream bitrate, container, pixel format, bit depth, color space, primaries, transfer, and evidence-based HDR classification.
  - [x] Return audio codec, channels, and sample rate where available. Verify variable frame rate, no-audio clips, malformed media, and absent fields.
- [x] **7.2 Expose measured image metadata.**
  - [x] Return filename, bytes, resolution, format, bit depth, color profile, dynamic range when known, available embedded creation metadata, effective date and source, and companion variants.
  - [x] Verify partial results for missing tags or tools and use only source evidence for original-media properties.
- [x] **7.3 Cache and deduplicate probes.**
  - [x] Coalesce concurrent requests by current source signature, cap process count and cache memory, invalidate changed files, and retry failures later. Keep ordinary gallery listing independent of FFprobe latency.
  - [x] Measure repeated probe rates and use durable metadata only where justified by restart cost and state size.
- [x] **7.4 Expand the lightbox information panel.**
  - [x] Show basic metadata by default with expandable technical fields. Verify keyboard and mobile layouts, stale-response protection on navigation, and missing-field behavior.

The focused suite verifies variable-rate MP4, a silent clip, AAC audio, PNG, linear scRGB JPEG XR, malformed media, and missing fields. In a repeated-request fixture, 32 concurrent reads of one signature plus a warm read ran one probe. A changed signature ran a new probe and a failed probe retried after 30 seconds. Keep metadata in memory given the bounded targeted reads and no measured need for durable state.

Headless Edge verified the basic summary and keyboard disclosure, mobile panel bounds at 390 × 844, basic fallback for a malformed original, and a delayed response discarded after lightbox navigation. The packaged Docker smoke passed with original capture and cache checksums and an existing relocated share.

`npm run verify` passed 56/56 on Linux amd64 with Node 22 and 24 and on emulated ARM64 with Node 24.

## Phase 8 — Background tasks dashboard

- [x] **8.1 Report live task state.**
  - [x] Add the first read-only Settings view with library scan status, legacy migration progress and shared media-worker activity. Keep cache statistics on the same authenticated status request.
  - [x] Show scanning, migration, thumbnail, preview, JPEG XR, metadata, and cleanup state. Expose pending, active, completed, failed and skipped counts, worker count, current work, actual engines, and cache use.
  - [x] Provide overall progress for a defined render queue or batch and progress per task. Use an indeterminate state for unknown totals and avoid mixing scanning, migration and rendering into one percentage. Verify displayed counts and denominators against server transitions.
- [x] **8.2 Add task controls.**
  - [x] Allow pause with active work draining, resume, retry failed jobs, inspect failure messages, set safe concurrency, and request a rescan.
  - [x] Integrate confirmed clear and rebuild for thumbnails, previews and compatible renditions. Verify overlapping operations, limits, recovery and accurate failure feedback.
- [x] **8.3 Report diagnostics.**
  - [x] Show FFmpeg and FFprobe availability and versions, functional JPEG XR decoders, hardware capabilities, selected and actual render engines, software fallback, library accessibility, last successful scan, last render pass, and bounded recent errors.
  - [x] Verify public routes expose no diagnostic paths, device inventory, secrets, share tokens, or subprocess details.
- [x] **8.4 Keep the dashboard lightweight and protected.**
  - [x] Poll while visible with one in-flight request, pause in the background, and back off on errors. Serve existing counters instead of triggering work from status reads.
  - [x] Reuse authentication, CSRF and route rate limits. Keep the existing dark UI and verify accessibility on desktop and mobile.

The first read-only view used `/api/cache` for active inventory, shared worker counts, migration totals and measurements. The expanded dashboard continues to share that status request with cache controls.

`npm run verify` passed 56/56 on Node 22 and 24 in Linux amd64 containers with disposable state. The media-cache fixture checked worker counts before, during and after coalesced jobs. The cache API fixture verified authentication, private `no-store` status and separate scan and worker counts while migration was held open. The setup fixture emitted a cache-path warning during teardown and passed its assertions.

The expanded dashboard reports scan health, migration, all three derivative categories, metadata probes and automatic cleanup. A render batch begins when the first derivative job is admitted to an empty render queue. Its total grows as distinct jobs enter and each completion, failure or skip settles one job. Scan and migration state have their own indicators. `npm run verify` passed 57/57 on Linux amd64 with Node 22 and 24, including queue and batch transitions through pause, retry and skip and an API fixture that published a real preview with `libx264`.

The queue fixture verified that active work drains during a pause, new work waits for resume, higher limits take effect safely, and each failed render is admitted at most once per retry request. The authenticated API fixture verified rescan, persistent worker limits, rejection of invalid values, queued rebuild while paused, category isolation, original integrity and the token-scoped metadata response. Edge verified the pause, resume, worker limit and rescan controls and the cache confirmation flow. The amd64 packaged smoke exercised software fallback, JPEG XR decoding, relocated shares, capture checksums and both container runtime identities.

Final `npm run verify` passed 57/57 on Linux amd64 with Node 22 and 24 and emulated Linux ARM64 with Node 24. `sh scripts/docker-smoke.sh stash:phase8-check linux/amd64` and `sh scripts/docker-smoke.sh stash:phase8-check-arm64 linux/arm64` passed against fresh builds in Docker Desktop. Headless Edge verified desktop and emulated 390 × 844 mobile layout, keyboard focus wrapping and restoration, accessible button and progress labels, and one status request at a time. An injected request failure verified backoff and recovery, and polling stopped when the document was hidden or Settings closed. CI and physical GPU checks remain pending.

## Phase 8A — Website redesign

- [x] **8A.1 Choose a new theme and visual direction.**
  - [x] Inspect the existing frontend and the BoardUI catalogue, then write the [design specification and proposed component architecture](prototypes/boardui/DESIGN.md). The owner requested a denser, purpose-built capture library after reviewing the first prototype.
  - [x] Build the revised [isolated BoardUI prototype](prototypes/boardui/README.md) for visual approval. `npm --prefix prototypes/boardui run build` passed. Automated Microsoft Edge checks at 1440×1000, 2560×1080, and 390×844 covered the rail and drawer, native light and dark themes, all three densities, month jumps, search, games, stars, keyboard navigation and focus return, clip playback and sample share downloads, loading, empty and error recovery, and simulated task controls. The fixture library contains 18 captures including three playable clips.
  - [x] The project owner selected Obsidian Violet. Apply the dark palette and complementary neutral light theme through [semantic tokens](prototypes/boardui/src/tokens.css). Typography, spacing, and component styles are recorded in the design specification. `npm --prefix prototypes/boardui run build` passed. Edge interaction checks passed at 1440×1000, 2560×1080, and 390×844. Axe reported zero violations in seven tested states per theme. Measured minimum contrast was 4.66:1 for primary button text across gradient states, 5.79:1 for secondary text across surfaces, and 5.76:1 for focus indicators across surfaces.
- [x] **8A.2 Redesign the web experience.**
  - [x] Refine the prototype’s capture labels to use filenames in the viewer and share page, with the game name and star action revealed on gallery hover or keyboard focus. `npm --prefix prototypes/boardui run build` passed. Edge verified both themes, filename search, keyboard starring, and the touch action. The existing desktop, ultrawide and phone interaction checks passed.
  - **Run 1 — Baseline, theme, shell, and Recent.** Finish with Recent running in the actual app and compared against the approved prototype on desktop and mobile.
    - [x] **Establish the production baseline.** Edge exercised token-based setup, sign-in, the authenticated Recent grid (18 generated captures across six games), Settings, viewer share creation and the signed-out share page on the Phase 8 Linux amd64 Docker image. Captures were mounted read-only with separate disposable state. The pre-change desktop screenshot and browser replay were saved in the ignored prototype QA directory. `public/app.js` owns panel navigation, revision-aware paging, tile/viewer focus and mutations. `public/common.js` supplies CSRF and players. Opening Settings dispatches its existing event to `public/tasks.js` for polling and task actions.
    - [x] **Build the shell and theme.** Ported the prototype's floating rail, responsive drawer, local Inter and Lucide assets, and Obsidian Violet/light tokens to plain HTML, CSS and JavaScript. Edge exercised keyboard collapse/expand and mobile drawer dismissal with focus return in both themes. Theme, rail and density preferences survived reload. Axe found zero WCAG A/AA violations in Recent across 1440×1000, 2560×1080 and emulated touch at 390×844 in both themes.
    - [x] **Migrate Recent.** Compared the production timeline with the approved prototype using the same 18 generated captures. The desktop layout at 1440×1000 showed four columns and the 390×844 touch layout showed two at Comfortable density. A 130-capture fixture verified filtering the loaded window, revision-bound pagination from 120 to 130 unique paths, and grouping across midnight in the configured Asia/Riyadh timezone. A saved logical date correction triggered a version poll and preserved loaded depth, scroll anchor and focused star. Edge also verified filtered viewer focus return and video element continuity, game/filename search, keyboard and touch starring, month jumps, system appearance, and loading, empty, error, storage-warning and missing-image states. Fault states used intercepted fixture responses. Local screenshots are in the ignored prototype QA output.
    - **Run 1 verification.** `npm run verify` checked 45 JavaScript files and passed all 57 tests on each of Linux amd64 Node 22.23.5 and 24.22.3 in Docker. Edge verified the game caption and star were hidden at rest and appeared on hover and keyboard focus in both themes. Desktop dark and phone light screenshots were saved under the ignored `prototypes/boardui/dist/run1-*.png` paths. The setup-capabilities test emitted its teardown cache-path warning and passed. The full packaging and cross-screen browser checks remain in Run 3.
  - **Run 2 — Games, Starred, viewer, and sharing.** Finish with the full browsing, playback, starring, and sharing flows checked against production routes using fixtures.
    - [x] **Migrate Games and Starred.** Reuse the tile and timeline rendering for game drill-down and Starred. Build the Games cover grid from existing thumbnails. The disposable Edge fixture exercised the Steam filter, two-capture game count, date-grouped drilldown, and starring a clip into Starred.
    - [x] **Migrate the viewer and public share pages.** Render filenames and reuse the player, metadata and capture-date logic, format variants, and original downloads. Edge verified previous/next navigation, focus return, the same playing video element across refresh, metadata, date-editor access, and switching a verified synthetic PNG/JPEG XR pair. Signed-out checks exercised new and pre-existing valid links, downloads and a seeded expired token. Desktop dark and emulated phone light viewer screenshots are in the ignored prototype dist directory. Linux amd64 Docker ran `npm run verify` on Node 22 and 24 with 57/57 tests passing on each.
  - **Run 3 — System screens and final verification.** Finish with the remaining screens migrated and the Phase 8A.3 results recorded.
    - [x] **Migrate Settings and Background Tasks.** Apply the new layout to the existing forms and task controls. Reuse authenticated requests, CSRF, polling and backoff, and the cache confirmations. Verify settings persistence and task actions in disposable state.
    - [x] **Migrate setup and sign-in.** Apply the shared tokens and form styling to the standalone pages. Verify initial setup with its existing token, validation feedback, successful sign-in, and logout in disposable state.
- [ ] **8A.3 Verify the redesigned experience.**
  - Complete these checks in Run 3 after the last production screens are migrated.
  - [ ] **Run browser acceptance checks against the actual app.** Cover keyboard and touch, focus visibility and restoration, contrast in both themes, reduced motion, and responsive layouts at phone, desktop, and ultrawide widths. Exercise loading, empty, missing media, storage unavailable, and retry states with fixtures.
  - [x] **Run the app and packaging regressions.** Run `npm run verify` on Linux with Node 22 and 24 and the existing Docker smoke check for amd64 and arm64 with disposable state. Verify that the image serves the rebuilt frontend and record test results, browser coverage, and any blockers here before the full Phase 10 regression run.

Run 3 used the packaged amd64 image on Docker Desktop with disposable state and read-only generated captures. Edge exercised setup validation, token-based initialization, sign-in, idle sign-out, timezone persistence after reload, system navigation and focus return, task pause/resume, worker limit, rescan, canceling cache clear, and confirming rebuild. The settings dialog fit widths of 390, 1440 and 2560 pixels. Settled light/dark Settings and Background Tasks and the idle sign-in screen had zero automated WCAG A/AA findings. Emulated touch with reduced motion passed loading, empty, missing media, connection and storage error/retry, starring, month selection and drawer focus restoration.

Final packaging checks passed: Linux amd64 Node 22 and 24 each passed 57/57 tests with `npm run verify`. Fresh amd64 and arm64 images passed `sh scripts/docker-smoke.sh IMAGE linux/ARCH` with valid original and generated checksums, persisted state and relocated shares. ARM64 ran under local emulation. The browser exercised frontend files served directly from the image.

**Deferred acceptance issue.** Sign-out in an idle browser reached the sign-in form. After a fixture cache rebuild, sign-out returned HTTP 200 while thumbnail requests were finishing, then the sign-in route redirected back to the authenticated library. The server session store implements touch via set. A concurrent request writing back a destroyed session is a suspected cause. The maintainer deferred diagnosis and any fix to a follow-up. Leave 8A.3 open until concurrent sign-out reliably keeps private routes signed out.

## Phase 9 — Performance, quality, and security

- [ ] **9.1 Measure and improve scale.**
  - [ ] Baseline and compare scanning, filesystem concurrency, memory, repeated probes, lookup, scheduling, DOM size, network requests, and refresh frequency on representative libraries.
  - [ ] Measure large game galleries and add pagination or incremental rendering where needed. Verify equivalent counts, ordering, and lightbox navigation.
- [ ] **9.2 Keep responsibilities focused.**
  - [ ] Split cache, migration, scanner, dates, grouping, JPEG XR, metadata, and job logic where boundaries help. Keep route handlers and vanilla UI coordinators readable and reuse existing validation and render capability code.
- [ ] **9.3 Verify security and resource limits.**
  - [ ] Review traversal, symlink and junction escapes, source races, cleanup scope, cache authorization, share token isolation, CSRF, rate limits, and diagnostic redaction.
  - [ ] Use argument-array subprocess calls, bounded time, output and concurrency, local input restrictions, and sensible decode size limits. Verify malformed input and path edge cases with fixtures.
  - [ ] Preserve non-root Docker execution and the read-only capture mount. Exercise permissions, cache symlinks and custom UID/GID in CI.

- [ ] **9.4 Runtime and Dependency Modernization.**
  - [ ] Inventory the supported Node.js versions, Docker base, npm dependencies and lockfile, FFmpeg/FFprobe, JPEG XR decoder, Linux runtime utilities and CI actions. Record current versions or pins, upstream maintenance status, advisories and compatibility constraints.
  - [ ] Select and document upgrades or retained pins with a reason for each. Review breaking API and codec changes, native Linux installation, Docker image size and amd64/arm64 package availability. Preserve the Node 22 and 24 test contract unless a separate support change is approved.
  - [ ] Apply selected upgrades in reviewable batches. Verify clean locked installs, audit results and image builds. Run the authentication, sharing, migration, cache, JPEG XR and software-rendering regressions. Record hardware-specific checks separately.
  - [ ] Record the tested versions, deferred updates and rollback steps before Phase 10 records its final compatibility and performance results.

## Phase 10 — Testing and regression verification

- [ ] **10.1 Extend the automated suite.**
  - [ ] Cache identity, source/config invalidation, library isolation, concurrency, interrupted renders, safe orphan cleanup, and offline mounts.
  - [ ] Valid legacy thumbnails and previews, ambiguity and corruption, restart and idempotency, and v1.5.0 configuration, authentication, favorites and share preservation.
  - [ ] Real JPEG XR decoding on native Linux and in Docker, including the qualified fallback, missing/corrupt input, SDR/HDR validation, full-size renditions, thumbnails, lightbox, token-scoped sharing, and original downloads. Record fixture redistribution rights or generation recipes.
  - [ ] Verified and unrelated companion candidates, standalone JXR, grouping toggle, favorite state, and legacy shares.
  - [ ] Steam clip/screenshot, Xbox, Switch and validated PC dates, UTC and local zones, timezone configuration, invalid and future dates, missing tags, manual overrides, sorting and pagination, and `mtime` fallback.
  - [ ] Add/delete/rename/replace, older-file changes, unchanged counts and newest timestamp, event bursts, partial writes, storage disconnect and recovery, and browser state during refresh.
  - [ ] Task progress, pause and resume, retries, reports, duplicate prevention, concurrency, restart recovery, authorization, rate limits, and CSRF.
- [ ] **10.2 Verify platform compatibility.**
  - [ ] Run automated native Linux suites on Node 22 and 24 with software rendering. Run Linux Docker on amd64/arm64 with real media, default and custom identities, and decoder coverage. Verify regular desktop and mobile browser access independently of the server's host support.
  - [ ] Keep manual GPU results separate from automated checks. Revisit the physical encodes deferred from Phase 0. Verify qualified Linux VAAPI, NVENC, QSV and any retained Linux AMF paths on suitable hardware as available, alongside software fallback. Record hardware, drivers, architecture, and unsupported or untested cases. Identify Docker Desktop results explicitly if tested.
- [ ] **10.3 Record performance results.**
  - [ ] Test approximately 100, 1,000, 5,000 and 10,000 captures. Record initial and incremental scan time, Recent API latency, browser gallery loading time, memory, rendering throughput, migration reuse/regeneration, and cache storage.
  - [ ] Record host, filesystem, media mix, FFmpeg/runtime versions, warm/cold cache conditions, sample counts, and methodology. Record measured results separately for baseline and changed builds.

## Phase 11 — Documentation and release preparation

- [ ] **11.1 Update setup and upgrade documentation.**
  - [ ] Update README, roadmap, Linux and Docker setup, environment variables, decoder installation, cache migration and cleanup, and troubleshooting. Document timezone behavior, compatibility, operational limitations, and relocation for users moving from native Windows or macOS.
- [ ] **11.2 Write the v2.0.0 changelog and prepare versioning.**
  - [ ] Add a tracked `CHANGELOG.md` release entry and update the ignore rule currently covering it. Include features, fixes, performance results, upgrade behavior, the breaking native hosting change, limitations, and optional dependencies.
  - [ ] Verify the application, package manifest, lockfile and `/api/version` agree on `2.0.0` at release preparation.
- [ ] **11.3 Complete release verification.**
  - [ ] Run checks, tests, doctor, media smoke tests, and CI. Record compatibility and remaining limitations. Review the readiness checklist and obtain explicit approval before committing, pushing or publishing release changes.

## Architecture decisions

- Keep single-library configuration, local JSON state, and the vanilla frontend. Put generated media in managed app state and open original captures for reading.
- Derive keys from physical source identity and a per-category render recipe. Serve only published media. Keep rendering and maintenance in bounded background workers.
- Preserve physical paths and token records while deriving the logical gallery model from verified evidence. Store date overrides separately from original media and existing user state.
- Make scan health, inventory revision, and render readiness explicit. Background status reads return recorded state and leave discovery and rendering to their schedulers.
- Reuse legacy output only with corroborated provenance and compatibility. Let unverifiable entries regenerate and retain legacy data until safe retirement is possible.

## Known issues and release risks

- **Decoder packaging and HDR.** Phase 0 selected a source-pinned decoder on Debian. Phase 3 must verify HDR intermediate precision and tone mapping. Monitor decoder fixes independently of distribution FFmpeg updates.
- **Host relocation.** Shares may store v1.5.0 absolute paths and an old canonical root. A capture-path change alone leaves those rows pointing at the old host. Validate relocation by root and relative path, preserve token and expiry, and leave ambiguous records recoverable. Preserve caches until Phase 2 can verify provenance.
- **Timestamp semantics.** Capture products and exporters can use different clocks for similar filenames. Confirm UTC, local, and export-time cases against real samples with known timezone and capture time before assigning a rule.
- **Legacy provenance.** v1.5.0 offers no source namespace or per-entry recipe. Reuse rate will depend on the available source evidence. Measure it with representative archives.
- **Mount health and ownership.** A missing mount can expose a readable empty directory. Agree on conservative retention for that case and verify behavior on actual network or bind mounts. Phase 1 enforces one server per local state directory with a kernel lock. Phase 6 still needs trustworthy mount-health evidence for orphan decisions.
- **Platform verification.** Linux Node 22 and 24 regression tests passed natively on Mint and in containers. The checked-in workflow defines native GitHub runners for release CI. Physical GPU encoding, HDR fixtures, and library performance measurements remain later-phase work.

## Release readiness checklist

- [ ] A v1.5.0 installation upgrades with settings, authentication and sessions, favorites, and valid links preserved. Valid legacy media is reused when verified.
- [ ] Cache keys are collision-free and cleanup, migration, and recovery preserve originals and tolerate unavailable libraries.
- [ ] JPEG XR viewing, downloads and sharing work across qualified environments. Verified companions, accurate capture dates, and metadata behave consistently.
- [ ] Library revisions, paging, and background tasks reflect real state. Large libraries stay responsive and active playback survives refresh.
- [ ] Security tests and complete verification suite pass. Native Linux, Docker, desktop/mobile browser, software and Linux hardware results and limitations are recorded.
- [ ] Docker is documented as primary, native Linux support is verified, and native Windows/macOS users have a tested migration path. Capture format and capture-origin behavior stay compatible.
- [ ] README, roadmap, changelog, setup, and troubleshooting are accurate. App and package version agree. Explicit release authorization is recorded before pushing or publishing.

## Out of scope

SQLite migration, multiple configured library directories, advanced capture search or filtering, timeline navigation, custom albums and collections, game artwork, video trickplay previews, general-purpose video transcoding, AI-powered search, library analytics, multi-user accounts, and a frontend framework migration.
