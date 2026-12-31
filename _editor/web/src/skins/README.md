# skins

The editor's whole look, worn as one `data-skin` attribute on `<html>`, plus the wallpapers behind the agents board.

## Rules

- Settings offers four looks: Sunset, Sanctum dark, Sanctum light and Silver. Sunset is the default until somebody chooses. None follows the operating system.
- Code, storage and the native apps call Sanctum dark `dark` (its skin is `sanctum`) and Sanctum light `light` (no skin). Keep those names: installed apps send them.
- A stored `system` is an old default, never a choice, so it opens in Sunset. Links from intentic.dev wrote it into browsers until 2026-11.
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

- [useSkin.ts](useSkin.ts): the setting, worn on the page.
- [themeRow.ts](themeRow.ts): the four looks, and which one stored choices make.
- [useWallpaper.ts](useWallpaper.ts): the wallpaper setting.
