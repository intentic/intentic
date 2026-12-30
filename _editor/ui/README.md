# ui

The design system every editor surface mounts, holding the Vue components, composables, icons, theme tokens, translations and the product's one markdown engine.

TypeScript source with no build of its own. The editor, the Desktop app's launcher and the shared-link page compile it in, and `extension-ui` hands extensions a slice of it. An app calls `installUi` once.

## Rules

- One signal colour: the accent ramp (`primary-*`) marks where you are, what is on, focus and the primary action. Status uses `success`, `warning`, `danger` and `info`, never the accent.
- Tone strengths are spelled only in `lib/tone.ts`. Sizes, inks and radii are recipe variants in `lib/ui.ts`, not class overrides.
- A surface reads the shadow and light tokens in `styles/semantic-colors.css`; it never writes a shadow of its own.
- A translucent ground (a wash, a plate, a chip, `bg-content/5`) is mixed from `--ui-light`, never from the ink, so a look that answers that one colour restyles them all. What floats on content wears `.ui-glass`.
- What a thing IS has one drawing: a state's dot (`ui.dot`), the disc behind a mark (`ui.disc`), a menu's row (`ui.menuRow`), a word that acts (`ui.textButton`), a value edited where it is read (`ui.value`), a quoted name (`ui.token`), a floating panel (`.ui-panel`), a card (`.ui-card`). Classes that spell one out fail `drawn-roles`; the pointer's one wash is `hover:bg-overlay`.
- Old recipe names (`ui.x("classes")`, `linkButton`, `inputSm`) still work because installed extensions call them.
- Use the primitive (`SegmentedControl`, `SearchBar`, `DisclosureRow`, `DatePicker`, `TimeField`) instead of drawing a copy.
- A new control with a value or a popup registers with `useAgentControl`, so agents can work it.
- A region that is still loading is drawn by `<Await>`. Its fallback uses the same containers as the answer, and draws fixed text for real. Nothing is counted or called empty before the read that says it.
- A remembered placeholder keeps everything a stylesheet can see of an element; only its paint is removed, in `styles/utilities.css`. Do not bring back a list of what matters. Check a change with `pnpm e2e:skeletons:replay`, and look at its pictures.
- An element only the placeholder draws (a bar, a dot, a picture's block) has a tag of its own, never `span`: a page's rule on its own `span`s would restyle it.
- Every dynamic import goes through `loadChunk`, and every reload the app starts through `noteReload`, or a missing chunk loops.
- Browser storage goes through `lib/browserStorage.ts`, which keeps each account's keys apart.
- The `./markdown` export holds no `.vue` files and touches no DOM on import, so node tests can load it.
- The kit's tests live in `_editor/web/src/design-system`. The editor's dev server shows every component at `/kit`.

## Key files

- [src/index.ts](src/index.ts): what apps import.
- [src/plugin.ts](src/plugin.ts): `installUi`.
- [src/lib/ui.ts](src/lib/ui.ts): the class recipes.
- [src/lib/tone.ts](src/lib/tone.ts): the tone vocabulary.
- [src/lib/skeleton/skeletonImprint.ts](src/lib/skeleton/skeletonImprint.ts): what a placeholder remembers of a view.
- [src/markdown/render.ts](src/markdown/render.ts): the sanitizing markdown renderer.
- [src/styles/index.css](src/styles/index.css): the one stylesheet import.
