# skins

A skin is the editor's whole look, worn as one `data-skin` attribute on `<html>`; this directory holds the skin's stylesheet, the preference that picks it, and the wallpapers behind the agents board.

```mermaid
flowchart LR
    choice["ui-skin<br/>system · none · sanctum · sanctum-slick · silver"] --> skin(["useSkin"])
    scheme["colour scheme<br/>light · dark"] --> skin
    skin -->|"sanctum · sanctum-slick · silver"| attr["html data-skin"]
    skin -->|"none"| plain["no attribute<br/>plain look"]
```

- `sanctum.css`, `sanctum-slick.css` and `silver.css` scope every rule to their own `[data-skin=...]` and are imported
  by `src/styles.css`, so the skin `none` needs no stylesheet: it writes no attribute and the app shows its plain look.
- The setting is stored under `ui-skin` and holds `system`, `none`, `sanctum`, `sanctum-slick` or `silver`. `system` is
  the default and follows the colour scheme: dark wears `sanctum`, light wears `none`, and an OS that flips at dusk
  carries the look with it. Sanctum Slick and Silver are worn only when picked.
- Every skin is built on a dark canvas and has no daylight dress. Pinning one with `setSkin` also sets the scheme to
  dark. Settings offers them as three of six looks on the theme row (`themeRow.ts`) rather than as their own control,
  since two controls could put a light scheme under a dark skin.
- `index.html` runs the same rule in its pre-paint script, so the attribute is in place before the bundle loads
  and there is no flash of the plain look. Anything that needs a fixed look, such as the screenshot tooling, writes
  `ui-skin` and `ui-color-scheme` before boot. A profile link no longer does (2026-11): the look is the person's own,
  given the plain light one once only when their first sandbox is made hands-off and they never chose
  (`features/setup/add/seedLook.ts`).
- Sanctum's accent is its gold. It restates the whole `--color-primary-*` ramp, with 500 as the house gold and
  300 as the bright gold, so every selection, tab, check, toggle, focus ring and the Send button share that one
  metal (the rule is "One signal colour" in [../../../ui/README.md](../../../ui/README.md)). The open sandbox's
  colour tints its rail's stone (`sandboxColor.css`), as it does the rail in every look.
- Sanctum Slick is a copy of Sanctum dressed as a soft, calm interface, so the two can be compared on the theme row and
  `diff sanctum.css sanctum-slick.css` shows the treatment. Same ash stone, cream ink and gold ramp. The sandbox shell's
  rail, middle and docked chat float as rounded panes in a darker room, with an 8px gutter round and between them
  (a leading margin on each pane rather than a grid gap, since a tucked chat leaves a 0px column). Elevation is light:
  a raised surface is a step lighter, has a lit lip along its top and a wide shadow tinted warm, and drawn rules become a
  hairline of light. Grain, pitting and veining are gone, and only the room keeps a faint tooth. A picked row, rail tile,
  pill or session card is raised out of its tray with a fine gold hatch on its face, with no edge capsule. The sandbox
  switcher is the one solid gold plate on the rail. Section and field labels are sentence case in the muted ink, and
  headings drop their carved shadow. The bronze loud button is kept as the one ornament. Shared rules that single out
  Sanctum (`primeng.css`'s gilded button, `dialog.css`'s rules, `styles.css`'s card paint, `sandboxColor.css`'s rail)
  name Sanctum Slick beside it.
- Silver is smoked glass in a misty room, in neutral greys. The room is `valley-ground.avif`, the valley blurred past
  recognition (`wallpaper:art` makes it). The canvas, the rail, the panes and the raised surfaces (composer, dialogs,
  menus) each paint that same ground, fixed to the window, under a near-opaque veil of their own tone. Only 3–5% of
  the room shows through, a few grey levels across the window, so wide surfaces stay calm instead of reading as a
  gradient. Each surface stays opaque and never stacks darker when nested. The quieter inks (`muted`, `subtle`) are
  set for the lightest surface they sit on, the composer, and keep 4.5:1 there. Elements that also carry a `hover:bg-*`
  utility keep a plain colour, so their hover still shows. Separation comes from tone, not drawn rules. The accent
  ramp is near-colourless silver, and the loud button is a polished plate. Over a wallpaper, the board's cards are
  true `backdrop-filter` glass. Their hover fades a wash in over the fill instead of swapping the fill, which made
  the card flash clear. The valley wallpaper has its own Silver cut, `valley-silver-*.avif`, with the sky's glow
  toned down (`wallpaper:art` makes it too). With the full glow, the left of the board sat bright against the rail
  and the rail read as near-black.
- A new skin needs its name in `Skin` and `SKINS`, a stylesheet scoped to its attribute, its name in the
  pre-paint scripts (`index.html`, `_site/demo/index.html`, the desktop app's `local.html` and `sandbox.html`),
  a place on the theme row, and a spelling in the desktop app's `Look` and the Android app's `Looks`.

## Wallpapers

A wallpaper is a picture behind the agents board (`/agents`), picked on its own row in Appearance and worn under any of
the six looks. On Intentic OS's screen it is also the system's ground: the bar across the top is frosted glass over it
and Home with no sandbox is the bare desktop (`.os-desktop`), the same picture pinned to the window under both, while the
rail stays solid (the last block of `wallpapers.css`). `useWallpaper.ts` stores it under `ui-wallpaper` (`none`, `mist` or `valley`, `mist` by default) and writes it as
`data-wallpaper` on `<html>`; `wallpapers.css` draws it as the backgrounds of `.agents-board`. All other views keep
their normal canvas background. The scheme picks each picture's dark or light version and its scrims, and every picture is toned the
same way: dimmed by a veil that keeps its own hue (warm paper by day, dark by night), never desaturated, which read as grey. While one is worn the board's lane headers drop their
canvas band and stop pinning, since a pinned header with nothing behind it would slide over the cards under it.

- A picture's masters are `src/assets/wallpaper/<name>-dark.png` and `<name>-light.png`, 16:9;
  `pnpm --filter @intentic/web wallpaper:art` encodes every master into the AVIF rungs under
  `public/assets/wallpaper/`, which are committed, plus the blurred grounds its `GROUNDS` list names.
- Picking a look never changes the wallpaper, Silver included: the two rows are independent, so a picture someone
  chose stays chosen when they try another look.
- A new wallpaper needs its masters, its name in `WALLPAPERS`, its `--wallpaper-art` rules in `wallpapers.css` and
  a `settings.appearance.wallpaper.<name>` label in every locale.

## Key files

- [useSkin.ts](useSkin.ts) — the preference, the rule that resolves `system`, and the dark pin.
- [sanctum.css](sanctum.css) — the carved-stone skin, as role tokens and surfaces under `[data-skin="sanctum"]`.
- [sanctum-slick.css](sanctum-slick.css) — Sanctum's copy with soft, floating panes, under `[data-skin="sanctum-slick"]`.
- [silver.css](silver.css) — the frosted-glass skin, under `[data-skin="silver"]`.
- [themeRow.ts](themeRow.ts) — how the six looks map onto scheme and skin.
- [useWallpaper.ts](useWallpaper.ts) — the wallpaper preference and the attribute it writes.
