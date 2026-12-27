# looks

What the site is made of, one stylesheet per look. [look.css](../look.css) says which one it wears; everything else on the site names a role and has no colour of its own.

| Look | In the app | Picture |
| --- | --- | --- |
| [sunset](sunset.css) | Sunset, what the app opens in | Hills in the mist after sundown |
| [sanctum](sanctum.css) | Dark | A photographed temple wall |
| [paper](paper.css) | Light | The temple, drawn on parchment |

[night.css](night.css) is what the dark looks share. It is imported by them and never worn.

## Rules

- To change the look, change the import in `look.css`. The preloads, theme colour, web manifest, screenshots, code and sharing cards follow.
- Every look answers the same tokens. A role you add to one, you add to all.
- A recipe that is the same in every look belongs in [system.css](../system.css).
- A look named after one of the app's keeps the app's values. When the app's change, copy them here.
- `node scripts/check-looks.mjs` holds all of this, and `pnpm test` runs it.

## A new look

1. Copy the nearest look to `<name>.css`. A dark one imports `night.css`.
2. Put its picture at `src/assets/plate/<name>.png`, name it in `scripts/plate-art.mjs`, and run that file.
3. Name what the app wears for it in `scripts/shots/catalogue.mjs` (`LOOKS`), and take its screenshots: `pnpm -C _site/site shots --look <name>`.
4. Import it in `look.css`, and run the check.
5. Read the words that stand on its picture, on a phone and at 1440px. Each needs 4.5:1, or 3:1 from 24px up. The `--role-plate-*` veils set it.
