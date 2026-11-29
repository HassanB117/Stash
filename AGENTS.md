# Stash contributor instructions

## Start here

- Read [ROADMAP.md](ROADMAP.md) and [ARCHITECTURE.md](ARCHITECTURE.md) before implementation. Follow the current authorized scope and acceptance criteria. Phases 0 and 1 are complete within the approved local scope. Phase 2 implementation is authorized. Its separate native Linux verification is assigned to CI. Phase 3 requires authorization.
- Update `ROADMAP.md` immediately after each implemented and verified task. Include the test command, fixture, result, or CI link. Keep child tasks and acceptance checks visible, recalculate progress, and check a parent only when its children and acceptance criteria pass. Document decisions, blockers, skipped coverage, and measured results.
- Obtain explicit approval before committing, pushing, or publishing release changes. Prepare version references only at the authorized and verified release stage.

## Project conventions

- Docker is the primary deployment. Support the Linux container and native Linux on x86-64 and ARM64. Native Windows and macOS hosting ends in v1.6.0. Keep Windows/macOS desktop browser and mobile browser behavior, and preserve access through the Linux container on Docker Desktop where it works. Document any specific Docker Desktop test or support commitments. Capture origin, filename recognition and metadata handling are independent of the host OS.
- Use Node.js 22 or newer and test Node 22 and 24 on Linux. Use CommonJS modules in the backend, Express route conventions, plain HTML/CSS/JavaScript in `public/`, and local JSON state. Preserve Stash's existing visual style, responsive behavior and keyboard access.
- Keep the single configured capture library and the existing two-level capture layout. Use Linux path semantics for live files and account for legacy paths only where needed to import or read old state safely. Reuse validation, runtime, encoder and browser helpers where they fit. Keep core modules focused and avoid unnecessary dependencies.
- Keep this release within the roadmap. The app requires no database service, frontend framework, external account, hosted dependency, or telemetry.
- Keep rendering in bounded background workers. Media routes serve existing output and validate the original's authorization and existence. Preserve functional Linux hardware probes, AMD/Intel/NVIDIA acceleration where qualified, software fallback, and retries. Use actual source file signatures for cache and metadata validity and logical capture dates for gallery order.

## Originals and upgrade compatibility

- Treat captures as read-only. Never write, rename, move, delete, or overwrite a capture, or re-encode it in place. Write derivatives and temporary intermediates only under app state. Keep the Docker capture mount read-only and the app process non-root.
- Preserve existing `STASH_DATA_DIR` behavior, configuration and authentication, session secrets, favorites, and valid shares. Maintain compatibility with v1.5.0 state files and existing share URLs and expiry. Keep original downloads available. Test older fixtures before changing state formats or endpoint contracts.
- Document and verify how v1.5.0 Windows and macOS state moves to native Linux or Docker. Preserve relative capture paths and generated cache bytes where possible. Remap stored absolute share paths only with trustworthy root and original-file evidence. Preserve token and expiry and leave unresolved rows recoverable.
- Keep migration idempotent and restart-safe. Verify artifact structure and source provenance before reuse. Keep legacy media until validated replacements exist. Gate cleanup on proven cache ownership and trustworthy inventory. Treat offline storage, partial inventories, and ambiguous mounts conservatively. Require confirmation for destructive cache controls.
- Use disposable state and generated or redistribution-cleared fixtures for tests. Never point tests or diagnostic write probes at a real capture library or live state directory.

## Security and privacy

- Protect new private routes with authentication and appropriate limits. Require CSRF for mutations. Preserve public token validation, expiry, rate limits and `no-store`, and scope access to the authorized capture. Restrict detailed diagnostics to authenticated users and redact paths, secrets and tokens where appropriate.
- Validate relative paths and extensions. Resolve canonical source paths under the intended root and guard against symlinks, junctions and check/use races. Scope cache writes and deletions to managed cache storage and verify they cannot overlap originals.
- Invoke FFmpeg, FFprobe and qualified Linux decoders with argument arrays. Bound process time, output, concurrency and decode resource use. Verify decoder capability with test media and review package provenance, maintenance and compatibility.

## Development and verification

```sh
npm ci
npm run check         # JavaScript syntax
npm test              # node:test unit and API tests
npm run verify        # syntax checks and tests
npm run doctor        # runtime, state path, media tools, hardware probes
npm run smoke:media   # temporary media fixtures and software smoke test
npm run smoke:media -- --require-jpeg-xr
npm start             # use a separate absolute STASH_DATA_DIR for development
docker compose config --quiet
sh scripts/docker-smoke.sh stash:ci
```

Run app checks on native Linux or in a Linux container. Set `STASH_DATA_DIR` to a disposable absolute path before `npm start` or `npm run doctor`. API integration tests need loopback access. During Phase 0, move native CI to Linux on Node 22 and 24, and strengthen Docker checks on amd64 and arm64 for packaging, runtime identities, storage and real media. Report hardware-specific and emulated checks separately from automated native software checks. Record skipped or blocked checks in the roadmap.
