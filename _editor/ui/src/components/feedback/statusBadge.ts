// The badge's vocabulary, in a plain file so DOM-free callers can name a variant without pulling in the SFC. It is the
// kit's one tone vocabulary (tone.ts), under the name the badge has always had.
import type { IconName } from "../../icons/iconSets.js";
import type { Tone } from "../../lib/tone.js";

export type StatusVariant = Tone;

// A TAG'S GLYPH SAYS ITS TONE IN A SHAPE as well as a colour, so a problem reads as one without its hue: a dot for a
// state, a mark for one that went wrong. A caller with a glyph of the thing itself (a download for "Installed", a box
// for "From image", a pause for "Paused") passes it as `icon`.
export const TAG_GLYPH = {
    success: `circle-fill`,
    info: `circle-fill`,
    neutral: `circle-fill`,
    primary: `circle-fill`,
    warning: `exclamation-circle`,
    danger: `times-circle`,
} as const satisfies Record<StatusVariant, IconName>;

/** The tones whose words wear their ink: what went wrong, and what is new. The rest let the glyph say it. */
export const TAG_SPEAKS: ReadonlySet<StatusVariant> = new Set([`warning`, `danger`, `primary`]);

/** A tag reads in sentence case whatever its source string's case; `verbatim` keeps an identifier as written. */
export const sentenceCase = (words: string): string => (words === `` ? words : words.charAt(0).toLocaleUpperCase() + words.slice(1));
