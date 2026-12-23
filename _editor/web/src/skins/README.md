# skins

The editor's whole look, worn as one `data-skin` attribute on `<html>`, plus the wallpapers behind the agents board.

## Rules

- Settings offers four looks: System, Light, Dark and Silver. Dark is the `sanctum` skin and keeps that name in storage and in the native apps.
- `index.html` repeats the rule before the app loads, to avoid a flash.
- A new skin needs: its name in `Skin` and `SKINS`, a stylesheet scoped to its attribute, the pre-paint scripts (`index.html`, `_site/demo/index.html`, the Desktop app's `local.html` and `sandbox.html`), a place in the theme row, and a spelling in the Desktop app's `Look` and the Android app's `Looks`.
- A new wallpaper needs dark and light masters in `src/assets/wallpaper/`, its name in `WALLPAPERS`, its rules in `wallpapers.css` and a label in every locale. Then run the command below and commit the output.

```sh
pnpm --filter @intentic/web wallpaper:art
```

## Key files

- [useSkin.ts](useSkin.ts): the setting and how `system` resolves.
- [themeRow.ts](themeRow.ts): the four looks.
- [useWallpaper.ts](useWallpaper.ts): the wallpaper setting.
