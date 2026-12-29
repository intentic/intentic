import { isLabel, isNamed, isPaid, mayBePaid, SILENT } from "./slots.js";
import { isTitleOnly, rowOf, tileOf } from "./tiles.js";

// WHAT AN ADVERT LEAVES BEHIND once it is out: the grey box kept for it, the word "Advertisement" over nothing, the column
// that held only that. No list can name every site's, so each is told by what it is: a box that shows nothing, around an
// advert that is gone, under that word, or named as a place for one. The box is closed as far out as it holds nothing else.
//
// A box is empty too before its page fills it, so one is closed only once it is whole, and opened again as soon as it has
// something to show. What cannot be told is left as it is: a gap costs less than a page with a piece missing.

/** How a box is closed, as its mark says it to the sheet (`closing`): flat, or altogether. */
type Way = "flat" | "";

export const GONE = `display:none!important`;

/** What the sheet makes of a marked box. A flat one keeps its place among its neighbours, without height: in a grid they
 *  would each move one on, and what waits in it to be scrolled to would wait for good. */
export const closing = (mark: string): string =>
    [
        `[${mark}=""]{${GONE}}`,
        `[${mark}="flat"]{visibility:hidden!important;height:0!important;min-height:0!important;margin-block:0!important;padding-block:0!important;border-block-width:0!important}`,
    ].join(`\n`);

/** What shows something whatever is in it. */
const SHOWS = new Set(
    `img picture video audio canvas svg math object embed input button select textarea form progress meter hr dialog details`.split(` `),
);
/** Where a box is a part of the page and no longer one kept for an advert. */
const ENDS = new Set([`html`, `body`, `main`, `article`, `header`, `footer`, `nav`, `form`, `td`, `th`, `tr`, `dialog`]);
/** A word under one of these is something to press or to read, on a page that is about adverts. */
const SAID = `a[href],button,nav,footer,h1,h2,h3,h4,h5,h6,li,td,th,dt,dd,label,option,summary,code,[role=button],[role=link],[role=tab],[role=menuitem],[contenteditable=""],[contenteditable=true]`;
/** What a page calls a part that is still to come. */
const LATER = /(?:^|[^a-z])(?:lazy|skeleton|loader|loading|spinner|shimmer|placeholder|deferred|async)/i;

/** The most elements a box kept for an advert has: a larger one is a part of the page. */
const MOST = 90;
/** The least height worth closing, in pixels: under it is a counting pixel, or the bait a site knows a blocker by. */
const LEAST = 24;
/** The least height of a box that is closed for the word in it alone: under it the word is a part of a line. */
const LEAST_UNDER_WORD = 48;
/** The most empty elements nobody knows the use of that a box may have and still be taken for an advert's. */
const UNKNOWN_MOST = 2;
/** What could not be told is looked at again this often, and no oftener: pages change many times a second. */
export const RETRY_MS = 500;
/** How often a box may turn out to have been needed before it is left alone. */
const TWICE = 2;

/** What there is in a box, as far as it was looked through. */
interface Inside {
    /** Something to read or to look at: the box is no empty one, and what follows was not looked at. */
    shows: boolean;
    labels: number;
    /** Adverts that are out, and places named for one. */
    adverts: number;
    /** What an advert is shown in: a frame, or a picture that leads to another site. */
    offers: number;
    /** Empty elements that may yet be filled. */
    unknown: number;
    left: number;
}

/** Whether a link is an advert where one is expected: it leads to another site, and says nothing in words. */
const isOffer = (link: HTMLAnchorElement): boolean =>
    /^https?:$/.test(link.protocol) &&
    link.hostname !== location.hostname &&
    link.textContent.trim() === `` &&
    link.querySelector(`svg,button,input,video`) === null;
/** Whether `one` is a picture nobody is meant to see. Told without asking how large it stands on the page, which is slow, and
 *  never of one that has no size yet: that may be still to come. */
const isPixel = (one: Element): boolean =>
    one instanceof HTMLImageElement &&
    one.complete &&
    (one.naturalWidth === 1 || one.naturalHeight === 1 || [`width`, `height`].some((side) => /^[01](?:px)?$/.test(one.getAttribute(side) ?? ``)));

/** Whether a frame was never sent anywhere: made by an advert's script that did not come to fill it. */
const isBlank = (frame: HTMLIFrameElement): boolean => {
    try {
        return /^(?:about:blank|javascript:.*)?$/.test(frame.src) && !frame.srcdoc && !frame.contentDocument?.body?.firstElementChild;
    } catch {
        // another site's document: it was sent somewhere.
        return false;
    }
};

/** Whether everything `box` begins with has come: the page is read, or goes on after it. */
const isWhole = (box: Element): boolean => {
    if (document.readyState !== `loading`) {
        return true;
    }
    for (let one: Element | null = box; one !== null; one = one.parentElement) {
        if (one.nextSibling !== null) {
            return true;
        }
    }
    return false;
};

const heightOf = (one: Element): number => one.getBoundingClientRect().height;

/** Whether an empty element is to be filled by the page: it says so, or is a part made by the page's own script, which may
 *  draw itself where nobody can look. */
const isLater = (one: Element): boolean =>
    one.localName.includes(`-`) ||
    LATER.test(one.getAttribute(`class`) ?? ``) ||
    one.hasAttribute(`aria-busy`) ||
    [...one.attributes].some(({ name }) => /^data-.*(?:src|lazy|url|component|module|widget)/.test(name));

/** The height of what `one` says, whatever room it was given to say it in. */
const heightOfText = (one: Element): number => {
    const words = document.createRange();
    words.selectNodeContents(one);
    return words.getBoundingClientRect().height;
};

/** Whether the page's own sheet writes the word over `box`. */
const isLabelled = (box: Element): boolean =>
    [`::before`, `::after`].some((part) => {
        const said = /^"(.+)"$/s.exec(getComputedStyle(box, part).content)?.[1];
        return said !== undefined && isLabel(said);
    });

const besides = (one: Element, way: "nextElementSibling" | "previousElementSibling"): Element | undefined => {
    let beside = one[way];
    while (beside !== null && SILENT.has(beside.localName)) {
        beside = beside[way];
    }
    return beside ?? undefined;
};

/** Whether `box` has others beside it, where one without height still leaves a hole. */
const isInRow = (box: Element): boolean => {
    if (box.parentElement === null) {
        return false;
    }
    const { display, flexDirection } = getComputedStyle(box.parentElement);
    return display.includes(`grid`) || (display.includes(`flex`) && !flexDirection.startsWith(`column`));
};

/** Whether taking `box` out would move its neighbours into the wrong columns. */
const isHeld = (box: Element): boolean => {
    const style = box.parentElement === null ? undefined : getComputedStyle(box.parentElement);
    if (style?.display.includes(`grid`) !== true) {
        return false;
    }
    const columns = style.gridTemplateColumns.split(` `).map(Number.parseFloat);
    return columns.some((width) => Math.abs(width - (columns[0] ?? width)) > 1);
};

/** Why a box was closed. */
interface Closed {
    /** Looks for what is left over there once more. */
    readonly again: () => void;
    /** Whether a frame, or a picture that leads elsewhere, is an advert there as well. */
    readonly offered: boolean;
}

export class Leftovers {
    /** Adverts that are out, each looked out from until its box is decided. */
    private readonly from = new Set<Element>();
    private readonly out = new WeakSet<Element>();
    /** Whether there ever was one. */
    hasOut = false;
    /** What was looked at and not decided. */
    private readonly tried = new WeakSet<Element>();
    /** Closed boxes in which the page changed something. */
    private readonly stirred = new Set<Element>();
    private lastAll = Number.NEGATIVE_INFINITY;
    private readonly labels = new Set<Element>();
    private readonly named = new Set<Element>();
    private readonly closed = new Map<Element, Closed>();
    /** Paid tiles taken out of their rows, and rows of nothing else, each with whether it still is one. */
    private readonly tiles = new Map<Element, () => boolean>();
    private readonly needed = new WeakMap<Element, number>();
    /** Whether anything on the page was an advert: on one without any, the word over a box is a word like others. */
    private hasAdverts = false;

    constructor(private readonly mark: string) {}

    /** Something the page asked for was an advert's. */
    stopped(): void {
        this.hasAdverts = true;
    }

    /** `one` was an advert and is out of sight. */
    gone(one: Element): void {
        if (!this.out.has(one)) {
            this.out.add(one);
            this.hasOut = true;
            this.from.add(one);
            this.hasAdverts = true;
        }
    }

    /** `one` came to the page, or goes by other names now. */
    meet(one: Element): void {
        if (isNamed(one)) {
            this.place(one);
        }
    }

    /** `one` is named as a place for adverts. */
    place(one: Element): void {
        this.named.add(one);
    }

    /** The page put `one` where it is, or calls it otherwise now: it is an advert only if it is found to be one again. */
    changed(one: Node): void {
        if (this.hasOut && one instanceof Element) {
            this.out.delete(one);
        }
        let box = this.closed.size === 0 ? null : one.parentElement;
        while (box !== null) {
            if (this.closed.has(box)) {
                this.stirred.add(box);
            }
            box = box.parentElement;
        }
    }

    /** Looks through the words of what came to the page. */
    meetWords(came: Node): void {
        // All of them at once are had for the price of two or three, and most of what comes to a page has none of these.
        if (!mayBePaid(came.textContent ?? ``)) {
            return;
        }
        if (came instanceof Text) {
            return this.meetText(came);
        }
        const texts = document.createTreeWalker(came, NodeFilter.SHOW_TEXT);
        for (let text = texts.nextNode(); text !== null; text = texts.nextNode()) {
            // SAFETY: the walk was asked for these alone.
            this.meetText(text as Text);
        }
    }

    private meetText(text: Text): void {
        // Few of them are the word, and only what those stand in is taken in hand.
        const said = isPaid(text.data) ? text.parentElement : null;
        if (said !== null && !SILENT.has(said.localName)) {
            this.labels.add(said);
        }
    }

    /** Closes what can be told to be left over by now, and opens what turned out to have something to show. Whether some was
     *  put off until it is `RETRY_MS` since all of it was looked at, which `isAnew` does not wait for. */
    look(isAnew: boolean): boolean {
        const now = performance.now();
        const isAll = isAnew || now - this.lastAll >= RETRY_MS;
        if (isAll) {
            this.lastAll = now;
        }
        this.reopen(isAll);
        const isLeft = [
            this.settle(this.from, isAll, (one) => this.around(one)),
            this.settle(this.labels, isAll, (one) => this.under(one)),
            document.readyState !== `loading` && this.settle(this.named, isAll, (one) => this.called(one)),
        ];
        return isLeft.includes(true);
    }

    /** Decides on each of `among`, which is kept there until `decide` says there is no more to know of it. Whether some that
     *  was looked at before was put off. */
    private settle(among: Set<Element>, isAll: boolean, decide: (one: Element) => boolean): boolean {
        let isLeft = false;
        for (const one of among) {
            if (!isAll && this.tried.has(one)) {
                isLeft = true;
            } else if (!one.isConnected || (isWhole(one) && decide(one))) {
                among.delete(one);
                this.tried.delete(one);
            } else {
                this.tried.add(one);
            }
        }
        return isLeft;
    }

    /** The box around an advert that is out. */
    private around(advert: Element): boolean {
        if (!this.isOut(advert)) {
            return true;
        }
        const { box, isAll } = this.widest(advert);
        const isDone = box === undefined || this.close(box, this.inside(box), { again: () => this.from.add(advert), offered: false });
        return isDone && isAll;
    }

    /** A place named for an advert, with nothing in it once the page is read. */
    private called(place: Element): boolean {
        const inside = this.inside(place);
        if (inside.shows || inside.offers > 0) {
            // What is there may be an advert's own, to be taken out in a moment: that is looked out from by itself.
            return document.readyState === `complete`;
        }
        const isSure = inside.adverts > 0 || inside.labels > 0 || isLabelled(place);
        return this.close(this.widest(place).box ?? place, inside, { again: () => this.named.add(place), offered: true }, isSure ? `` : `flat`);
    }

    /** What stands under the word: nothing, an advert that is out beside it, or one that no list knows. */
    private under(label: Element): boolean {
        const tile = tileOf(label);
        if (tile !== undefined) {
            this.take(tile, () => tile.contains(label) && isPaid(label.textContent));
            const isOut = (one: Element): boolean => this.isOut(one);
            const row = rowOf(tile, isOut);
            if (row !== undefined) {
                this.take(row, () => isTitleOnly(row, isOut));
            }
            return true;
        }
        if (!isLabel(label.textContent) || label.closest(SAID) !== null) {
            // The row it stands in may not all be there yet.
            return document.readyState === `complete`;
        }
        if (!this.hasAdverts) {
            return false;
        }
        const box = this.widest(label).box ?? label;
        const reason = { again: () => this.labels.add(label), offered: true };
        const around = box.parentElement;
        if (around !== null && !ENDS.has(around.localName)) {
            const all = this.inside(around, true);
            if (!all.shows && all.offers > 0 && all.unknown === 0) {
                return this.close(around, all, reason);
            }
        }
        const height = heightOf(box);
        if (height < 1) {
            return false;
        }
        const inside = this.inside(box);
        const isKept = inside.adverts > 0 || height >= Math.max(LEAST_UNDER_WORD, 2.2 * heightOfText(label));
        return (isKept || this.isBesideOne(box)) && this.close(box, inside, reason, ``, 1);
    }

    private take(tile: Element, isStill: () => boolean): void {
        this.tiles.set(tile, isStill);
        tile.setAttribute(this.mark, ``);
    }

    /** Whether the next thing before or after `one` is an advert that is out, or an empty place for one. */
    private isBesideOne(one: Element): boolean {
        return [besides(one, `nextElementSibling`), besides(one, `previousElementSibling`)].some((beside) => {
            if (beside === undefined) {
                return false;
            }
            if (this.isOut(beside)) {
                return true;
            }
            const inside = isNamed(beside) || beside instanceof HTMLIFrameElement ? this.inside(beside) : undefined;
            return inside !== undefined && !inside.shows && inside.offers === 0;
        });
    }

    /** The outermost box around `one` that has nothing else in it, and whether that is all there is to know: the page may
     *  still go on inside the one around it. */
    private widest(one: Element): { readonly box?: Element; readonly isAll: boolean } {
        let widest: Element | undefined;
        for (let box = one.parentElement; box !== null && !ENDS.has(box.localName); box = box.parentElement) {
            if (!isWhole(box)) {
                return { ...(widest !== undefined && { box: widest }), isAll: false };
            }
            const { shows, offers } = this.inside(box);
            if (shows || offers > 0 || this.isPainted(box)) {
                break;
            }
            widest = box;
        }
        return { ...(widest !== undefined && { box: widest }), isAll: true };
    }

    /** Whether `box` shows a picture of its own behind what is in it. */
    private isPainted(box: Element): boolean {
        return !isNamed(box) && getComputedStyle(box).backgroundImage.includes(`url(`);
    }

    private isOut(one: Element): boolean {
        return this.out.has(one) || one.hasAttribute(this.mark);
    }

    /** What is in `box`; with `offered`, a picture that leads elsewhere is taken for an advert's. */
    private inside(box: Element, offered = false): Inside {
        const inside: Inside = { shows: false, labels: 0, adverts: 0, offers: 0, unknown: 0, left: MOST };
        this.through(box, inside, offered);
        return inside;
    }

    private through(box: Element, inside: Inside, offered: boolean): void {
        for (const node of box.childNodes) {
            if (inside.shows) {
                return;
            }
            if (node instanceof Element) {
                this.weigh(node, inside, offered);
            } else if (node instanceof Text && node.data.trim() !== ``) {
                inside.labels += 1;
                inside.shows = !isLabel(node.data);
            }
        }
    }

    private weigh(one: Element, inside: Inside, offered: boolean): void {
        const name = one.localName;
        if (SILENT.has(name)) {
            return;
        }
        inside.left -= 1;
        if (this.isOut(one)) {
            inside.adverts += 1;
        } else if (one instanceof HTMLIFrameElement) {
            inside[isBlank(one) ? `adverts` : `offers`] += 1;
        } else if (offered && one instanceof HTMLAnchorElement && isOffer(one)) {
            inside.offers += 1;
        } else if (inside.left < 0 || (SHOWS.has(name) && !isPixel(one)) || one.shadowRoot !== null) {
            inside.shows = true;
        } else if (one.firstElementChild === null && one.textContent.trim() === ``) {
            this.weighEmpty(one, inside);
        } else {
            inside.adverts += isNamed(one) ? 1 : 0;
            this.through(one, inside, offered);
        }
    }

    /** An element with nothing in it: an advert's place, a bare one, or one that waits for something. */
    private weighEmpty(one: Element, inside: Inside): void {
        if (isNamed(one)) {
            inside.adverts += 1;
        } else if (isLater(one)) {
            inside.shows = true;
        } else if (one.hasAttribute(`id`) || one.attributes.length > 2) {
            inside.unknown += 1;
            // Room kept for more than one thing is a part of the page that is still to come.
            inside.shows = inside.unknown > UNKNOWN_MOST || heightOf(one) >= LEAST;
        }
    }

    /** Closes `box`, if there is anything of it to see; `false` where that may change yet. */
    private close(box: Element, inside: Inside, why: Closed, way: Way = ``, least = LEAST): boolean {
        if (box.hasAttribute(this.mark) || (this.needed.get(box) ?? 0) >= TWICE) {
            return true;
        }
        if (heightOf(box) < least && !isLabelled(box)) {
            // Its sheet may still be on the way.
            return document.readyState === `complete`;
        }
        const isFlat = inside.unknown > 0 || isHeld(box) || (way === `flat` && !isInRow(box));
        box.setAttribute(this.mark, isFlat ? `flat` : ``);
        this.closed.set(box, why);
        return true;
    }

    private reopen(isAll: boolean): void {
        for (const [box, { again, offered }] of this.closed) {
            if (!isAll && !this.stirred.has(box)) {
                continue;
            }
            const inside = box.isConnected ? this.inside(box, offered) : undefined;
            if (inside?.shows === true || (!offered && (inside?.offers ?? 0) > 0)) {
                box.removeAttribute(this.mark);
                this.needed.set(box, (this.needed.get(box) ?? 0) + 1);
                // A smaller one in it may still be left over.
                again();
            } else if (inside !== undefined) {
                continue;
            }
            this.closed.delete(box);
        }
        this.stirred.clear();
        for (const [tile, isStill] of this.tiles) {
            // A list that is scrolled puts another thing into the same tile.
            if (!isStill()) {
                tile.removeAttribute(this.mark);
                this.tiles.delete(tile);
            }
        }
    }
}
