import { isNamed, isPaid, SILENT } from "./slots.js";

// A PAID TILE AMONG THE OTHERS: an advert made to look like one more article or offer, told from them by the word its site
// has to write on it. It is a tile where it stands in a row of its like. A row of nothing but paid ones goes too, with the
// title over it, unless it is most of the page: one that lists paid articles is what the reader asked for.

/** How far out of the word its tile is looked for. */
const OUT = 8;
/** The most a tile says; more is a piece of the page. */
const SAYS_MOST = 600;
/** What may be left of a box, in letters, for it to be but the title of what was in it. */
const TITLE_MOST = 40;
/** How many times over a page has to have other links than a row's for it to be more than that row. */
const REST_LEAST = 4;
/** A word under one of these speaks of the page, not of what is beside it. */
const OF_PAGE = `nav,footer,h1,button,[role=tab],[role=menuitem],[contenteditable=""],[contenteditable=true]`;
/** Where a box is the page's own and no tile in it. */
const PAGE = new Set([`html`, `body`, `main`]);

/** How much `tile` says, without the room its markup is written with. */
const saidIn = (tile: Element): number => tile.textContent.replace(/\s+/g, ` `).trim().length;
const likeOf = (one: Element): string => `${one.localName} ${one.classList[0] ?? ``}`;

/** What is as much a tile as `tile` is, in the same row. */
const others = (tile: Element): Element[] => {
    const like = likeOf(tile);
    return [...(tile.parentElement?.children ?? [])].filter((one) => one !== tile && likeOf(one) === like && isLinked(one));
};
const isLinked = (one: Element): boolean => one.matches(`a[href]`) || one.querySelector(`a[href]`) !== null;
const saysPaid = (tile: Element): boolean => {
    const texts = document.createTreeWalker(tile, NodeFilter.SHOW_TEXT);
    for (let text = texts.nextNode(); text !== null; text = texts.nextNode()) {
        if (isPaid((text as Text).data)) {
            return true;
        }
    }
    return false;
};

/** Whether `box` holds more than one thing to follow, of which the word may speak of one alone. */
const isMany = (box: Element): boolean =>
    box.querySelectorAll(`article`).length > 1 || box.querySelectorAll(`h1,h2,h3,h4,h5`).length > 1 || box.querySelectorAll(`img`).length > 2;

/** Whether the word speaks of a place for adverts, which only stands in the same box as a thing of the page's own. */
const isOfPlace = (box: Element): boolean => isNamed(box) || [...box.querySelectorAll(`*`)].some((one) => one.localName === `iframe` || isNamed(one));

/** Whether `row` is a small part of what its page leads to. */
const isAside = (row: Element | null): boolean => row !== null && document.links.length > row.querySelectorAll(`a[href]`).length * (REST_LEAST + 1);

/** Whether all there is to see in `box`, but for what is `isOut`, is a title. */
export const isTitleOnly = (box: Element, isOut: (one: Element) => boolean): boolean => {
    let letters = 0;
    const parts = document.createTreeWalker(box, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) =>
        node instanceof Element && (isOut(node) || SILENT.has(node.localName)) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    );
    for (let part = parts.nextNode(); part !== null; part = parts.nextNode()) {
        letters += part instanceof Text ? part.data.trim().length : 0;
        if (letters > TITLE_MOST || (part instanceof Element && part.matches(`img,video,iframe,form,button,input,canvas`))) {
            return false;
        }
    }
    return true;
};

/** The box around a row whose every tile is out, as far as it holds no more than the title over them. */
export const rowOf = (tile: Element, isOut: (one: Element) => boolean): Element | undefined => {
    let row: Element | undefined;
    if (!others(tile).every(isOut)) {
        return undefined;
    }
    for (let box = tile.parentElement; box !== null && !PAGE.has(box.localName) && isTitleOnly(box, isOut); box = box.parentElement) {
        row = box;
    }
    return row;
};

/** The paid tile `word` is written on; none where it stands on something else. */
export const tileOf = (word: Element): Element | undefined => {
    if (word.closest(OF_PAGE) !== null) {
        return undefined;
    }
    let tile: Element | null = word;
    for (let out = 0; out < OUT && tile !== null && !PAGE.has(tile.localName); out += 1, tile = tile.parentElement) {
        if (saidIn(tile) > SAYS_MOST || isMany(tile) || (!isLinked(tile) && isOfPlace(tile))) {
            return undefined;
        }
        if (isLinked(tile) && saidIn(tile) <= saidIn(word) && tile.querySelector(`img`) === null) {
            // A link that says the word alone leads to where a site sells its adverts.
            return undefined;
        }
        const row = isLinked(tile) ? others(tile) : [];
        if (row.length >= 2) {
            return row.filter(saysPaid).length * 2 < row.length || isAside(tile.parentElement) ? tile : undefined;
        }
    }
    return undefined;
};
