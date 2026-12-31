# skins

The editor's whole look, worn as one `data-skin` attribute on `<html>`, plus the wallpapers behind the agents board.

## Rules

- Settings offers five looks: System, Light, Dark, Silver and Sunset. Sunset is the default until somebody chooses a look, and is what System means on Intentic OS. Dark is the `sanctum` skin and keeps that name in storage and in the native apps.
- Sunset is the `sanctum-sunset` skin: Sanctum cut in slate. `sanctum.css` is scoped to `[data-skin|="sanctum"]`, which matches both, and `sunset.css` answers its materials. Change a shape in `sanctum.css` and Sunset follows.
- `themeRow.ts` defines the looks and resolves stored choices. Vite inlines `appearance.ts` in each page so the first frame uses the same rules as `useSkin`.
- A look answers `--ui-light` and `--ui-shadow-tint` first: the kit's plates, chips, hovers, lips and drops are mixed from them. `sanctum.css` says `--ui-light` where it lights something, never its colour, or Sunset wears a lamp's light under its sky.
- For a new skin, extend `LOOKS`, scope its stylesheet to its attribute, add the Settings label and icon, and update Desktop’s `Look`, with its colours in `windows/mode.rs`, and Android’s `Looks`.
- Sunset lights its own picture: `dusk-dark.png` is cut to one at rest and one lit, and `DuskLight.vue` lets the lit one through where the board's cards, or the assistant's page, leave room.
- The Android app draws Sunset itself, from these sheets. After a change to `sunset.css`, run `node _editor/android-app/scripts/theme.mjs`.
- Intentic OS wears Sunset outside the app too: its lock screen, notifications and bar carry these colours by hand in `_hosts/os/image/desktop/usr/lib/os/desktop/`, and `wallpaper:art` makes the lock screen's picture.
- A new wallpaper needs dark and light masters in `src/assets/wallpaper/`, its name in `WALLPAPERS`, its rules in `wallpapers.css` and a label in every locale. Then run the command below and commit the output.

```sh
pnpm --filter @intentic/web wallpaper:art
```

## Key files

- [useSkin.ts](useSkin.ts): the setting and how `system` resolves.
- [themeRow.ts](themeRow.ts): the five looks.
- [useWallpaper.ts](useWallpaper.ts): the wallpaper setting.
