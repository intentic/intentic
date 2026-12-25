import type { Block, Inline, Picture } from "./readingDoc";

// THE PARTS OF A DOCUMENT OUT OF HTML that nobody runs: the tree is one `DOMParser` made, which loads nothing, and what is
// taken from it is words and addresses. An element this does not know gives what is in it and nothing of itself.

const MARKS = {
    B: `strong`,
    STRONG: `strong`,
    I: `em`,
    EM: `em`,
    CITE: `em`,
    DFN: `em`,
    VAR: `em`,
    CODE: `code`,
    KBD: `code`,
    SAMP: `code`,
    TT: `code`,
    MARK: `mark`,
    SUB: `sub`,
    SUP: `sup`,
    DEL: `strike`,
    S: `strike`,
    STRIKE: `strike`,
} as const;

/** What ends the line it is met in. */
const STANDS_APART =
    `p, div, section, article, main, aside, header, footer, address, center, figure, figcaption, h1, h2, h3, h4, h5, h6, ul, ol, dl, dt, dd, blockquote, pre, table, hr, details, summary, fieldset, form, video, audio, iframe, embed, object`;
/** What says nothing here: code, controls, and what the page itself keeps from being read aloud. */
const SILENT = `script, style, template, noscript, button, input, select, textarea, svg, canvas, nav, [hidden], [aria-hidden="true"]:not(img)`;

/** A picture lower than this is a word of its line, and one smaller each way than `DOT` nothing to see. */
const LOW = 48;
const DOT = 4;

export const addressOf = (written: string | null, base: string): string | undefined => {
    const trimmed = written?.trim() ?? ``;
    if (trimmed === `` || !URL.canParse(trimmed, base)) {
        return undefined;
    }
    const { protocol, href } = new URL(trimmed, base);
    return /^(?:https?|mailto|tel):$/u.test(protocol) ? href : undefined;
};

const pictureAt = (written: string | null, base: string): string | undefined => {
    const url = addressOf(written, base);
    return url !== undefined && /^https?:/u.test(url) ? url : undefined;
};
/** The largest of a `srcset`. */
const largestOf = (set: string | null): string | null => {
    const candidates = [...(set ?? ``).matchAll(/(\S+?)(?:\s+([\d.]+)[wx])?\s*(?:,\s|,?$)/gu)].map(([, url = ``, size]) => ({ url, size: Number(size ?? 1) }));
    return candidates.toSorted((one, other) => other.size - one.size)[0]?.url ?? null;
};
const lengthOf = (image: Element, side: `width` | `height`): number | undefined => {
    const said = Number.parseFloat(image.getAttribute(side) ?? ``);
    return Number.isFinite(said) && said > 0 ? said : undefined;
};

const pictureOf = (image: Element, base: string): Picture | undefined => {
    const sources = image.parentElement?.tagName === `PICTURE` ? [...image.parentElement.querySelectorAll(`source`)] : [];
    const url =
        pictureAt(image.getAttribute(`src`), base) ??
        pictureAt(largestOf(image.getAttribute(`srcset`)), base) ??
        // One a site brings in by a script of its own once it is scrolled to.
        pictureAt(image.getAttribute(`data-src`), base) ??
        pictureAt(largestOf(image.getAttribute(`data-srcset`)), base) ??
        sources.map((source) => pictureAt(largestOf(source.getAttribute(`srcset`)), base)).find((found) => found !== undefined);
    const [width, height] = [lengthOf(image, `width`), lengthOf(image, `height`)];
    if (url === undefined || ((width ?? DOT) < DOT && (height ?? DOT) < DOT)) {
        return undefined;
    }
    return { url, alt: (image.getAttribute(`alt`) ?? ``).trim(), ...(width !== undefined && height !== undefined ? { width, height } : {}) };
};

const isBlank = (part: Inline): boolean => (typeof part === `string` ? part.trim() === `` : part.kind === `break` || (`of` in part && part.of.every(isBlank)));

/** One line's words, single spaces between them and none at its ends. */
const tidy = (line: readonly Inline[]): Inline[] => {
    const joined: Inline[] = [];
    for (const part of line) {
        const before = joined.at(-1);
        if (typeof part === `string` && typeof before === `string`) {
            joined[joined.length - 1] = `${before}${part}`.replace(/\s+/gu, ` `);
        } else if (part !== ``) {
            joined.push(part);
        }
    }
    while (joined.length > 0 && isBlank(joined[0] ?? ``)) {
        joined.shift();
    }
    while (joined.length > 0 && isBlank(joined.at(-1) ?? ``)) {
        joined.pop();
    }
    if (typeof joined[0] === `string`) {
        joined[0] = joined[0].trimStart();
    }
    const last = joined.at(-1);
    if (typeof last === `string`) {
        joined[joined.length - 1] = last.trimEnd();
    }
    return joined;
};

const languageOf = (code: Element): string | undefined => {
    const named = [code, code.querySelector(`code`), code.parentElement, code.parentElement?.parentElement]
        .map((element) => /(?:^|\s)(?:language|lang|highlight-source|brush:)[-\s]?([\w+#-]+)/iu.exec(element?.getAttribute(`class`) ?? ``)?.[1])
        .find((found) => found !== undefined);
    return named?.toLowerCase();
};

/** Where what a frame shows is watched. */
const watchedAt = (url: string): string => {
    const video = /^https:\/\/www\.youtube(?:-nocookie)?\.com\/embed\/([\w-]+)/u.exec(url)?.[1];
    return video === undefined ? url : `https://www.youtube.com/watch?v=${video}`;
};

/** A table that only lays its page out: one column, or whole parts of the page in its cells. */
const isLayout = (table: Element, rows: readonly Element[]): boolean =>
    rows.every((row) => row.children.length < 2) || table.querySelector(`table, h1, h2, h3, ul, ol, blockquote, pre`) !== null;

class Blocks {
    readonly made: Block[] = [];
    private line: Inline[] = [];
    private ids: string[] = [];

    constructor(private readonly base: string) {}

    /** What was read so far is a paragraph, and what comes begins another. */
    end(): this {
        const of = tidy(this.line);
        this.line = [];
        if (of.length > 0) {
            this.put({ kind: `paragraph`, of });
        }
        return this;
    }

    private put(block: Block): void {
        const ids = this.ids.splice(0);
        this.made.push(ids.length === 0 ? block : { ...block, ids });
    }

    private within(element: Element): readonly Block[] {
        const inner = new Blocks(this.base);
        inner.read(element);
        return inner.end().made;
    }

    /** `element`'s own words in one line, whatever is in it. */
    private lineOf(element: Element): Inline[] {
        const inner = new Blocks(this.base);
        inner.read(element);
        return tidy(
            inner.end().made.flatMap((block): readonly Inline[] => {
                const { ids: _ids, ...part } = block;
                return `of` in part && part.kind !== `quote` ? [...part.of, ` `] : [];
            }),
        );
    }

    read(parent: Node, wrap: (line: readonly Inline[]) => readonly Inline[] = (line) => line): void {
        for (const node of parent.childNodes) {
            if (node.nodeType === Node.TEXT_NODE) {
                this.line.push(...wrap([(node.textContent ?? ``).replace(/\s+/gu, ` `)]));
            } else if (node instanceof Element || node.nodeType === Node.ELEMENT_NODE) {
                // SAFETY: a node of that type is an element, of this window or of the one its tree was made in.
                this.element(node as Element, wrap);
            }
        }
    }

    private element(element: Element, wrap: (line: readonly Inline[]) => readonly Inline[]): void {
        if (element.matches(SILENT)) {
            return;
        }
        const id = element.getAttribute(`id`) ?? (element.tagName === `A` ? element.getAttribute(`name`) : null);
        if (id !== null && id !== ``) {
            this.ids.push(id);
        }
        const tag = element.tagName.toUpperCase();
        if (tag === `BR`) {
            this.broken(wrap);
        } else if (tag === `IMG`) {
            this.image(element, []);
        } else if (tag === `MATH`) {
            const written = element.querySelector(`annotation[encoding="application/x-tex"]`) ?? element;
            this.line.push(...wrap([{ kind: `code`, of: [(written.textContent ?? ``).trim()] }]));
        } else if (element.matches(STANDS_APART)) {
            this.end();
            this.apart(element, tag, wrap);
            this.end();
        } else {
            this.run(element, tag, wrap);
        }
    }

    /** Two in a row are how pages without paragraphs make them. */
    private broken(wrap: (line: readonly Inline[]) => readonly Inline[]): void {
        const last = this.line.findLast((part) => typeof part !== `string` || part.trim() !== ``);
        if (typeof last === `object` && last.kind === `break`) {
            this.end();
        } else {
            this.line.push(...wrap([{ kind: `break` }]));
        }
    }

    private run(element: Element, tag: string, wrap: (line: readonly Inline[]) => readonly Inline[]): void {
        const url = tag === `A` ? addressOf(element.getAttribute(`href`), this.base) : undefined;
        const kind = MARKS[tag as keyof typeof MARKS] as (typeof MARKS)[keyof typeof MARKS] | undefined;
        if (url === undefined && kind === undefined) {
            this.read(element, wrap);
        } else {
            // Each run of words in it is marked, however deep: a link round a whole card is a link on each of its lines.
            this.read(element, (line) => wrap(line.every((part) => part === ` `) ? line : [url === undefined ? { kind: kind ?? `em`, of: line } : { kind: `link`, url, of: line }]));
        }
    }

    private image(image: Element, caption: readonly Inline[]): void {
        const picture = pictureOf(image, this.base);
        if (picture === undefined) {
            return;
        }
        const { url, alt } = picture;
        const height = lengthOf(image, `height`);
        const high = height ?? lengthOf(image, `width`);
        if (caption.length === 0 && ((high !== undefined && high <= LOW) || image.matches(`.emoji, .mwe-math-fallback-image-inline`))) {
            this.line.push({ kind: `glyph`, url, alt, ...(height === undefined ? {} : { height }) });
            return;
        }
        this.end();
        this.put({ kind: `picture`, picture, caption });
    }

    private apart(element: Element, tag: string, wrap: (line: readonly Inline[]) => readonly Inline[]): void {
        const level = /^H([1-6])$/u.exec(tag)?.[1];
        if (level !== undefined) {
            const of = this.lineOf(element);
            if (of.length > 0) {
                this.put({ kind: `heading`, level: Math.min(4, Math.max(2, Number(level))) as 2 | 3 | 4, of });
            }
            return;
        }
        if (element.matches(`.md-code`)) {
            // As this product's own Markdown draws a block of code (@intentic/ui, markdown/code.ts).
            const lang = element.querySelector(`.md-code-lang`)?.textContent ?? ``;
            this.code(element.querySelector(`pre`) ?? element, lang === `` ? undefined : lang);
            return;
        }
        switch (tag) {
            case `HR`:
                this.put({ kind: `rule` });
                return;
            case `PRE`:
                this.code(element, languageOf(element));
                return;
            case `UL`:
            case `OL`:
                this.list(element, tag === `OL`);
                return;
            case `BLOCKQUOTE`: {
                const of = this.within(element);
                if (of.length > 0) {
                    this.put({ kind: `quote`, of });
                }
                return;
            }
            case `TABLE`:
                this.table(element, wrap);
                return;
            case `FIGURE`:
                this.figure(element, wrap);
                return;
            case `DT`:
            case `SUMMARY`:
                this.read(element, (line) => wrap([{ kind: `strong`, of: line }]));
                return;
            case `VIDEO`:
            case `AUDIO`:
            case `IFRAME`:
            case `EMBED`:
            case `OBJECT`:
                this.media(element);
                return;
            default:
                this.read(element, wrap);
        }
    }

    private code(pre: Element, lang: string | undefined): void {
        const written = pre.cloneNode(true) as Element;
        for (const line of written.querySelectorAll(`br`)) {
            line.replaceWith(`\n`);
        }
        const text = (written.textContent ?? ``).replace(/^\n+|\s+$/gu, ``);
        if (text !== ``) {
            this.put({ kind: `code`, text, ...(lang === undefined ? {} : { lang }) });
        }
    }

    private list(element: Element, ordered: boolean): void {
        const items = [...element.children].filter((item) => !item.matches(SILENT)).map((item) => this.within(item));
        const start = Number.parseInt(element.getAttribute(`start`) ?? `1`, 10);
        const filled = items.filter((item) => item.length > 0);
        if (filled.length > 0) {
            this.put({ kind: `list`, ordered, start: Number.isFinite(start) ? start : 1, items: filled });
        }
    }

    private table(element: Element, wrap: (line: readonly Inline[]) => readonly Inline[]): void {
        const rows = [...element.querySelectorAll(`tr`)].filter((row) => row.closest(`table`) === element && row.children.length > 0);
        if (isLayout(element, rows)) {
            for (const cell of rows.flatMap((row) => [...row.children])) {
                this.read(cell, wrap);
                this.end();
            }
            return;
        }
        const caption = element.querySelector(`caption`);
        if (caption !== null) {
            this.read(caption, (line) => [{ kind: `em`, of: line }]);
            this.end();
        }
        const cells = rows.map((row) => [...row.children].map((cell) => this.lineOf(cell)));
        const isHead = rows[0]?.closest(`thead`) != null || [...(rows[0]?.children ?? [])].every((cell) => cell.tagName === `TH`);
        this.put({ kind: `table`, head: isHead ? (cells[0] ?? []) : [], rows: isHead ? cells.slice(1) : cells });
    }

    private figure(element: Element, wrap: (line: readonly Inline[]) => readonly Inline[]): void {
        const said = element.querySelector(`figcaption`);
        const images = [...element.querySelectorAll(`img`)];
        if (images.length === 0 || element.querySelector(`pre, table, video, iframe`) !== null) {
            this.read(element, wrap);
            return;
        }
        const caption = said === null ? [] : this.lineOf(said);
        // The one line is of all of them, under the last.
        images.forEach((image, at) => this.image(image, at === images.length - 1 ? caption : []));
    }

    private media(element: Element): void {
        const written = element.getAttribute(`src`) ?? element.getAttribute(`data-src`) ?? element.querySelector(`source`)?.getAttribute(`src`) ?? element.getAttribute(`data`);
        const url = addressOf(written, this.base);
        if (url !== undefined && /^https?:/u.test(url)) {
            this.put({ kind: `media`, url: watchedAt(url), title: (element.getAttribute(`title`) ?? ``).trim() });
        }
    }
}

export const blocksOf = (root: Element, base: string): readonly Block[] => {
    const blocks = new Blocks(base);
    blocks.read(root);
    return blocks.end().made;
};
