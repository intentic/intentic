import { base, isWithinLeft, type Line, linesOf, type Told } from "./lines.js";
import { LinePart, type Part, SAID, SaidPart, SAYS, type Words } from "./parts.js";

// A PAGE PUT INTO THE PERSON'S LANGUAGE AS THEY READ IT: what is in sight first, then what is near, then what they come to.
// The words go to the app, which has them translated on this computer (the desktop app's browser/translate.rs), a few
// lines at a time and one asking after the other, so a long page costs no more than what is read of it. What the page adds
// or writes anew is translated as well. Finding the lines is done between other things, a little at a time, and what they
// became is only ever written as text (placing.ts).

/** What the person asked for, as the app says it; none, and the page is as it was made. */
export interface Turn {
    /** Which time they asked. */
    readonly turn: number;
    readonly from: string;
    readonly to: string;
}

export type Translate = (turn: number, texts: readonly Words[]) => Promise<readonly string[] | undefined>;

/** Letters at a time: at first what is there at once, then what takes about a second. */
const FIRST = 500;
const LEAST = 300;
const MOST = 3000;
const TAKES_MS = 900;
const LINES = 60;

/** Work on the page goes on for so long, and then lets it do its own. */
const SLICE_MS = 6;
/** What the page changes is looked at once it is done with that. */
const SETTLES_MS = 120;

/** A line the page writes anew all the time stays the page's. */
const AGAIN = 6;
const AGAIN_MS = 20_000;

/** Where nothing comes back it is asked again so often, and then left until the person asks. */
const FAILS = 3;
const FAILED_MS = 3000;

const REMEMBERED = 4000;
/** Further than any page is long. */
const MANY = 1e8;

/** A line, something that says words of itself, or nothing yet. */
type Found = Line | Element | undefined;

const soon = (work: () => void): void => {
    if (typeof requestIdleCallback === `function`) {
        requestIdleCallback(work, { timeout: 400 });
    } else {
        setTimeout(work, 1);
    }
};

export class Translating {
    private now: Turn | undefined;
    private told: Told = { to: ``, from: undefined };
    /** What the page said it is in, and what is said there instead. */
    private lang: { readonly was: string | null; readonly is: string } | undefined;

    private all = new Set<Part>();
    /** The parts by every node of theirs, and by what they are seen by. */
    private of = new WeakMap<Node, Set<Part>>();
    private near = new Map<Element, Set<Part>>();
    /** Those in sight or near it that are as they were. */
    private waiting = new Set<Part>();
    private seen: IntersectionObserver | undefined;

    /** Where lines are looked for still. */
    private walks: Iterator<Found>[] = [];
    private isWalking = false;
    /** What is asked for and not answered yet; the person said something else since where it is not this any more. */
    private asking: object | undefined;
    private fails = 0;
    private batch = FIRST;
    private readonly known = new Map<string, string>();

    private readonly page = new MutationObserver((records) => this.heard(records));
    /** What of the page is to be looked at again, and what came into it. */
    private changed = new Map<Node, Set<Node>>();
    private settles: ReturnType<typeof setTimeout> | undefined;
    private readonly anew = new WeakMap<Node, { times: number; since: number }>();

    constructor(private readonly translate: Translate) {}

    turn(next: Turn | null): void {
        if (next !== null && this.now?.from === next.from && this.now.to === next.to) {
            // Of an earlier time nobody answers any more.
            this.asking = this.now.turn === next.turn ? this.asking : undefined;
            this.now = next;
            this.fails = 0;
            this.ask();
            return;
        }
        this.end();
        if (next !== null) {
            this.begin(next);
        }
    }

    listen(): void {
        document.addEventListener(`visibilitychange`, this.ask);
    }

    /** What stood in `node` before it was translated. */
    readonly wordsOf = (node: Text): string => {
        for (const part of this.of.get(node) ?? []) {
            const words = part instanceof LinePart ? part.wordsOf(node) : undefined;
            if (words !== undefined) {
                return words;
            }
        }
        return node.data;
    };

    /** What the page says it is in. */
    readonly langOf = (): string | null => {
        const said = document.documentElement.getAttribute(`lang`);
        return said !== null && said === this.lang?.is ? this.lang.was : said;
    };

    private begin(turn: Turn): void {
        const was = this.langOf();
        const isTrue = was !== null && base(was) === base(turn.from);
        this.told = { to: turn.to, from: isTrue ? turn.from : undefined };
        this.lang = { was, is: turn.to };
        this.now = turn;
        this.fails = 0;
        this.batch = FIRST;
        this.known.clear();
        // By which the browser breaks words and picks letters, and a screen reader a voice.
        document.documentElement.setAttribute(`lang`, turn.to);
        this.seen = new IntersectionObserver((entries) => this.saw(entries), { rootMargin: `50% 0px 100% 0px` });
        this.watch(document);
        this.walk(document.body);
    }

    private end(): void {
        const { lang } = this;
        if (this.now === undefined || lang === undefined) {
            return;
        }
        [this.now, this.asking] = [undefined, undefined];
        this.page.disconnect();
        this.seen?.disconnect();
        for (const part of this.all) {
            part.undo();
        }
        [this.all, this.of, this.near, this.waiting] = [new Set(), new WeakMap(), new Map(), new Set()];
        [this.walks, this.changed] = [[], new Map()];
        const said = this.langOf();
        this.lang = undefined;
        if (said === null) {
            document.documentElement.removeAttribute(`lang`);
        } else {
            document.documentElement.setAttribute(`lang`, said);
        }
    }

    /* WHAT THERE IS TO TRANSLATE. */

    private watch(root: Document | ShadowRoot): void {
        this.page.observe(root, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: SAID });
    }

    private walk(root: Element): void {
        this.look(this.found(root));
    }

    private *found(root: Element | ShadowRoot): Generator<Found> {
        for (const element of root.querySelectorAll(`*`)) {
            if (element.shadowRoot !== null) {
                yield* this.under(element.shadowRoot);
            }
        }
        if (root instanceof Element) {
            if (root.shadowRoot !== null) {
                yield* this.under(root.shadowRoot);
            }
            if (root.matches(SAYS)) {
                yield root;
            }
        }
        yield* linesOf(root, this.told);
        yield* root.querySelectorAll(SAYS);
    }

    private under(root: ShadowRoot): Generator<Found> {
        this.watch(root);
        return this.found(root);
    }

    private look(walk: Iterator<Found>): void {
        this.walks.push(walk);
        this.goOn();
    }

    private goOn(): void {
        if (!this.isWalking) {
            this.isWalking = true;
            soon(this.step);
        }
    }

    private readonly step = (): void => {
        this.isWalking = false;
        const until = performance.now() + SLICE_MS;
        for (let [walk] = this.walks; walk !== undefined; [walk] = this.walks) {
            const { done, value } = walk.next();
            if (done === true) {
                this.walks.shift();
            } else if (value instanceof Element) {
                this.addSaid(value);
            } else if (value !== undefined) {
                this.addLine(value);
            }
            if (performance.now() > until) {
                this.goOn();
                return;
            }
        }
    };

    private addLine(line: Line): void {
        const isThere = line.nodes.some((node) => this.partsOf(node).some((part) => part instanceof LinePart));
        const part = isThere ? undefined : LinePart.of(line, this.told);
        if (part !== undefined) {
            this.add(part);
        }
    }

    private addSaid(element: Element): void {
        const there = this.partsOf(element).flatMap((part) => (part instanceof SaidPart ? [part.name] : []));
        for (const part of SaidPart.all(element)) {
            if (!there.includes(part.name)) {
                this.add(part);
            }
        }
    }

    private partsOf(node: Node): Part[] {
        return [...(this.of.get(node) ?? [])];
    }

    private own(part: Part): void {
        for (const node of part.nodes()) {
            const own = this.of.get(node);
            if (own === undefined) {
                this.of.set(node, new Set([part]));
            } else {
                own.add(part);
            }
        }
    }

    private add(part: Part): void {
        this.all.add(part);
        this.own(part);
        const beside = this.near.get(part.near) ?? new Set();
        this.near.set(part.near, beside.add(part));
        // Seen again where it was seen already, now that there is more to it.
        this.seen?.unobserve(part.near);
        this.seen?.observe(part.near);
    }

    private drop(part: Part): void {
        for (const node of part.nodes()) {
            this.of.get(node)?.delete(part);
        }
        part.undo();
        this.all.delete(part);
        this.waiting.delete(part);
        const beside = this.near.get(part.near);
        beside?.delete(part);
        if (beside?.size === 0) {
            this.near.delete(part.near);
            this.seen?.unobserve(part.near);
        }
    }

    /* WHAT THE PAGE CHANGES. */

    private heard(records: readonly MutationRecord[]): void {
        for (const { type, target, addedNodes, attributeName } of records) {
            const isOurs =
                type === `characterData` &&
                this.partsOf(target).some((part) => part instanceof LinePart && part.wordsOf(target as Text) !== undefined);
            if (type === `attributes`) {
                this.saidAnew(target as Element, attributeName);
            } else if (!isOurs) {
                const of = type === `characterData` ? target.parentNode : target;
                if (of !== null) {
                    const came = this.changed.get(of) ?? new Set();
                    addedNodes.forEach((node) => came.add(node));
                    this.changed.set(of, came);
                }
            }
        }
        if (this.changed.size > 0) {
            this.settles ??= setTimeout(this.settle, SETTLES_MS);
        }
    }

    private saidAnew(element: Element, name: string | null): void {
        for (const part of this.partsOf(element)) {
            if (part instanceof SaidPart && part.name === name && part.isChanged) {
                this.drop(part);
            }
        }
        if (this.mayAgain(element)) {
            this.addSaid(element);
        }
    }

    /** Whether what is in `node` is looked at again: not where the page does nothing but write it. */
    private mayAgain(node: Node): boolean {
        const now = performance.now();
        const was = this.anew.get(node);
        const anew = was !== undefined && now - was.since < AGAIN_MS ? was : { times: 0, since: now };
        anew.times += 1;
        this.anew.set(node, anew);
        return anew.times <= AGAIN;
    }

    private readonly settle = (): void => {
        clearTimeout(this.settles);
        this.settles = undefined;
        const { changed } = this;
        this.changed = new Map();
        if (changed.size === 0 || this.now === undefined) {
            return;
        }
        for (const part of this.all) {
            const nodes = part instanceof LinePart ? part.line.nodes : [part.near];
            if (nodes.some((node) => !node.isConnected)) {
                this.drop(part);
            }
        }
        const boxes = new Set<Line[`box`]>();
        for (const [node, came] of changed) {
            const of = this.partsOf(node).flatMap((part) => (part instanceof LinePart ? [part.line.box] : []));
            for (const box of of.length > 0 ? of : [node]) {
                if (box instanceof Element || box instanceof ShadowRoot) {
                    boxes.add(box);
                }
            }
            for (const one of came) {
                if (one instanceof Element && one.isConnected) {
                    this.walk(one);
                }
            }
        }
        for (const box of boxes) {
            this.lookAgain(box);
        }
        // What was undone just now is no change of the page's.
        this.page.takeRecords();
    };

    /** The lines of `box` itself may be others now. */
    private lookAgain(box: Line[`box`]): void {
        const lines = new Set([...box.childNodes].flatMap((node) => this.partsOf(node)));
        for (const part of lines) {
            if (part instanceof LinePart && part.line.box === box) {
                this.drop(part);
            }
        }
        const element = box instanceof Element ? box : box.host;
        if (element.isConnected && !isWithinLeft(element) && this.mayAgain(box)) {
            this.look(linesOf(box, this.told, true));
        }
    }

    /* HAVING IT TRANSLATED. */

    private saw(entries: readonly IntersectionObserverEntry[]): void {
        for (const { target, isIntersecting } of entries) {
            for (const part of this.near.get(target) ?? []) {
                if (isIntersecting && !part.isPlaced) {
                    this.waiting.add(part);
                } else {
                    this.waiting.delete(part);
                }
            }
        }
        this.ask();
    }

    /** Those to translate next: down from the top of what is in sight, then what is under that, then over it. */
    private next(): Part[] {
        const height = window.innerHeight;
        const near = [...this.waiting].map((part) => {
            const { top, bottom } = part.near.getBoundingClientRect();
            const far = bottom < 0 ? 2 * MANY - bottom : top > height ? MANY + top : top;
            return { part, far };
        });
        near.sort((one, other) => one.far - other.far);
        const next: Part[] = [];
        let letters = 0;
        for (const { part } of near) {
            letters += part.words.text.length;
            if (next.length > 0 && (letters > this.batch || next.length === LINES)) {
                break;
            }
            next.push(part);
        }
        return next;
    }

    private readonly ask = (): void => {
        if (this.now === undefined || this.asking !== undefined || this.waiting.size === 0 || document.hidden || this.fails >= FAILS) {
            return;
        }
        const next = this.next();
        const texts = [...new Map(next.map(({ words }) => [words.text, words])).values()].filter(({ text }) => !this.known.has(text));
        if (texts.length === 0) {
            this.place(next);
            this.ask();
            return;
        }
        void this.asked(this.now, next, texts);
    };

    private async asked(asked: Turn, next: readonly Part[], texts: readonly Words[]): Promise<void> {
        const began = performance.now();
        const own = {};
        this.asking = own;
        const made = await this.translate(asked.turn, texts);
        if (this.asking !== own) {
            return;
        }
        this.asking = undefined;
        if (made === undefined) {
            this.fails += 1;
            setTimeout(this.ask, FAILED_MS);
            return;
        }
        this.fails = 0;
        const letters = texts.reduce((sum, { text }) => sum + text.length, 0);
        this.batch = Math.min(MOST, Math.max(LEAST, (letters * TAKES_MS) / (performance.now() - began)));
        for (const [at, { text }] of texts.entries()) {
            this.remember(text, made[at] ?? text);
        }
        this.place(next);
        this.ask();
    }

    private remember(text: string, made: string): void {
        if (this.known.size >= REMEMBERED) {
            this.known.delete(this.known.keys().next().value ?? ``);
        }
        this.known.set(text, made);
    }

    private place(next: readonly Part[]): void {
        // What the page did meanwhile goes first: a line it changed is another by now.
        this.heard(this.page.takeRecords());
        this.settle();
        for (const part of next) {
            const made = this.known.get(part.words.text);
            this.waiting.delete(part);
            if (made !== undefined && this.all.has(part)) {
                part.place(made);
                this.own(part);
            }
        }
        this.page.takeRecords();
    }
}
