import { contrast, readRgb, type Rgb, toLch, toRgb } from "./colour.js";
import { drawnBy, makeOf, parentOf, quiet } from "./contrast.js";
import { GROUND, raisedCss } from "./curves.js";
import { WAS } from "./declarations.js";
import type { ReadColour, Recolour } from "./values.js";

// SMALL DARK SHAPES THAT SINK INTO A DARK PAGE. What was dark is left dark, which is right for a site's black header and
// loses its black button: the words are there and nothing to press is. So a shape that was plain to see on something light
// and no longer is comes out lighter than what it stands on. By the colour it had (`WAS`), so that it still answers a pointer
// or a press as its site has it do, and one of its like that is not dark just then is as it would be.

/** Dark enough to be left so by the curve of surfaces. */
const DARK = 0.36;
/** A button, a switch, a tag, a tooltip; past that it is a part of the page. */
const [WIDEST, TALLEST] = [480, 96];
/** How far apart a shape and what is under it were to be two; and are to be one, a hole in the page being no button. */
const [APART, LOST] = [1.6, 1.2];
/** Matches anything, and counts for more than the rule that stands in for an element's own `style`. */
const OVER = `:not(#intentic)`;
const ENOUGH = 150;
const SLICE_MS = 6;
const [FIRST_MS, AGAIN_MS] = [30, 300];

const WHITE: Rgb = { r: 1, g: 1, b: 1, a: 1 };

/** Whether a rule's ground is a dark one, or one only the page knows. */
export const isDarkGround = (value: string, recolour: Pick<Recolour, `read`>): boolean => {
    const was = recolour.read(value);
    return was === undefined ? value.includes(`var(`) : was.l < DARK && was.a > 0.9;
};

interface Laid {
    readonly was: Rgb;
    readonly now: Rgb;
}

const isSmall = (element: Element, box: string): boolean => {
    const { width, height } = box === `` ? element.getBoundingClientRect() : getComputedStyle(element, box);
    const [wide, tall] = [Number.parseFloat(String(width)), Number.parseFloat(String(height))];
    return wide > 0 && tall > 0 && wide <= WIDEST && tall <= TALLEST;
};

export class Shapes {
    readonly sheet = new CSSStyleSheet();
    /** The selectors of rules that lay a dark ground, or may. */
    readonly dark = new Set<string>();
    private readonly raised = new Set<string>();
    private found: string[] = [];
    private isLooking = false;
    private isWanted = false;
    private wait = FIRST_MS;
    private took = 0;

    constructor(private readonly readColour: ReadColour) {}

    /** Not put off by a change that comes meanwhile: a page that never rests would never be looked at. */
    soon(roots: ReadonlySet<Document | ShadowRoot>): void {
        this.isWanted = true;
        if (!this.isLooking) {
            this.isLooking = true;
            setTimeout(() => {
                this.isWanted = false;
                this.over(drawnBy([...this.dark], [...roots]), roots);
            }, this.wait);
        }
    }

    private over(found: Generator<readonly [Element, string]>, roots: ReadonlySet<Document | ShadowRoot>): void {
        const since = performance.now();
        if (!document.adoptedStyleSheets.includes(this.sheet)) {
            // Light again meanwhile, and nothing of the page is what it would be in the dark.
            this.isLooking = false;
            return;
        }
        for (let next = found.next(); next.done !== true; next = found.next()) {
            this.judge(...next.value);
            if (performance.now() - since > SLICE_MS) {
                this.took += performance.now() - since;
                quiet(() => this.over(found, roots));
                return;
            }
        }
        // All at once: a rule put in between two looks has the whole page worked out again for the second.
        this.found.forEach((rule) => this.sheet.insertRule(rule, this.sheet.cssRules.length));
        this.found = [];
        // A page that goes on changing is given ten times as long as a look at it takes.
        this.wait = Math.max(AGAIN_MS, 10 * (this.took + performance.now() - since));
        this.took = 0;
        this.isLooking = false;
        if (this.isWanted) {
            this.soon(roots);
        }
    }

    private judge(element: Element, box: string): void {
        const make = `${makeOf(element)}${OVER}${box}`;
        if (this.raised.size >= ENOUGH || this.raised.has(make) || !isSmall(element, box)) {
            return;
        }
        const own = this.laid(element, box);
        const under =
            own === undefined || own === `picture` || toLch(own.was).l > DARK ? undefined : this.under(box === `` ? parentOf(element) : element);
        if (own === undefined || own === `picture` || under === undefined) {
            return;
        }
        const stands = toLch(own.now).l > toLch(under.now).l && contrast(own.now, under.now) >= LOST;
        if (!stands && contrast(own.was, under.was) > APART) {
            this.raised.add(make);
            this.found.push(`${make}{background-color:${raisedCss(`var(${WAS})`)}!important}`);
        }
    }

    /** What an element is laid with; undefined where it lets through what is under it. */
    private laid(element: Element, box: string): Laid | `picture` | undefined {
        const style = getComputedStyle(element, box === `` ? undefined : box);
        const now = this.read(style.backgroundColor);
        if (style.backgroundImage !== `none`) {
            return `picture`;
        }
        // The page's own ground may be the engine's, or given here: on a light page it was light.
        const was = this.read(style.getPropertyValue(WAS).trim()) ?? (element === document.documentElement ? WHITE : now);
        return now === undefined || was === undefined || now.a < 0.5 ? undefined : { was, now };
    }

    /** What is under a shape; undefined where that is a picture. By what holds it, for it may be off the screen. */
    private under(from: Element | null): Laid | undefined {
        for (let one = from; one !== null; one = parentOf(one)) {
            const laid = this.laid(one, ``);
            if (laid !== undefined) {
                return laid === `picture` ? undefined : laid;
            }
        }
        return { was: WHITE, now: toRgb(GROUND) };
    }

    private read(text: string): Rgb | undefined {
        return text === `` ? undefined : (readRgb(text) ?? this.readColour(text));
    }
}
