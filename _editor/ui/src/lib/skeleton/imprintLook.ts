import { barOf, FALLBACK_FONT } from "./imprintText.js";

// How an element reads to the eye: whether it paints anything, whether it is one thing (a button, a badge, a picture)
// or a box of others, and what it shows where it is a field.

// A painted control or badge no larger than this is drawn as one block; anything bigger (a clickable card, a row
// with a hover fill) is a container and keeps its insides. Anything painted and no taller than a badge is one, however
// it lays out: a status pill is often a flex row of a dot and a word.
const CHIP_HEIGHT = 40;
const CHIP_WIDTH = 320;
const BADGE_HEIGHT = 28;
// The largest face or plate the kit draws is a profile's, just under this.
const MARK_SIDE = 64;
const TRACK_HEIGHT = 12;

// Elements whose own tag carries layout (a table's, a list's) or default styling the classes assume (a button's).
const KEPT_TAGS = new Set([
    `a`,
    `abbr`,
    `article`,
    `aside`,
    `b`,
    `blockquote`,
    `br`,
    `button`,
    `caption`,
    `code`,
    `col`,
    `colgroup`,
    `dd`,
    `del`,
    `details`,
    `div`,
    `dl`,
    `dt`,
    `em`,
    `fieldset`,
    `figcaption`,
    `figure`,
    `footer`,
    `form`,
    `h1`,
    `h2`,
    `h3`,
    `h4`,
    `h5`,
    `h6`,
    `header`,
    `hr`,
    `i`,
    `ins`,
    `kbd`,
    `label`,
    `legend`,
    `li`,
    `main`,
    `mark`,
    `nav`,
    `ol`,
    `p`,
    `pre`,
    `s`,
    `samp`,
    `section`,
    `small`,
    `span`,
    `strong`,
    `sub`,
    `summary`,
    `sup`,
    `table`,
    `tbody`,
    `td`,
    `tfoot`,
    `th`,
    `thead`,
    `time`,
    `tr`,
    `u`,
    `ul`,
]);
// Drawn whole, whatever they look like: their insides are pixels or a value, not text that wraps.
export const BLOCK_TAGS = new Set([
    `audio`,
    `canvas`,
    `embed`,
    `iframe`,
    `img`,
    `input`,
    `meter`,
    `object`,
    `picture`,
    `progress`,
    `select`,
    `svg`,
    `textarea`,
    `video`,
]);
export const FIELD_TAGS = new Set([`input`, `select`, `textarea`]);
const CONTROL_ROLES = new Set([`button`, `checkbox`, `combobox`, `link`, `menuitem`, `option`, `radio`, `slider`, `switch`, `tab`]);
// A tick box or a switch lays an input of its own over what it draws, and is one control, not a box of them.
const CONTROLS = [
    `a`,
    `button`,
    `select`,
    `textarea`,
    `input:not([type="checkbox"], [type="hidden"], [type="radio"])`,
    `[role="tab"]`,
    `[role="radio"]`,
].join(`,`);

/** The alpha of a computed colour: `transparent`, `rgba(…, a)`, and the slash forms (`color(srgb … / a)`, `oklch(… / a)`). */
const alphaOf = (color: string): number => {
    if (color === `` || color === `transparent`) {
        return 0;
    }
    const slashed = /\/\s*([\d.]+)(%?)\s*\)\s*$/.exec(color);
    if (slashed !== null) {
        const value = Number(slashed[1]);
        return slashed[2] === `%` ? value / 100 : value;
    }
    const rgba = /^rgba\((?:[^,]+,){3}\s*([\d.]+)\s*\)$/.exec(color);
    return rgba === null ? 1 : Number(rgba[1]);
};

const VISIBLE_ALPHA = 0.02;

// How far apart the channels of a fill are where it is a colour with something to say, not a surface: a danger tint or a
// selected card stay under half of this in every look, and an app's plate, a failing build or a brand are well over.
const LOUD_CHROMA = 64;
const OPAQUE_ALPHA = 0.5;
const loud = new Map<string, boolean>();
let palette: CanvasRenderingContext2D | undefined;
// Asked of a canvas, which reads every way a sheet can write a colour.
const isLoud = (color: string): boolean => {
    if (alphaOf(color) < OPAQUE_ALPHA) {
        return false;
    }
    const known = loud.get(color);
    if (known !== undefined) {
        return known;
    }
    palette ??= pen({ willReadFrequently: true });
    if (palette === undefined) {
        return false;
    }
    palette.fillStyle = color;
    palette.fillRect(0, 0, 1, 1);
    const [red = 0, green = 0, blue = 0] = palette.getImageData(0, 0, 1, 1).data;
    const answer = Math.max(red, green, blue) - Math.min(red, green, blue) > LOUD_CHROMA;
    loud.set(color, answer);
    return answer;
};

const ruled = (width: string, style: string, color: string): boolean =>
    Number.parseFloat(width) > 0 && style !== `none` && alphaOf(color) > VISIBLE_ALPHA;

// A fill or a frame of its own, which a shadow is not.
const surfaced = (style: CSSStyleDeclaration): boolean =>
    alphaOf(style.backgroundColor) > VISIBLE_ALPHA ||
    (style.backgroundImage !== `` && style.backgroundImage !== `none`) ||
    ruled(style.borderTopWidth, style.borderTopStyle, style.borderTopColor) ||
    ruled(style.borderLeftWidth, style.borderLeftStyle, style.borderLeftColor);

// No shadow is `none` in a browser and `currentcolor none` in a test's DOM.
export const painted = (style: CSSStyleDeclaration): boolean => surfaced(style) || (style.boxShadow !== `` && !style.boxShadow.endsWith(`none`));

// Its insides start at its edge, as a list's row does and a button's do not: the page picked in a side menu is a painted
// button as wide as the menu, and drawn whole it was one slab among rows of glyphs and names (2026-12-23). A link's words
// start at its edge by default, so a pill made of one says nothing by it.
const isRow = (element: Element, style: CSSStyleDeclaration): boolean =>
    style.justifyContent === `space-between` ||
    (element.localName !== `a` &&
        !style.display.startsWith(`inline`) &&
        style.justifyContent !== `center` &&
        /^(?:left|start)$/.test(style.textAlign));

const isSquare = (width: number, height: number): boolean => Math.max(width, height) <= MARK_SIDE && Math.abs(width - height) <= 1;

// A face, or the letters that stand for one: neutral at every size, as the small ones are by being as short as a badge.
const isDisc = (style: CSSStyleDeclaration, width: number, height: number): boolean =>
    isSquare(width, height) && (style.borderRadius === `50%` || Number.parseFloat(style.borderRadius) >= width / 2);

// The rounded plate an app's glyph stands on, in its maker's colour, which need not be a bright one.
const isPlate = (style: CSSStyleDeclaration, { width, height }: DOMRect): boolean =>
    isSquare(width, height) && Number.parseFloat(style.borderRadius) > 0 && alphaOf(style.backgroundColor) >= OPAQUE_ALPHA;

// A meter's track, too wide to be drawn as one mark: a spent plan's is tinted for it.
const isTrack = (style: CSSStyleDeclaration, { height }: DOMRect): boolean =>
    height > 0 && height <= TRACK_HEIGHT && alphaOf(style.backgroundColor) > VISIBLE_ALPHA;

/** Whether an element's fill says something of what it holds, so its ghost wears the bar's ink in its place. */
export const saysSomething = (style: CSSStyleDeclaration, box: DOMRect): boolean =>
    isLoud(style.backgroundColor) || isPlate(style, box) || isTrack(style, box);

// A colour cut to a glyph by a mask (a brand's mark). A mask loads a file, so an imprint has none, and the colour without
// its cut is a bright square.
const isMasked = (style: CSSStyleDeclaration): boolean => (style.maskImage ?? ``) !== `` && style.maskImage !== `none`;

const isControl = (element: Element, role = element.getAttribute(`role`)): boolean =>
    element.localName === `button` || element.localName === `a` || (role !== null && CONTROL_ROLES.has(role));

const isEmpty = (element: Element): boolean => element.children.length === 0 && !/\S/.test(element.textContent);

// A painted thing a reader would call a control, a label or a mark rather than a region: a button, a badge, a pill, a
// status dot, a meter's fill. Drawn as a neutral block, so no colour a stale state painted (a green dot, an accent
// fill) is shown as if it were current.
export const isChip = (element: Element, style: CSSStyleDeclaration, [width, height]: readonly [number, number]): boolean => {
    // A shaded cell or row stays what it is: a block in its place would take the table's layout apart.
    if (!painted(style) || style.display.startsWith(`table`)) {
        return false;
    }
    // Words marked inside a sentence (inline code, a search hit) wrap with it, and a block does not.
    if (style.display === `inline` && !isEmpty(element)) {
        return false;
    }
    // A mark with nothing in it, as short or as narrow as a badge: a dot, an accent rule, a meter's fill. A large empty
    // surface (a graph's pane, a backdrop) stays itself, since a slab of skeleton grey would lie over everything on it.
    // One that a shadow alone draws is the line of it, not its box: a code editor's indent guides are a letter wide each. A
    // ring is a shadow as well, and round.
    if (isEmpty(element) && (height <= BADGE_HEIGHT || width <= BADGE_HEIGHT || isMasked(style))) {
        return surfaced(style) || Number.parseFloat(style.borderRadius) > 0;
    }
    // What holds controls of its own is a row of them, however slight: a strip of tabs over its hairline, a tray of
    // choices, a token with its ×. Drawn whole it was one grey slab where three names stood.
    if (element.querySelector(CONTROLS) !== null) {
        return false;
    }
    // A pill is often a row too, of a dot and a word. A control that is one is a list's: the open file in the tree.
    if (height <= BADGE_HEIGHT && width <= CHIP_WIDTH && !(isControl(element) && isRow(element, style))) {
        return true;
    }
    if (isDisc(style, width, height)) {
        return true;
    }
    if (height > CHIP_HEIGHT || width > CHIP_WIDTH || isRow(element, style)) {
        return false;
    }
    return isControl(element) || style.display.startsWith(`inline`);
};

export const tagOf = (element: Element, style: CSSStyleDeclaration): string => {
    if (KEPT_TAGS.has(element.localName)) {
        return element.localName;
    }
    return style.display.startsWith(`inline`) ? `span` : `div`;
};

const TRANSFORMS = [`transform`, `scale`, `rotate`] as const;
export const transformed = (style: CSSStyleDeclaration): boolean =>
    TRANSFORMS.some((property) => style[property] !== `` && style[property] !== `none`);

export const unseen = (style: CSSStyleDeclaration): boolean =>
    (style.opacity !== `` && Number(style.opacity) < VISIBLE_ALPHA) || style.visibility === `hidden` || style.visibility === `collapse`;

// A field with no frame of its own (the kit's `field-bare`, in a shell that draws the frame) shows only its line: what
// it holds, or its placeholder. Drawn as a slab it covered the shell it stands in, its glyph and its corners.
const TYPED = new Set([`email`, `number`, `password`, `search`, `tel`, `text`, `url`]);
const pen = (settings?: CanvasRenderingContext2DSettings): CanvasRenderingContext2D | undefined => {
    try {
        return document.createElement(`canvas`).getContext(`2d`, settings) ?? undefined;
    } catch {
        // a DOM with no canvas (a test's) measures no line and reads no colour: a field is a block there.
        return undefined;
    }
};
let measuring: CanvasRenderingContext2D | undefined;
export const fieldLine = (element: Element, style: CSSStyleDeclaration, width: number): readonly [number, number] | undefined => {
    const typed = element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && TYPED.has(element.type));
    if (!typed || painted(style)) {
        return undefined;
    }
    measuring ??= pen();
    if (measuring === undefined) {
        return undefined;
    }
    measuring.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const shown =
        element.value === ``
            ? element.placeholder
            : element instanceof HTMLInputElement && element.type === `password`
              ? `•`.repeat(element.value.length)
              : element.value;
    const line = measuring.measureText(shown.split(`\n`)[0] ?? ``).width;
    return [Math.floor(Math.min(line, width)), barOf(Number.parseFloat(style.fontSize) || FALLBACK_FONT)];
};
