// What an imprint is made of: the shapes a capture (skeletonImprint.ts) writes and a ghost (skeletonGhost.ts) draws.

/**
 * Bumped when the encoding below changes, or when a layout every view stands in moves under all their imprints at once;
 * a stored imprint of another version is ignored and taken again. 3: <SplitView> docked its index to the shell's rail
 * (2026-11-09), so an imprint taken before replayed the centred page the view no longer draws. 4: a view without an index
 * names itself in PageHeader over its page, not in the window's top bar (2026-12-03), and the docked index lost the empty
 * bar over its name, so an imprint taken before replayed a head the view no longer draws. 5: a block keeps all of its
 * classes, its inline style and its styled attributes (2026-12-23).
 */
export const IMPRINT_VERSION = 5;

/** What an element and a block both keep of how the page placed them. Strings are indices into the imprint's table. */
export interface ImprintPlace {
    /** Every class it had, so a list's repeated classes cost one entry. */
    c?: number;
    /** The inline style, minus anything that loads (`url(`) or was mid-animation. */
    s?: number;
    /** The attributes some stylesheet selects on, Vue's scoped markers (`data-v-…`) with them: name, value, name, value. */
    a?: readonly number[];
}

/**
 * An element kept as itself. Its optional fields are set one statement at a time as a capture finds them, so they are not
 * readonly.
 */
export interface ImprintElement extends ImprintPlace {
    /** Tag name, from a fixed list (`KEPT_TAGS`); anything else became `div` or `span` by how it laid out. */
    e: string;
    /** A table cell's span, which is layout and not paint. */
    x?: readonly [colspan: number, rowspan: number];
    /** An open `<details>`, or a control that was off: what the browser itself lays out or dims by. */
    o?: `open` | `disabled`;
    /** How far it was scrolled sideways: a strip of tabs too long for a phone opens with the one picked in view. */
    p?: number;
    /** It opens on its end (`data-opens-at-end`), as a transcript does, so its ghost does too. */
    z?: 1;
    /** Its fill said something of what it held (an alarm, a brand's colour, a share to clean up): drawn in the bar's ink. */
    v?: 1;
    /** A painted run inside a line of text (inline code, a mark): its lines are bars, and its own fill is not drawn. */
    q?: 1;
    k?: readonly ImprintNode[];
}

/** One run of text: a bar height, and the width of each line it filled. */
export interface ImprintText {
    h: number;
    w: readonly number[];
    /** Its longest word, where it may break between words: what a row can squeeze it to, as it could the words. */
    m?: number;
    /** What it runs to on one line, where it wrapped on its own: a box sized by its words is that wide if it can be. */
    f?: number;
    /** How far in each line starts, in text whose spaces are kept: code is read by its indentation, in bars as in words. */
    d?: readonly number[];
}

/** Something drawn whole: a picture, an icon, a field, a button, a badge. Measured, and placed as it was. */
export interface ImprintBlock extends ImprintPlace {
    b: readonly [width: number, height: number];
    /** Its tag where that was a plain one; a picture's or a field's own is not, and is drawn as the ghost's (`skeleton-part`). */
    e?: string;
    /** Its corner radius as computed, when it had one. */
    r?: number;
    /** It flowed inline, so it stays inline-block rather than block. */
    i?: 1;
    /** It held its width in a tight row (an icon, a small button), so its ghost does too. */
    n?: 1;
    /** Its space is kept and nothing drawn in it: a drawing bigger than a glyph, or a thing that was not to be seen. */
    g?: 1;
    /** The dots of a small drawing whose space alone is kept: a commit graph's, one to a row, with no line between them. */
    u?: readonly (readonly [left: number, top: number, side: number])[];
    /** It held words, whose baseline is what a row of mixed things lines it up by. */
    t?: 1;
    /** It took a share of its row's spare room on top of its own width, and is drawn at what that came to. */
    y?: 1;
    /** A frameless field: only the line in it is drawn, this wide and this tall. */
    l?: readonly [width: number, height: number];
}

/** A `<style>` the page drew inside the region: its rules left with the content, and a look of classes alone lost their layout. */
export interface ImprintSheet {
    /** Its rules, minus anything that loads. */
    css: number;
}

/**
 * `0` is whitespace between inline things, kept as a space so the bars either side do not touch. `1` is an element that
 * was not displayed: which of its siblings is first, last or odd is a question it still answers.
 */
export type ImprintNode = ImprintElement | ImprintText | ImprintBlock | ImprintSheet | 0 | 1;

export interface SkeletonImprint {
    readonly v: typeof IMPRINT_VERSION;
    /** When it was taken (epoch ms): what the store's pruning reads. */
    readonly at: number;
    readonly t: readonly string[];
    readonly root: ImprintElement;
}

export const isImprintText = (node: Exclude<ImprintNode, 0 | 1>): node is ImprintText => `w` in node;
export const isImprintBlock = (node: Exclude<ImprintNode, 0 | 1>): node is ImprintBlock => `b` in node;
export const isImprintSheet = (node: Exclude<ImprintNode, 0 | 1>): node is ImprintSheet => `css` in node;

/** The imprint of a region that showed nothing: drawn as nothing, where the fallback would promise rows. */
export const emptyImprint = (now = Date.now()): SkeletonImprint => ({ v: IMPRINT_VERSION, at: now, t: [], root: { e: `div` } });

/** Whether two imprints would draw the same, ignoring when each was taken. */
export const sameImprint = (left: SkeletonImprint, right: SkeletonImprint): boolean =>
    JSON.stringify(left.root) === JSON.stringify(right.root) && JSON.stringify(left.t) === JSON.stringify(right.t);
