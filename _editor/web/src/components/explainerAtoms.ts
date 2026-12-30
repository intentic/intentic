import { toneTint } from "@intentic/ui";

// The pieces every explainer diagram draws with (the (i) cards on the Tools settings, on Areas, on Roles), so they
// read as one visual language: a box is a thing (a command, a file, the agent), a bar is an amount, an arrow is what
// happens next. Here rather than beside one feature's explainers, since several features draw with them.

/** The diagram's own ground inside the card, so its boxes read as one figure rather than as more of the card. */
export const FIGURE = `m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3`;
/** The same ground for a figure that states its own gaps, or none (steps joined by a line). */
export const FIGURE_LOOSE = `m-0 flex flex-col rounded-lg border border-line-subtle bg-canvas/60 p-3`;
/** The glyph that leads a line of a figure, on its own small plate. */
export const GLYPH = `grid size-5 shrink-0 place-items-center rounded-md border border-line-subtle bg-card text-2xs text-muted`;
/** A thing in a diagram: a step, a file, a machine. */
export const BOX = `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-line bg-card px-1.5 py-0.5 text-2xs text-content`;
/** The same box, for the step a mechanism removes or makes cheaper. */
export const BOX_FADED = `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-dashed border-line px-1.5 py-0.5 text-2xs text-subtle`;
/** A box that is the outcome a reader wants. */
export const BOX_GOOD = toneTint(
    `success`,
    `strong`,
    `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-2xs text-content`,
);
/** A larger area in the same tone: what the agent is left reading, the share kept for you. */
export const AREA_GOOD = toneTint(`success`, `strong`, `border text-content`);
/** A lane's name, above or before what it draws. */
export const LANE = `text-2xs font-medium text-subtle`;
/** An arrow between steps. */
export const ARROW = `shrink-0 text-2xs text-subtle`;
/** One segment of a stacked bar; the caller gives it a width and a fill. */
export const SEGMENT = `flex h-5 min-w-0 items-center justify-center overflow-hidden rounded-sm px-1 text-[0.625rem] leading-none`;
