# skins

A skin is the editor's whole look, worn as one `data-skin` attribute on `<html>`; this directory holds the skin's stylesheet, the preference that picks it, and the wallpapers behind the agents board.

```mermaid
flowchart LR
    choice["ui-skin<br/>system · none · sanctum · silver"] --> skin(["useSkin"])
    scheme["colour scheme<br/>light · dark"] --> skin
    skin -->|"sanctum · silver"| attr["html data-skin"]
    skin -->|"none"| plain["no attribute<br/>plain look"]
```

- `sanctum.css` and `silver.css` scope every rule to their own `[data-skin=...]` and are imported by
  `src/styles.css`, so the skin `none` needs no stylesheet: it writes no attribute and the app shows its plain look.
- The setting is stored under `ui-skin` and holds `system`, `none`, `sanctum` or `silver`. `system` is the default
  and follows the colour scheme: dark wears `sanctum`, light wears `none`, and an OS that flips at dusk carries the
  look with it. Silver is worn only when picked. `none` is the plain look, which has no dark of its own: under a dark
  scheme it wears `sanctum` too (2026-12-03, when Sanctum became the Dark look and the plain dark was removed).
- Both skins are built on a dark canvas and have no daylight dress. Pinning either with `setSkin` also sets the
  scheme to dark. Settings offers four looks on the theme row (`themeRow.ts`), System, Light, Dark (the `sanctum`
  skin, which keeps that name in storage, the attribute and the native apps' protocol) and Silver, rather than a skin
  control of its own, since two controls could put a light scheme under a dark skin. A native app or a stored tab
  look that still says `sanctum` is read as Dark.
- `index.html` runs the same rule in its pre-paint script, so the attribute is in place before the bundle loads
  and there is no flash of the plain look. Anything that needs a fixed look, such as the screenshot tooling, writes
  `ui-skin` and `ui-color-scheme` before boot. A profile link no longer does (2026-11): the look is the person's own,
  given the plain light one once only when their first sandbox is made hands-off and they never chose
  (`features/setup/add/seedLook.ts`).
- Every look shares the kit's surface principles (2026-12-03, "Elevation is light, not lines; a picked thing
  stands on the plate" in [../../../ui/README.md](../../../ui/README.md)): raised surfaces catch a lit lip and a soft
  drop rather than a drawn rule, a picked row or tile stands on a neutral plate with its glyph in the accent (a picked
  session card takes a faint wash of the accent instead), section labels are sentence
  case, and the sandbox switcher's tile is a neutral plate under the logo. Cards take the room's one light from the
  top left rather than a face of their own, and the page casts a soft shade onto the rail behind it (2026-12-04, every
  look). A skin answers the tokens (`--ui-lip`, `--ui-plate`, `--ui-plate-shadow`, `--ui-room-light`,
  `--ui-card-shadow`, `--ui-rail-cast`, …) in its own light rather than restating the rules: Sanctum's room light is its
  gold, and Silver's is already in its glass, so it answers `--ui-room-light` with none.
- Sanctum is warm ash stone and gold, smooth: plates are gradients lit from above, the room keeps a whisper of grain,
  lips and hairlines are the stone's pale ink, drops the room's warm black, and a picked thing's plate is the stone a breath lighter, its glyph gold.
  The board's session cards have no hairline at rest and only the faintest lip, since a ring and the kit's lip round
  every card read as shiny rims (2026-12-03); a picked one carries the gold hairline over a 5% wash of gold.
  A committing button is limestone, the quiet tiers basalt, and the loud button the house's bronze cartouche. Its
  canvas is the plain dark's, and the rail is the column's stone a shade down with gilt light falling down it. The
  columns stay flush: floating them as rounded trays with gutters was tried and read as too many boxes (2026-12-03).
  A column docked beside the rail (`.ui-side-pane`: a hub's index, the workspace's files) is glass by its light alone:
  a glow of the room's light from the top left, fixed to the window, and a lit edge over a dark one where the drawn rule
  was. It is never translucent, since nothing stands behind it and the wallpaper belongs to the system's layer. A
  second, specular streak lower down read as shine and went.
  The sandbox's face on the overview (`.sandbox-nameplate`) is the one plate of another material, a warm umber veneer
  run to the card's edges whose grain shows only up close (2026-12-04). Every look has one: its shape is in
  `src/styles.css`, where the plain light look wears pale maple, and Silver answers with silvered driftwood
  (2026-12-08, picked over linen bookcloth and limestone, and over brushed steel and reeded glass).
  Until 2026-12-03 Sanctum was carved stone with a gold rule round every panel.
- Sanctum's accent is its gold. It restates the whole `--color-primary-*` ramp, with 500 as the house gold and
  300 as the bright gold, so every selection, tab, check, toggle, focus ring and the Send button share that one
  metal (the rule is "One signal colour" in [../../../ui/README.md](../../../ui/README.md)).
- Silver is smoked glass in a misty room, in neutral greys. The room is `valley-ground.avif`, the valley blurred past
  recognition (`wallpaper:art` makes it). The canvas, the rail, the panes and the composer each paint that same
  ground, fixed to the window, under a near-opaque veil of their own tone; what floats (dialogs, menus, popovers) is
  the kit's true glass instead, in the raised pane's tone (2026-12-21). Only 3–5% of
  the room shows through, a few grey levels across the window, so wide surfaces stay calm instead of reading as a
  gradient. Each surface stays opaque and never stacks darker when nested. The quieter inks (`muted`, `subtle`) are
  set for the lightest surface they sit on, the composer, and keep 4.5:1 there. Elements that also carry a `hover:bg-*`
  utility keep a plain colour, so their hover still shows. Separation comes from tone, not drawn rules. The accent
  ramp is near-colourless silver, and the loud button is a polished plate. Over a wallpaper, the board's cards are
  true `backdrop-filter` glass, as they now are in every look (`wallpapers.css`, 2026-12-21). Their hover fades a wash
  in over the fill instead of swapping the fill, which made the card flash clear. The valley wallpaper has its own Silver cut, `valley-silver-*.avif`, with the sky's glow
  toned down (`wallpaper:art` makes it too). With the full glow, the left of the board sat bright against the rail
  and the rail read as near-black.
- A new skin needs its name in `Skin` and `SKINS`, a stylesheet scoped to its attribute, its name in the
  pre-paint scripts (`index.html`, `_site/demo/index.html`, the desktop app's `local.html` and `sandbox.html`),
  a place on the theme row, and a spelling in the desktop app's `Look` and the Android app's `Looks`.

## Wallpapers

A wallpaper is a picture behind the agents board (`/agents`), picked on its own row in Appearance and worn under any of
the four looks. On Intentic OS's screen it is also the system's ground: the bar across the top is frosted glass over it
and the desktop is the bare picture (`.os-desktop`, `features/home/OsDesktop.vue`), the same picture pinned to the window under both, while the
rail stays solid (the last block of `wallpapers.css`). `useWallpaper.ts` stores it under `ui-wallpaper` (`none`, `mist` or `valley`, `mist` by default) and writes it as
`data-wallpaper` on `<html>`; `wallpapers.css` draws it as the backgrounds of `.agents-board`. All other views keep
their normal canvas background. The scheme picks each picture's dark or light version and its scrims, and every picture is toned the
same way: dimmed by a veil that keeps its own hue (warm paper by day, dark by night), never desaturated, which read as grey. While one is worn the board's lane headers drop their
canvas band and stop pinning, since a pinned header with nothing behind it would slide over the cards under it.
The worn picture never goes blank on the way back to the board: `useWallpaper.ts` holds an `Image` of it for as long as
it is worn, so the browser keeps it loaded while no board shows it, and `--wallpaper-ground` (the picture's own colours
as a gradient) lies under it, so a frame before it decodes is the picture's light, not the black canvas.

- A picture's masters are `src/assets/wallpaper/<name>-dark.png` and `<name>-light.png`, 16:9;
  `pnpm --filter @intentic/web wallpaper:art` encodes every master into the AVIF rungs under
  `public/assets/wallpaper/`, which are committed, plus the blurred grounds its `GROUNDS` list names.
- Picking a look never changes the wallpaper, Silver included: the two rows are independent, so a picture someone
  chose stays chosen when they try another look.
- A new wallpaper needs its masters, its name in `WALLPAPERS`, its `--wallpaper-art` and `--wallpaper-ground` rules in `wallpapers.css` and
  a `settings.appearance.wallpaper.<name>` label in every locale.

## Key files

- [useSkin.ts](useSkin.ts) — the preference, the rule that resolves `system`, and the dark pin.
- [sanctum.css](sanctum.css) — the warm stone and gold skin, as role tokens, the kit's light in its warmth, and its plates under `[data-skin="sanctum"]`.
- [silver.css](silver.css) — the frosted-glass skin, under `[data-skin="silver"]`.
- [themeRow.ts](themeRow.ts) — how the four looks map onto scheme and skin.
- [useWallpaper.ts](useWallpaper.ts) — the wallpaper preference and the attribute it writes.
