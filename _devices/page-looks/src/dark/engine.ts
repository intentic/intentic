import { ClosedSheets, type FetchText } from "./closed.js";
import { readRgb, type Rgb, toRgb, written } from "./colour.js";
import { Contrast } from "./contrast.js";
import { PLAIN_INK } from "./curves.js";
import { read, WAS, wasOf } from "./declarations.js";
import { coloursOf, endFades } from "./fades.js";
import { type Ground, groundOf } from "./ground.js";
import { declarationsIn, holding, ruleFor, saying } from "./marks.js";
import { Pictures } from "./pictures.js";
import { Shades } from "./shades.js";
import { isDarkGround, Shapes } from "./shapes.js";
import { Ledger, Sheets } from "./sheets.js";
import { recolour, staysLight } from "./values.js";
import { Variables } from "./variables.js";

// A LIGHT PAGE SHOWN IN THE DARK, from before its first frame. What is new on the page is looked at before the frame that
// would show it: on the change itself for elements, and at the start of every frame while the page loads for stylesheets,
// which arrive without a word. So there is no light flash to hide and nothing held back for it.

export type Look = `own` | `ours` | `off`;

export interface Outside {
    /** A stylesheet or picture of another site's, which a page may show and not read. */
    readonly fetchText: FetchText;
    readonly fetchPicture: (url: string) => Promise<Blob | undefined>;
    /** What the page looks like now: dark by itself, made so, or as it was made. */
    readonly say: (look: Look) => void;
}

const MARKED: Readonly<Record<string, string>> = {
    bgcolor: `background-color`,
    text: `color`,
    color: `color`,
    fill: `fill`,
    stroke: `stroke`,
    "stop-color": `stop-color`,
    "flood-color": `flood-color`,
};
const FOUND = [`style`, ...Object.keys(MARKED)].map((attribute) => `[${attribute}]`).join(`,`);
const COLOURED = /color|background|border|outline|shadow|fill|stroke|--/i;

/** Reads any colour the engine knows, by painting one dot with it. */
const reader = (): ((text: string) => Rgb | undefined) => {
    const pen = new OffscreenCanvas(1, 1).getContext(`2d`, { willReadFrequently: true });
    return (text) => {
        if (pen === null || !CSS.supports(`color`, text)) {
            return undefined;
        }
        pen.fillStyle = `#000`;
        pen.fillStyle = text;
        const said = typeof pen.fillStyle === `string` ? readRgb(pen.fillStyle) : undefined;
        if (said !== undefined) {
            return said;
        }
        pen.clearRect(0, 0, 1, 1);
        pen.fillRect(0, 0, 1, 1);
        const [r = 0, g = 0, b = 0, a = 0] = pen.getImageData(0, 0, 1, 1).data;
        return { r: r / 255, g: g / 255, b: b / 255, a: a / 255 };
    };
};

const scratchStyle = (): CSSStyleDeclaration => {
    const sheet = new CSSStyleSheet();
    sheet.insertRule(`p{}`);
    // SAFETY: the one rule it has, just put in.
    return (sheet.cssRules[0] as CSSStyleRule).style;
};

/** The sheet a drawing is drawn on (a chart's white ground), not a shape in it. */
const isPaper = (element: Element): boolean => {
    const drawing = element.parentElement;
    if (!(element instanceof SVGRectElement) || !(drawing instanceof SVGSVGElement) || drawing.querySelector(`:scope>rect`) !== element) {
        return false;
    }
    const [width, height] = [element.width.baseVal, element.height.baseVal];
    const { width: whole, height: tall } = drawing.viewBox.baseVal ?? { width: 0, height: 0 };
    const covers = (length: SVGLength, of: number): boolean =>
        length.valueAsString === `100%` || (of > 0 && length.valueInSpecifiedUnits >= of * 0.95);
    return (
        covers(width, whole || drawing.width.baseVal.valueInSpecifiedUnits) && covers(height, tall || drawing.height.baseVal.valueInSpecifiedUnits)
    );
};

type Root = Document | ShadowRoot;

const AGAIN_MS = 700;

export class DarkPage {
    /** The document this is of. Its window may go on to another with these listeners in it (page.ts), where none of these
     *  sheets can be worn, and where the number of a frame asked for here may be that of one the page itself asked for. */
    private readonly page = document;
    private readonly readColour = reader();
    private readonly ledger = new Ledger();
    private readonly colours = recolour(this.readColour, (name, role) => this.variables.use(name, role));
    private readonly variables: Variables = new Variables((value, role) => this.colours.value(value, role), this.ledger.put);
    private readonly closed: ClosedSheets;
    private readonly sheets: Sheets;
    private readonly base = new CSSStyleSheet();
    private readonly marks = new CSSStyleSheet();
    private readonly still = new CSSStyleSheet();
    // A rule of no sheet in use: the page has no element yet to lend its own.
    private readonly scratch = scratchStyle();
    private readonly known = new Set<string>();
    private readonly roots = new Set<Root>();
    private readonly contrast: Contrast;
    private readonly pictures: Pictures;
    private readonly shapes: Shapes;
    private readonly watcher = new MutationObserver((records) => this.heard(records));
    private readonly rootWatcher = new MutationObserver(() => this.judgeSoon());
    private ground: Ground | undefined;
    private on = false;
    private frame = 0;
    private busyUntil = 0;
    private look: Look = `off`;

    constructor(private readonly outside: Outside) {
        this.still.replaceSync(`*,::before,::after{transition:none!important}`);
        this.closed = new ClosedSheets(outside.fetchText, () => this.soon());
        this.contrast = new Contrast(this.readColour, new Shades(outside.fetchPicture));
        this.pictures = new Pictures(outside.fetchPicture);
        this.shapes = new Shapes(this.readColour);
        const drawn = { mask: this.contrast.masks, picture: this.pictures.laid, dark: this.shapes.dark };
        this.sheets = new Sheets(this.colours, this.variables, this.ledger, {
            closed: (sheet) => this.closed.add(sheet),
            textOf: (sheet) => this.closed.sources.get(sheet),
            fetchText: outside.fetchText,
            draws: (how, selector) => drawn[how].add(selector),
        });
        this.listen();
    }

    private readonly scrolled = (): void => {
        if (this.isHere() && this.look === `ours`) {
            this.contrast.soon(this.roots);
        }
    };
    private readonly printing = (): void => {
        if (this.isHere()) {
            this.aside();
        }
    };
    private readonly printed = (): void => {
        if (this.isHere()) {
            this.back();
        }
    };
    private readonly settled = (): void => {
        if (this.isHere()) {
            this.busyUntil = performance.now() + 1500;
            this.judgeSoon();
        }
    };

    /** Again for a page written anew, which drops who listens to it. Who still does is not heard twice. */
    listen(): void {
        // Words are looked at where they are drawn, so not before they are scrolled to.
        addEventListener(`scroll`, this.scrolled, { passive: true, capture: true });
        addEventListener(`beforeprint`, this.printing);
        addEventListener(`afterprint`, this.printed);
        addEventListener(`load`, this.settled);
    }

    private isHere(): boolean {
        return this.on && this.page === document;
    }

    turn(on: boolean): void {
        if (this.on === on) {
            return;
        }
        this.on = on;
        if (on) {
            this.start();
        } else {
            this.stop();
        }
    }

    private start(): void {
        this.busyUntil = Infinity;
        if (document.readyState === `complete`) {
            this.settled();
        }
        // A page that is up already is read before anything is laid on it, so it is drawn once more and not three times.
        const isUp = document.body !== null;
        if (isUp) {
            this.judge();
        } else {
            this.back();
        }
        this.root(document);
        this.rootWatcher.observe(document, { childList: true });
        this.everyFrame();
        if (isUp && this.look === `ours`) {
            this.settle();
        }
    }

    /** The page as it is on screen from here on, all of it at once. */
    private settle(): void {
        this.after();
        endFades([document, ...this.roots]);
        this.shown = this.showing();
    }

    private stop(): void {
        cancelAnimationFrame(this.frame);
        this.frame = 0;
        cancelAnimationFrame(this.judging);
        clearTimeout(this.again);
        this.watcher.disconnect();
        this.rootWatcher.disconnect();
        this.watched = undefined;
        const drawn = [document, ...this.roots];
        this.aside();
        this.roots.clear();
        if (this.look === `ours`) {
            endFades(drawn);
        }
        // A site with two looks shows its other one from here on, so what it is by itself is asked anew.
        this.ground = undefined;
        this.tell(`off`);
    }

    /** The page as it was made, everything kept for `back`. */
    private aside(): void {
        this.ledger.aside();
        this.closed.aside();
        for (const root of [document, ...this.roots]) {
            root.adoptedStyleSheets = root.adoptedStyleSheets.filter((sheet) => !this.isOurs(sheet));
        }
    }

    private back(): void {
        this.ledger.back();
        this.closed.back();
        for (const root of [document, ...this.roots]) {
            this.adopt(root);
        }
    }

    private isOurs(sheet: CSSStyleSheet): boolean {
        return sheet === this.base || this.oursIn().includes(sheet);
    }

    private oursIn(): readonly CSSStyleSheet[] {
        return [this.marks, this.shapes.sheet, this.contrast.sheet, this.pictures.sheet];
    }

    private adopt(root: Root): void {
        const ours = root === document ? [this.base, ...this.oursIn()] : this.oursIn();
        // A page that sets its own list drops ours from it.
        if (!ours.every((sheet) => root.adoptedStyleSheets.includes(sheet))) {
            root.adoptedStyleSheets = [...root.adoptedStyleSheets.filter((sheet) => !this.isOurs(sheet)), ...ours];
        }
    }

    private root(root: Root): void {
        if (this.roots.has(root)) {
            return;
        }
        this.roots.add(root);
        if (this.look !== `own`) {
            this.adopt(root);
        }
        this.watcher.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: [`style`, ...Object.keys(MARKED)] });
        this.elements(root);
    }

    private readonly everyFrame = (): void => {
        this.now();
        this.frame = performance.now() < this.busyUntil ? requestAnimationFrame(this.everyFrame) : 0;
    };

    private soon(): void {
        this.busyUntil = Math.max(this.busyUntil, performance.now() + 200);
        if (this.on && this.frame === 0) {
            this.frame = requestAnimationFrame(this.everyFrame);
        }
    }

    /** Looks at what is new, before the frame that shows it. */
    private now(): void {
        if (!this.isHere() || this.look === `own` || document.documentElement === null) {
            return;
        }
        const isFirst = this.ground === undefined && document.body !== null;
        if (isFirst) {
            this.judge();
            if (!this.on || (this.look as Look) === `own`) {
                return;
            }
        }
        let found = false;
        for (const root of this.roots) {
            found = this.sheets.look([...root.styleSheets, ...root.adoptedStyleSheets].filter((sheet) => !this.isOurs(sheet))) || found;
            this.adopt(root);
        }
        if (found) {
            this.after();
        }
        if (isFirst) {
            this.shown = this.showing();
        }
    }

    private after(): void {
        this.contrast.soon(this.roots);
        this.pictures.soon(this.roots);
        this.shapes.soon(this.roots);
    }

    private heard(records: readonly MutationRecord[]): void {
        if (this.look === `own`) {
            return;
        }
        for (const { type, target, addedNodes } of records) {
            if (type === `attributes`) {
                this.element(target as Element);
            }
            for (const node of addedNodes) {
                if (node instanceof Element) {
                    this.element(node);
                    this.elements(node);
                }
            }
        }
        this.now();
        this.after();
        this.soon();
    }

    private elements(within: Root | Element): void {
        for (const element of within.querySelectorAll(FOUND)) {
            this.element(element);
        }
        for (const element of within.querySelectorAll(`*`)) {
            if (element.shadowRoot !== null) {
                this.root(element.shadowRoot);
            }
        }
    }

    private element(element: Element): void {
        if (element.shadowRoot !== null) {
            this.root(element.shadowRoot);
        }
        const style = element.getAttribute(`style`);
        if (style !== null && COLOURED.test(style)) {
            this.styled(style);
        }
        for (const [attribute, property] of Object.entries(MARKED)) {
            const value = element.getAttribute(attribute);
            if (value !== null && value !== `` && value !== `none`) {
                const paper = attribute === `fill` && isPaper(element);
                this.once(`${paper ? `paper ` : ``}${attribute}=${value}`, () => this.marked(attribute, property, value, paper));
            }
        }
    }

    /** The rule for elements that say `value` in an attribute of their own. */
    private marked(attribute: string, property: string, value: string, paper: boolean): string | undefined {
        this.scratch.cssText = `${paper ? `background-color` : property}:${/^[\da-f]{6}$/i.test(value) ? `#${value}` : value}`;
        const { changes } = read(this.scratch, this.colours);
        if (paper) {
            return ruleFor(
                `:where(svg>rect:first-of-type)${saying(attribute, value)}`,
                changes.map((change) => ({ ...change, property })),
                true,
            );
        }
        const was = wasOf(this.scratch);
        return changes.length === 0 ? undefined : ruleFor(saying(attribute, value), was === undefined ? changes : [...changes, was], false);
    }

    private once(what: string, rule: () => string | undefined): CSSStyleRule | undefined {
        if (this.known.has(what)) {
            return undefined;
        }
        this.known.add(what);
        const text = rule();
        if (text === undefined) {
            return undefined;
        }
        const made = this.marks.cssRules[this.marks.insertRule(text, this.marks.cssRules.length)];
        return made instanceof CSSStyleRule ? made : undefined;
    }

    private styled(attribute: string): void {
        if (this.known.has(attribute)) {
            return;
        }
        // A bar that grows says a new style each frame, of the same few declarations: whole ones are only kept while few.
        if (this.known.size < 5000) {
            this.known.add(attribute);
        }
        const declarations = declarationsIn(attribute).filter((declaration) => COLOURED.test(declaration));
        for (const declaration of declarations) {
            this.scratch.cssText = declaration;
            const { changes, variables } = read(this.scratch, this.colours);
            const was = changes.length === 0 ? undefined : wasOf(this.scratch);
            const rule = this.once(declaration, () =>
                changes.length + variables.length === 0
                    ? undefined
                    : ruleFor(holding(declaration), was === undefined ? changes : [...changes, was], true),
            );
            if (was !== undefined && isDarkGround(was.value, this.colours)) {
                this.shapes.dark.add(holding(declaration));
            }
            if (rule !== undefined) {
                variables.forEach(({ property, value }) => this.variables.set(property, { style: rule.style, value, priority: `important` }));
            }
        }
        this.onLight(attribute, declarations);
    }

    /** Dark words written on an element with a light surface that stays one, both in its own style. */
    private onLight(attribute: string, declarations: readonly string[]): void {
        const [surface, ink] = [
            declarations.find((declaration) => /^background/i.test(declaration)),
            declarations.find((declaration) => /^color/i.test(declaration)),
        ];
        if (surface === undefined || ink === undefined) {
            return;
        }
        this.once(`${surface};${ink}`, () => {
            this.scratch.cssText = attribute;
            const [under, over] = [this.colours.read(this.scratch.backgroundColor), this.colours.read(this.scratch.color)];
            return under !== undefined && over !== undefined && staysLight(under) && over.l < 0.6
                ? ruleFor(holding(surface) + holding(ink), [{ property: `color`, value: this.scratch.color, priority: `` }], true)
                : undefined;
        });
    }

    private judging = 0;
    private again: ReturnType<typeof setTimeout> | undefined;
    /** A page may turn dark, or light, long after it came: its own switch does so by a class on its root. */
    private judgeSoon(): void {
        cancelAnimationFrame(this.judging);
        clearTimeout(this.again);
        this.judging = requestAnimationFrame(() => this.judgeChanged());
        // The class may come first and the stylesheet it is for after it.
        this.again = setTimeout(() => this.judgeChanged(), AGAIN_MS);
    }

    /** Most of what a page writes on its root is not its colours (how far it is scrolled), and to judge is to draw it twice. */
    private judgeChanged(): void {
        if (!this.isHere() || this.showing() === this.shown) {
            return;
        }
        const was = this.look;
        this.judge();
        if (was === `own` && (this.look as Look) === `ours`) {
            // Nothing was looked at while the page was dark by itself.
            this.roots.forEach((root) => this.elements(root));
            this.now();
            this.settle();
        }
    }

    private watched: Element | undefined;
    private judge(): void {
        const root = document.documentElement;
        if (this.watched !== root) {
            this.watched = root;
            this.rootWatcher.disconnect();
            this.rootWatcher.observe(document, { childList: true });
            this.rootWatcher.observe(root, {
                attributes: true,
                attributeFilter: [`class`, `style`, `data-theme`, `data-color-mode`, `data-mode`, `theme`, `data-bs-theme`],
            });
        }
        if (this.roots.size === 0) {
            this.ground = groundOf(document, this.readColour);
            this.stand(this.ground);
            this.shown = this.look === `own` ? this.showing() : ``;
            return;
        }
        // A page that fades its colours would do so each time it is read.
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, this.still];
        this.aside();
        this.ground = groundOf(document, this.readColour);
        this.stand(this.ground);
        this.shown = this.showing();
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== this.still);
    }

    private shown = ``;
    /** The page's colours on the whole, as they are on screen. */
    private showing(): string {
        const [root, body] = [coloursOf(document.documentElement), document.body === null ? undefined : coloursOf(document.body)];
        return [root.surface, getComputedStyle(document.documentElement).colorScheme, root.ink, body?.surface, body?.ink].join(`;`);
    }

    private stand(ground: Ground): void {
        // A frame is see-through only while it and its page are of one scheme, so every one of them is told the same.
        const FRAMES = `iframe{color-scheme:dark!important}`;
        const DARK = `html{color-scheme:dark!important}`;
        const OWN = `@property ${WAS}{syntax:"*";inherits:false}`;
        if (ground.isDark) {
            this.base.replaceSync(FRAMES + (window.top === window ? `` : DARK));
            document.adoptedStyleSheets = [...document.adoptedStyleSheets.filter((sheet) => sheet !== this.base), this.base];
            this.tell(`own`);
            return;
        }
        const behind = window.top !== window || ground.behind === undefined ? `` : `:where(html){background-color:${ground.behind}}`;
        const ink = ground.ink === undefined ? `` : `:where(html){color:${ground.ink}}`;
        // A drawing that says no colour is black.
        const drawn = `:where(svg:not([fill])){fill:${written(toRgb(PLAIN_INK))}}`;
        this.base.replaceSync([OWN, FRAMES, DARK, behind, ink, drawn].join(``));
        this.back();
        this.tell(`ours`);
    }

    private tell(look: Look): void {
        if (this.look !== look) {
            this.look = look;
            this.outside.say(look);
        }
    }
}
