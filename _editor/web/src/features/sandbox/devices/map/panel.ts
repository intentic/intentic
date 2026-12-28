import { type StatusVariant, toneFill } from "@intentic/ui";

// THE INSPECTOR'S ONE ANATOMY, shared by a sandbox's panel and a side's, so the two read as one kind of thing: a head
// (its mark, its name, where it stands in a dot and a word, its verbs), then what wants a hand as tinted strips of one
// short sentence and the press that settles it, then its facts as quiet labels beside clear values, then what a press
// on it is doing. One surface, rules between the bands, and never a box inside it.

/** The panel's one surface. */
export const PANEL = `flex min-w-0 flex-col rounded-xl bg-card shadow-sm`;
/** A band under the head: its facts, its activity. The rule is what separates them, not a second card. */
export const BAND = `flex min-w-0 flex-col gap-2 border-t border-line-subtle px-4 py-3 empty:hidden`;

// A fact as a label and a value, the label column wide enough for "Resources" so every value starts on one line.
export const FACT_ROW = `flex min-w-0 items-baseline gap-3`;
export const FACT_LABEL = `w-17 shrink-0 text-2xs text-subtle`;
export const FACT_VALUE = `flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs`;

// What wants a hand, as a strip in its tone's soft fill: no rim, since a bordered box inside the panel is a card in a
// card. Info is the page's own wash rather than blue, so a state (asleep, upkeep) does not read as an alarm.
export type StripTone = `info` | `warning` | `danger`;
export const strip = (tone: StripTone, ...classes: string[]): string =>
    tone === `info` ? [`rounded-lg bg-content/5 px-3 py-2`, ...classes].join(` `) : toneFill(tone, `soft`, `rounded-lg px-3 py-2`, ...classes);
export const STRIP_GLYPH = { info: `text-muted`, warning: `text-warning`, danger: `text-danger` } as const satisfies Record<StripTone, string>;

// Where a thing stands, as a dot and a word in the line's own ink rather than a chip; only a state worth acting on
// takes its colour into the word. The dot is the word's own `::before`, so it costs no element.
export const STATUS_DOT = `inline-flex shrink-0 items-center gap-1.5 before:size-1.5 before:shrink-0 before:rounded-full`;
export const DOT = {
    success: `before:bg-success`,
    warning: `before:bg-warning`,
    danger: `before:bg-danger`,
    info: `before:bg-info`,
    neutral: `before:bg-subtle`,
    primary: `before:bg-primary`,
} as const satisfies Record<StatusVariant, string>;
export const WORD = {
    success: `text-muted`,
    warning: `text-warning`,
    danger: `text-danger`,
    info: `text-muted`,
    neutral: `text-subtle`,
    primary: `text-muted`,
} as const satisfies Record<StatusVariant, string>;

// A home directory as `~`, the way a person types it: the full path is the hover and what the copy button copies. A
// panel 24rem wide broke `/home/radarsu/intentic/workspace-82789f4106b4` in the middle of its last word, the one part of
// it that says which folder it is.
const HOME = /^(?:\/home\/[^/]+|\/Users\/[^/]+|\/root|[A-Za-z]:\\Users\\[^\\]+)(?=[\\/]|$)/;
export const homeShort = (path: string): string => path.replace(HOME, `~`);

// THE PICTURE'S ONE LINE, shared by its systems, its sandboxes, its runners and its room, so every name, every bar and every
// figure on it stands in one column whichever box it is in. The room's lines are outside the boxes, and stand in from the
// card's edge by what a box takes (MachineMap.vue).
export const MAP_BOX = `flex min-w-0 flex-col rounded-xl bg-content/[0.04] p-1.5`;
/** What heads a box or a group in it: the Windows side, "Sandboxes", "Runners". A step over the lines under it. */
export const MAP_HEADING = `text-sm font-medium`;
export const MAP_ROW = `ui-row-select flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left`;
export const MAP_BAR = `block w-1/4 shrink-0 @lg:w-1/3`;
export const MAP_FIGURE = `w-28 shrink-0 whitespace-nowrap text-right text-2xs tabular-nums text-subtle`;
