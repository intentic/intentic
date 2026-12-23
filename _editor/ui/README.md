# ui

The design system every editor surface mounts, holding the Vue components, composables, icons, theme tokens, translations and the product's one markdown engine.

TypeScript source with no build of its own. The editor, the Desktop app's launcher and the shared-link page compile it in, and `extension-ui` hands extensions a slice of it. An app calls `installUi` once.

## Rules

- One signal colour: the accent ramp (`primary-*`) marks where you are, what is on, focus and the primary action. Status uses `success`, `warning`, `danger` and `info`, never the accent.
- Tone strengths are spelled only in `lib/tone.ts`. Sizes, inks and radii are recipe variants in `lib/ui.ts`, not class overrides.
- A surface reads the shadow and light tokens in `styles/semantic-colors.css`; it never writes a shadow of its own.
- Old recipe names (`ui.x("classes")`, `linkButton`, `inputSm`) still work because installed extensions call them.
- Use the primitive (`SegmentedControl`, `SearchBar`, `DisclosureRow`, `DatePicker`, `TimeField`) instead of drawing a copy.
- A new control with a value or a popup registers with `useAgentControl`, so agents can work it.
- A region that is still loading is drawn by `<Await>`. Its fallback uses the same containers as the answer, and draws fixed text for real.
- Every dynamic import goes through `loadChunk`, and every reload the app starts through `noteReload`, or a missing chunk loops.
- Browser storage goes through `lib/browserStorage.ts`, which keeps each account's keys apart.
- The `./markdown` export holds no `.vue` files and touches no DOM on import, so node tests can load it.
- The kit's tests live in `_editor/web/src/design-system`. The editor's dev server shows every component at `/kit`.

## Key files

- [src/index.ts](src/index.ts): what apps import.
- [src/plugin.ts](src/plugin.ts): `installUi`.
- [src/lib/ui.ts](src/lib/ui.ts): the class recipes.
- [src/lib/tone.ts](src/lib/tone.ts): the tone vocabulary.
- [src/markdown/render.ts](src/markdown/render.ts): the sanitizing markdown renderer.
- [src/styles/index.css](src/styles/index.css): the one stylesheet import.
