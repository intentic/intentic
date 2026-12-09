import { toneTint } from "@intentic/extension-ui/tone";

// The pieces this extension's (i) diagrams draw with, spelled as the editor's own explainers spell them
// (_editor/web/src/components/explainerAtoms.ts), so a card here reads as one family with the sandbox's: a box is a
// thing, a tinted box is the outcome a reader wants, an arrow is what happens next. Copied, not imported: an extension
// reaches the editor only through @intentic/extension-ui, and these strings are not part of its versioned surface.

/** The diagram's own ground inside the card, so its boxes read as one figure rather than as more of the card. */
export const FIGURE = `m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3`;
/** A thing in a diagram: a post, a holder, a step. */
export const BOX = `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-line bg-card px-1.5 py-0.5 text-2xs text-content`;
/** A box that is the outcome a reader wants. */
export const BOX_GOOD = toneTint(
    `success`,
    `strong`,
    `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-2xs text-content`,
);
/** A larger area in the same tone: what others are left with. */
export const AREA_GOOD = toneTint(`success`, `strong`, `border text-content`);
/** A lane's name, above or before what it draws. */
export const LANE = `text-2xs font-medium text-subtle`;
/** An arrow between steps. */
export const ARROW = `shrink-0 text-2xs text-subtle`;
