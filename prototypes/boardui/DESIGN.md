# Stash frontend design specification

## Design direction

Stash is a browser for game captures. On a desktop, the first view opens on the media timeline with a persistent floating sidebar and a compact view toolbar. Navigation, search, and view options stay within reach while the gallery scrolls. The canvas uses the available width, including on ultrawide displays.

| Reference | Application in Stash |
| --- | --- |
| BoardUI dashboard | Adapt the floating panel, grouped navigation, icon rail, compact control sizes and spacing. Use BoardUI primitives for buttons, search, filters, menus, drawers, dialogs, tooltips and skeletons. [Dashboard template](https://www.boardui.com/templates/dashboard) · [Sidebar source and examples](https://www.boardui.com/components/sidebar) |
| Linear | Use Inter, compact headings, quiet controls, and a clear hierarchy between navigation, view controls and the work area. [Linear UI refresh](https://linear.app/now/behind-the-latest-design-refresh) |
| Immich | Group captures by capture day. Lead with edge-to-edge thumbnails, density control, and month jumps. Use a predictable landscape grid for game captures and show uncropped media in the viewer. [Immich timeline and layout](https://immich.app/roadmap) |
| Steam | Present Games as a shelf of portrait covers with titles and capture totals. Open each game into a chronological gallery. Derive cover crops from the capture library. [Steam Library](https://store.steampowered.com/libraryupdate/?l=english) |

## Layout and interaction

| Surface | Behavior |
| --- | --- |
| Shell | The desktop shell uses a floating panel with one elevated surface. Collapse to a 60 px icon rail with tooltips and expand in place. Below 760 px, use a BoardUI drawer. Place search, theme and refresh in the top bar. |
| Recent and Starred | Use an edge-to-edge landscape grid with Compact, Comfortable and Large density presets. Each day has a date and capture count. A quiet month index appears on wide screens. Media retains date order when density changes. |
| Game library | Display portrait covers with typography and counts beneath the artwork. Selecting a game opens its own timeline and provides a clear return to the library. |
| Capture tile | Use a video duration label. Reveal the game name and star control on hover or keyboard focus. Keep the star control available on touch. An unavailable thumbnail keeps its frame and offers a readable error. A click or Enter opens the viewer. |
| Viewer and share | Show the capture filename and place media at full aspect ratio against a dim stage. Use previous and next controls, arrow keys, Escape with focus return, and a details toggle. Make sample clip playback, starring, download and share usable. A direct share route opens the selected sample capture. |
| Preferences and tasks | Put appearance, density and prototype state controls in an understated BoardUI dialog. Keep simulated library activity in its own view, accessible from the lower sidebar. |

## Obsidian Violet design tokens

Obsidian Violet is Stash’s chosen visual identity. The prototype extends BoardUI’s semantic variables and type utilities in [tokens.css](src/tokens.css). All glyphs in the app use Lucide at a consistent stroke weight.

| Token | Proposed value |
| --- | --- |
| Typeface | Inter variable, compact display tracking, regular or medium interface labels |
| Type | 28 px view titles, 15 px day headings, 13–14 px controls, 12 px supporting metadata |
| Spacing | 4 px base, 12 px shell inset, 16–28 px content inset, 5–10 px image gutters by density |
| Dark neutrals | Background `#0C0C0E`, surface `#151518`, elevated `#1B1B1F`, hover `#222226`, border `#29292E`, primary text `#FAFAFA`, secondary text `#A1A1AA` |
| Light neutrals | Background `#F7F7F9`, surface `#F1F1F4`, elevated `#FFFFFF`, hover `#E7E7EB`, border `#DCDCE2`, primary text `#202024`, secondary text `#575760` |
| Violet accents | Primary `#8247ED`, hover `#9255FF`, soft `#A78BFA`, deep `#6D28D9`. Apply to primary actions, active filters, selection markers, progress and keyboard focus. Navigation and secondary actions use neutral surfaces. |
| Shape and depth | 14 px floating sidebar, 6–8 px controls, 5 px media corners. Elevation reserved for the sidebar, overlays and menus. |
| Motion | 120–220 ms opacity and layout transitions. Reduced-motion follows the browser preference. |

BoardUI’s primary button retains its gradient, shadow, hover crossfade and press motion. The hover gradient blends the violet hover color into the highlight so the white label meets the 4.5:1 contrast threshold across the gradient. [WCAG 2.2 text contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)

## Component architecture

| Component | Responsibility |
| --- | --- |
| `Gallery` | Own navigation, current query and filter, viewer queue, and fixture loading. Read and persist theme, density, sidebar and stars through a browser preferences helper. |
| `LibrarySidebar` | Adapt the relevant BoardUI DashboardSidebar structure and collapse behavior with Stash destinations. Compose it into the BoardUI Drawer on mobile. |
| `GalleryToolbar` and `CaptureTimeline` | Bind BoardUI search/filter/density controls to the gallery model. Group by capture day and render the month index, tiles and loading, empty and error layouts. |
| `GameLibrary` | Group and summarize capture fixtures by game and hand the selection back to the timeline. |
| `CaptureViewer`, `SharePage`, `Settings` and `BackgroundTasks` | Compose BoardUI controls, media, details and simulator state. Use a generated fixture link for the share preview. |
| Fixture module | Supply sample capture data, covers and playable video URLs. Model a delayed request, an empty library and a recoverable failure through Settings so these states can be reviewed. |

## Existing frontend and production handoff

| Existing surface | Behavior to carry forward after approval |
| --- | --- |
| `public/index.html`, `public/app.js` | Recent paging and sort order, Games platform filtering, Starred, grouping and variant selection. Keep visibility-aware refresh, revision and storage-health handling, scroll and focus restoration, and an active media player across refresh. |
| `public/common.js` | Keep session-aware requests, CSRF headers, and the compatible media player. |
| `public/tasks.js` | Keep authenticated task polling, backoff, queue and diagnostic states, CSRF mutations and cache confirmations. |
| `public/login.*`, `public/setup.*`, `public/share.*`, `public/expired.html` | Carry the approved visual language to the standalone flows. Keep setup token handling, login behavior, share expiry, format variants and original downloads. |

After visual approval, port the approved token values and interaction patterns onto the existing plain HTML, CSS and JavaScript entry points. Preserve existing routes, payloads, permissions, storage safeguards and playback behavior. Live app integration, setup and sign-in remain production design and verification tasks. Phase 8A remains open through approval and regression testing.

## Review checklist

- Browse Recent and Starred across all density presets, open a game, and jump between months.
- Check whether captures dominate at desktop and ultrawide sizes and the drawer fits on a phone.
- Compare the same timeline and viewer in light and dark themes.
- Open Settings and exercise empty and failed loads. Retry from the error and check the loading skeleton.
- Use keyboard navigation, play a clip, and open or download a sample through its share link.
