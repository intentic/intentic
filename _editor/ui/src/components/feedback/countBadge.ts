import { tonePlate } from "../../lib/tone.js";
import type { IconName } from "../../icons/iconSets.js";

// The count chip every surface draws the same way: the rail's tile badge, the phone tab bar's, and a
// SegmentedControl option's. One table, because two of them drifted — the rail was moved to opaque plates and the
// segmented pill kept the 10–15% tint the plates replaced, so the same number wore two looks on one screen.
//
// THE PLATE SAYS SOMETHING WAITS FOR A PERSON. How many a list holds is a plain number beside its name, never this: a tab
// takes the plate only for an option with a `tone` (SegmentedControl.vue). `neutral` is a tile's inventory, whose corner
// has no word for a plain number to stand beside, and the same chip where the page it opens leads to what it counted.

export type CountBadgeTone = "neutral" | "info" | "warning" | "danger";

// A plate is the tone's own ink inverted, opaque (tone.ts says why). An unset tone is the resting count, which is
// what every core surface leaves it as.
export const countBadgePlate = (tone: CountBadgeTone = `info`): string => tonePlate(tone);

// The "99+" cap, shared rather than per surface: a product decision about how big a number is worth reading, not
// each caller's own rounding.
export const countBadgeText = (count = 0): string => (count > 99 ? `99+` : String(count));

// A MARK ON A PLATE IS THE SYMBOL ALONE. The plate already is the circle, so a glyph that brings its own frame
// (`arrow-circle-up`'s octagon) drew a ring inside the ring, and at a 9px glyph that frame took the ink the arrow
// needed: a blur of two outlines with a smudge between them. On the plate the frame is dropped and the symbol drawn
// heavier and larger (PLATE_MARK_INK), so it reads at a glance the way a digit does. Everywhere else the framed
// glyph keeps its frame: beside a label in a row it is the frame that says "this is a state, not an action".
const SYMBOL_ON_PLATE = new Map<IconName, IconName>([
    [`arrow-circle-up`, `arrow-up`],
    [`check-circle`, `check`],
    [`plus-circle`, `plus`],
]);

export const plateMark = (mark: IconName): IconName => SYMBOL_ON_PLATE.get(mark) ?? mark;

// The attention glyph is a disc with its sign knocked out of it: it IS the plate, so it is drawn alone in the tone's ink.
// On a plate of the same tone it was a ring around a dark disc.
const DISCS: ReadonlySet<string> = new Set<IconName>([`exclamation-circle`, `exclamation-triangle`, `exclamation`]);

export const platesItself = (mark: string | undefined): boolean => mark !== undefined && DISCS.has(mark);

// The same four volumes as ink alone, for that glyph and for a sentence-shaped badge.
const INK: Record<CountBadgeTone, string> = {
    neutral: `text-muted`,
    info: `text-link`,
    warning: `text-warning`,
    danger: `text-danger`,
};

export const countBadgeInk = (tone: CountBadgeTone = `info`): string => INK[tone];

// The pack's 2-unit line is drawn for a 16–20px glyph; on a plate the symbol is drawn at the digit's own 1em (10px on the
// rail) and that line went under a pixel. Three units is a pixel and a quarter, the weight of the chip's semibold digits. A CSS property, so
// it outranks the svg's presentation attribute without a prop on Icon; the spinner's own stroke is set on its path and
// stays as it is.
export const PLATE_MARK_INK = `[stroke-width:3]`;
