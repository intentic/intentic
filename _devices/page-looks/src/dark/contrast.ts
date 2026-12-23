import { contrast, laidOn, readRgb, type Rgb, toLch, toRgb, written } from "./colour.js";
import { DARK_INK, PLAIN_INK } from "./curves.js";
import type { Shades } from "./shades.js";
import type { ReadColour } from "./values.js";

// WORDS THAT CANNOT BE READ WHERE THEY STAND. A rule is changed knowing only itself: the class that makes a button yellow and
// the one that makes its words black may be two. So once the page has settled, what is on screen is looked at as it is
// drawn, and words lost on what is under them are made light or dark by one more rule for every element like theirs. An icon
// cut out of its background is looked at the same way: most sites say its colour in one rule and its shape in another.

/** Less than any page means its words to have. */
const LOST = 2.6;
const ENOUGH = 150;
const MASKED = ` masked`;
// Time taken from the page at once.
const SLICE_MS = 6;
const SETTLED_MS = 300;
const ICONS_MS = 30;
/** A share of a page that is no icon. */
const LARGEST_ICON = 128;

export const quiet = (work: () => void): void => {
    if (`requestIdleCallback` in globalThis) {
        requestIdleCallback(work, { timeout: 1000 });
    } else {
        setTimeout(work, 50);
    }
};

const own = (one: Element): string =>
    one.localName +
    [...one.classList]
        .slice(0, 5)
        .map((name) => `.${CSS.escape(name)}`)
        .join(``);

/** Finds every element of the same make: its tag and classes, and those of the nearest around it where it has none. */
export const makeOf = (element: Element): string => {
    if (element.classList.length > 0) {
        return own(element);
    }
    const named = element.parentElement?.closest(`[class],[id]`);
    const around = named === null || named === undefined ? `` : named.classList.length > 0 ? own(named) : `#${CSS.escape(named.id)}`;
    return around === `` ? element.localName : `${around}${named === element.parentElement ? `>` : ` `}${element.localName}`;
};

/** An element and what stands around it, as text to know its like by. */
const placeOf = (element: Element): string => {
    let place = ``;
    for (let [one, up] = [element as Element | null, 0]; one !== null && up < 4; one = one.parentElement, up += 1) {
        place += `${one.localName}.${one.getAttribute(`class`) ?? ``}>`;
    }
    return place;
};

/** `ink` made light or dark enough to be seen on `under`; of a colour, it keeps it. */
const inkOn = (under: Rgb, ink: Rgb): string => {
    const { c, h } = toLch(ink);
    const onLight = toLch(under).l > 0.6;
    const plain = onLight ? DARK_INK : PLAIN_INK;
    return written(toRgb(c < 0.05 ? { ...plain, a: Math.max(0.7, ink.a) } : { l: onLight ? 0.42 : 0.8, c: Math.min(c, 0.13), h, a: 1 }));
};

export const parentOf = (element: Element): Element | null => {
    const root = element.getRootNode();
    return element.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
};

/** A colour in what the engine says a gradient is. */
const STOP = /(?:rgba?|hsla?|oklch|oklab|lch|lab|color)\([^()]*\)/g;
const PSEUDO = /::?(before|after)$/i;

/** The elements of `roots` that rules of these `selectors` draw, and which of their boxes. */
export function* drawnBy(selectors: Iterable<string>, roots: Iterable<Document | ShadowRoot>): Generator<readonly [Element, string]> {
    for (const selector of selectors) {
        // One of a list at a time: its boxes are told by how it ends. A comma within brackets is not between two.
        for (const one of selector.split(/,(?![^(]*\))/)) {
            const box = PSEUDO.exec(one.trim())?.[1]?.toLowerCase();
            const plain = one.trim().replace(PSEUDO, ``) || `*`;
            for (const root of plain.includes(`&`) || !CSS.supports(`selector(${plain})`) ? [] : roots) {
                for (const element of root.querySelectorAll(plain)) {
                    yield [element, box === undefined ? `` : `::${box}`];
                }
            }
        }
    }
}

export class Contrast {
    readonly sheet = new CSSStyleSheet();
    /** The selectors of rules that cut an icon out. */
    readonly masks = new Set<string>();
    private readonly judged = new Set<string>();
    private readonly done = new WeakSet<Element>();
    private timers: ReturnType<typeof setTimeout>[] = [];
    private turn = 0;

    constructor(
        private readonly readColour: ReadColour,
        private readonly shades: Shades,
    ) {}

    soon(roots: Iterable<Document | ShadowRoot>): void {
        this.timers.forEach(clearTimeout);
        const all = [...roots];
        this.timers = [
            setTimeout(() => this.icons(all), ICONS_MS),
            setTimeout(() => {
                this.turn += 1;
                const { turn } = this;
                quiet(() => this.over(this.words(all), turn));
            }, SETTLED_MS),
        ];
    }

    private icons(roots: readonly (Document | ShadowRoot)[]): void {
        for (const [element, box] of drawnBy(this.masks, roots)) {
            const make = makeOf(element);
            if (!this.judged.has(make + box + MASKED)) {
                this.icon(element, box, make);
            }
        }
    }

    private icon(element: Element, box: string, make: string): void {
        const { width, height } = element.getBoundingClientRect();
        const { backgroundColor, maskImage } = getComputedStyle(element, box);
        if (width === 0 || width > LARGEST_ICON || height > LARGEST_ICON || maskImage === `none`) {
            return;
        }
        this.judged.add(make + box + MASKED);
        const drawn = this.read(backgroundColor);
        const under = this.under(box === `` ? element.parentElement : element);
        if (drawn === undefined || drawn.a < 0.1 || under === undefined || contrast(laidOn(drawn, under), under) >= LOST) {
            return;
        }
        this.sheet.insertRule(`${make}${box}{background-color:${inkOn(under, drawn)}!important}`, this.sheet.cssRules.length);
    }

    /** The elements with words of their own. */
    private *words(roots: readonly (Document | ShadowRoot)[]): Generator<Element> {
        for (const root of roots) {
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
                const element = node.parentElement;
                if (element !== null && !this.done.has(element) && /\S/.test(node.nodeValue ?? ``)) {
                    yield element;
                }
            }
        }
    }

    private over(elements: Generator<Element>, turn: number): void {
        const until = performance.now() + SLICE_MS;
        for (let next = elements.next(); next.done !== true && this.sheet.cssRules.length < ENOUGH && turn === this.turn; next = elements.next()) {
            void this.judge(next.value);
            if (performance.now() > until) {
                quiet(() => this.over(elements, turn));
                return;
            }
        }
    }

    private async judge(element: Element): Promise<void> {
        const box = element.getBoundingClientRect();
        // What is under words that are off the screen cannot be asked: they are looked at once they are scrolled to.
        if (box.width === 0 || box.bottom < 0 || box.top > innerHeight || box.right < 0 || box.left > innerWidth) {
            return;
        }
        this.done.add(element);
        const [make, place] = [makeOf(element), placeOf(element)];
        if (this.judged.has(place)) {
            return;
        }
        this.judged.add(place);
        const { color, webkitTextFillColor } = getComputedStyle(element);
        const ink = this.read(color);
        if (ink === undefined || ink.a < 0.5 || webkitTextFillColor === `rgba(0, 0, 0, 0)`) {
            return;
        }
        const { holder, layers, picture } = this.beneath(element, box);
        if (picture instanceof HTMLImageElement && !picture.complete) {
            picture.addEventListener(
                `load`,
                () => {
                    this.judged.delete(place);
                    this.done.delete(element);
                    void this.judge(element);
                },
                { once: true },
            );
            return;
        }
        const last = picture === undefined ? layers.pop() : await this.shades.shade(picture, box);
        if (last === undefined || last.a < 0.98) {
            // Nothing solid anywhere under it is a page that says nothing of its ground.
            return;
        }
        const under = layers.toReversed().reduce((so, over) => laidOn(over, so), last);
        if (contrast(laidOn(ink, under), under) >= LOST) {
            return;
        }
        // Only where it stands on that: the same words may stand on something else elsewhere.
        const around = [...this.up(holder ?? element)].find((one) => one.contains(element) && one.classList.length > 0);
        const where = around === undefined || around === element ? `` : `${own(around)} `;
        this.sheet.insertRule(`${where}${make}{color:${inkOn(under, ink)}!important}`, this.sheet.cssRules.length);
    }

    /** What is drawn under an element's middle, from the top down to the first thing nothing shows through. */
    private beneath(
        element: Element,
        box: DOMRect,
    ): { readonly holder: Element | undefined; readonly layers: Rgb[]; readonly picture: Element | undefined } {
        const [x, y] = [
            Math.min(innerWidth - 1, Math.max(0, box.left + Math.min(box.width / 2, 40))),
            Math.min(innerHeight - 1, Math.max(0, box.top + box.height / 2)),
        ];
        const stack = (element.getRootNode() as Document | ShadowRoot).elementsFromPoint(x, y);
        const layers: Rgb[] = [];
        // Words that let a press through to what is under them are not in the stack, and all of it is.
        for (const one of stack.length === 0 ? this.up(element) : stack.slice(Math.max(0, stack.indexOf(element)))) {
            if (one.matches(`img,video,canvas,picture`)) {
                return { holder: one.parentElement ?? undefined, layers, picture: one };
            }
            const { backgroundColor, backgroundImage } = getComputedStyle(one);
            const image = backgroundImage === `none` ? undefined : this.shade(backgroundImage);
            if (image === `picture`) {
                return { holder: one, layers, picture: one };
            }
            for (const surface of [image, this.read(backgroundColor)]) {
                if (surface !== undefined && surface.a > 0) {
                    layers.push(surface);
                }
                if (surface !== undefined && surface.a >= 0.98) {
                    return { holder: one, layers, picture: undefined };
                }
            }
        }
        return { holder: undefined, layers, picture: undefined };
    }

    private *up(element: Element): Generator<Element> {
        for (let one: Element | null = element; one !== null; one = parentOf(one)) {
            yield one;
        }
    }

    /** What a gradient is on the whole. */
    private shade(image: string): Rgb | `picture` {
        const stops = /url\(|image-set\(|element\(/.test(image) ? [] : [...image.matchAll(STOP)].flatMap(([stop]) => this.read(stop) ?? []);
        const mean = (of: (stop: Rgb) => number): number => stops.reduce((sum, stop) => sum + of(stop), 0) / stops.length;
        return stops.length === 0 ? `picture` : { r: mean(({ r }) => r), g: mean(({ g }) => g), b: mean(({ b }) => b), a: mean(({ a }) => a) };
    }

    private read(text: string): Rgb | undefined {
        return readRgb(text) ?? this.readColour(text);
    }

    /** What an icon stands on; undefined where that is a picture. */
    private under(element: Element | null): Rgb | undefined {
        const { layers, picture } = element === null ? { layers: [], picture: undefined } : this.beneath(element, element.getBoundingClientRect());
        const last = layers.pop();
        return picture !== undefined || last === undefined || last.a < 0.98
            ? undefined
            : layers.toReversed().reduce((so, over) => laidOn(over, so), last);
    }
}
