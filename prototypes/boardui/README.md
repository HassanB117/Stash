# Stash BoardUI prototype

This Phase 8A design study uses the Obsidian Violet identity, BoardUI's floating sidebar, a dense capture timeline, and a separate game-cover library. It includes Recent, Games, Starred, the capture viewer, a sample share page, Settings and Background tasks. The demo runs from a bundled library of 18 fictional captures. Stars, theme, density and sidebar preferences are stored in the browser. Refreshes, rescans and queue controls use simulated data.

The [design specification and component architecture](DESIGN.md) record the references, frontend inspection and production handoff. In Settings, use **Preview state** to inspect the loading, empty and error treatments.

## Run locally

Use Node 22.12+ or Node 24. Run these commands from the Stash repository root.

```sh
npm --prefix prototypes/boardui ci
npm --prefix prototypes/boardui run dev
```

Open the loopback address Vite prints. The production preview uses the same fixture library.

```sh
npm --prefix prototypes/boardui run build
npm --prefix prototypes/boardui run preview
```

## Design system and fixtures

The prototype uses free BoardUI component source and theme styles retrieved through the BoardUI connector. The floating sidebar adapts BoardUI's DashboardSidebar layout and collapse recipe. Stash's token overrides are in `src/tokens.css` and the layout is in `src/prototype.css`. Inter and Lucide are bundled locally. [BoardUI components](https://www.boardui.com/components)

The [BoardUI MIT license](BoardUI-LICENSE.txt) accompanies the included free source.

The 18 WebP captures were generated with the built-in ImageGen tool, cropped from two contact sheets, and saved in `public/captures/`. The three H.264 fixtures pan and zoom the Ridge Run, Ice Trial and Last Tram stills. The fictional game names and timestamps are sample labels.

<details>
<summary>ImageGen prompt</summary>

Use case: stylized-concept. Create a very wide 3-column by 2-row contact sheet of six different fictional videogame screenshots, strictly six panels in an equal 3x2 rectilinear grid, each panel internally widescreen, with no gutters or borders between panels. Top-left: a lone traveler in a red cloak facing a monumental ring set between dark mountain peaks, orange sunset in a smoky alien valley. Top-center: retro futuristic purple and pink neon-lit rainy alley, one dark silhouetted figure. Top-right: golden late-afternoon mountain pass winding road with a slate silver sports rally car, low camera angle. Bottom-left: red spacesuit figure with a tiny starship in a vivid rusty Mars canyon. Bottom-center: very tall mossy ruins in mist with a teal waterfall and one small traveler. Bottom-right: a dark-blue snowy mountain road under a green aurora and amber lights of a warm cabin. Original videogame worlds, premium AAA in-engine look, each shot visually distinct. No words, typography, marks, watermarks, logos, UI, or franchise references. Image is fixture media for a game capture gallery.

A precisely aligned wide 4-column by 3-row contact sheet, exactly twelve equal landscape panels, each a different in-engine screenshot from premium fictional games. Hard straight seams, no borders or gutters, 4 equal columns, 3 equal rows, no text labels, no logos, no UI. Colorful, detailed, realistic video game environments, creative directions vary distinctly per tile. Row 1 left to right: gigantic oceanic structure and fog around a lone sailor in a slate-blue storm; old Japanese-style alley with yellow lanterns and violet twilight; cream and black rally car carving ice at cyan dawn, side view; titan-sized brutalist ruins under fiery red sand and fractured flatlands. Row 2: spaceship approaching an enormous blue-green planet against deep blue space; amber-hazed ruined castle entrance with a lone traveler at center; rooftop cable car track running over a neon-red futuristic city at night; vivid leafy coastal roadway with a moving sports car and warm morning light. Row 3: lit interior of a Mars outpost window looking out into mauve mountains; alpine ski lodge at magenta sunset with snowy pine forest; deep teal underwater coral cavern with golden bioluminescence and a diver silhouette; giant derelict ring station in faint orange light against starfield. Volumetric lighting, atmospheric original 3D game screenshots, each scaled to its own full tile, every tile distinct and used independently in a private game capture gallery sample. No actual game franchises, copyrighted character details, typography or watermarks.
</details>
