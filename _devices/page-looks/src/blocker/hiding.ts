import { Veil } from "../consent/veil.js";
import { cameBy, outermost } from "./came.js";
import { closing, GONE, Leftovers, RETRY_MS } from "./leftovers.js";
import { Names } from "./names.js";
import { reader, type Rule } from "./procedural.js";
import { twitchBreaks } from "./twitch.js";

// TAKES WHAT A FILTER LIST NAMES OUT OF SIGHT on a page: by one sheet of selectors where that says it, by looking again as
// the page changes where it does not (procedural.ts). A list's rules for every site (`.ad-banner`) are tens of thousands and
// a page meets a handful, so the app is asked only about the classes and ids the page has, as it gets them.

/** What the app has for a page's address (`blocker.rs`). */
export interface Given {
    /** Selectors to hide that a list has for this site. */
    readonly hide: readonly string[];
    /** Those it has for every site that no class or id asks for. */
    readonly anywhere: readonly string[];
    /** Rules that ask for more than a selector, or for something else than hiding. */
    readonly rules: readonly Rule[];
    /** Whether the rules for every site hold here. */
    readonly generic: boolean;
    /** Whether the app says what it stopped (`collapse`). Where its engine keeps that to itself, the page asks. */
    readonly tells: boolean;
    /** What the lists of notices about cookies have, where those are told no. */
    readonly notices?: { readonly hide: readonly string[]; readonly rules: readonly Rule[] } | null;
}

/** Of what a page met, by the lists' rules for every site. */
export interface Met {
    readonly hide: readonly string[];
    readonly notices: readonly string[];
}

/** What is asked of the app as the page goes on; no answer where it has none. */
export interface Ask {
    /** Selectors for those of these classes and ids that are adverts anywhere, or notices about cookies. */
    hidden(classes: readonly string[], ids: readonly string[]): Promise<Met | undefined>;
    /** Those of these addresses that were not let through. */
    stopped(pictures: readonly string[], frames: readonly string[]): Promise<readonly string[] | undefined>;
}

/** Marks what is hidden by a rule no selector says; the sheet hides the mark. Another word on each page, since a page that
 *  knew it would know its reader by it. */
const MARK = `data-${Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => String.fromCodePoint(97 + (byte % 26))).join(``)}`;
/** What the mark says of a notice. */
const NOTICE = `n`;
/** The sheet's rules stand in a layer: an important one there is over every important one of the page's own sheets, however
 *  they name what they show. */
const inLayer = (rules: string): string => `@layer ${MARK.slice(`data-`.length)}{${rules}}`;
/** A page that keeps changing is looked at again this often, and later where a look took long, but never later than the most:
 *  a computer that was busy once says nothing of the next time. */
const AGAIN_MS = 120;
const AGAIN_MOST_MS = 1000;
/** How long a page that is not drawn (its tab is behind another) is waited for. */
const UNDRAWN_MS = 100;
/** Runs `look` right after the page was drawn: what stands where and how is known then, and free to ask. At any other time
 *  asking makes the engine work all of it out once more. */
const onceDrawn = (look: () => void): void => {
    let isDone = false;
    const run = (): void => {
        if (!isDone) {
            isDone = true;
            look();
        }
    };
    requestAnimationFrame(() => setTimeout(run));
    setTimeout(run, UNDRAWN_MS);
};

/** A rule no selector says, and what it hid when the page was last looked at. */
interface Looked {
    readonly find: () => Set<Element>;
    readonly rule: Rule;
    /** What the mark says of what it hides. */
    readonly mark: string;
    hidden: Set<Element>;
}

const gone = (selector: string): string => `${selector}{${GONE}}`;

export class Hiding {
    private readonly sheet = new CSSStyleSheet();
    private readonly styles = new CSSStyleSheet();
    private readonly veil = new Veil(inLayer);
    private readonly names: Names;
    private empty: { pictures: string[]; frames: string[] } = { pictures: [], frames: [] };
    private readonly rules: Looked[] = [];
    private readonly leftovers = new Leftovers(MARK);
    /** What hides something on this page, as one selector: what it finds is an advert that is out. */
    private hides = ``;
    /** Those of it the page was not looked through for yet. */
    private unlooked: string[] = [];
    /** What came to the page since it was looked through, and what goes by other names. */
    private readonly came = new Set<Node>();
    private readonly renamed = new Set<Element>();
    /** The document this is of: its window may go on to another (page.ts). */
    private readonly page = document;
    /** Whether the page has got to where more can be told of what is left over. */
    private isAnew = true;
    private pending = false;
    private retry: ReturnType<typeof setTimeout> | undefined;
    private last = 0;
    private took = 0;

    constructor(
        private readonly given: Given,
        private readonly ask: Ask,
    ) {
        this.names = new Names(given.generic);
        for (const [rules, mark] of [[given.rules, ``] as const, [given.notices?.rules ?? [], NOTICE] as const]) {
            for (const rule of rules) {
                this.take(rule, mark);
            }
        }
        if (given.notices) {
            this.veil.add([`[${MARK}="${NOTICE}"]`, ...given.notices.hide]);
        }
        // A list writes a selector this engine may not know: each is a rule of its own, so none takes another with it.
        this.sheet.replaceSync(inLayer([closing(MARK), ...[...given.hide, ...given.anywhere].map(gone)].join(`\n`)));
        this.hidesBy(given.hide);
    }

    /** Nothing more is asked of the page's notices, and whether one was answered. */
    lift(isAnswered: boolean): void {
        this.veil.lift(isAnswered);
    }

    private take(rule: Rule, mark: string): void {
        const find = reader(rule);
        const [first] = rule.selector;
        if (rule.selector.length === 1 && first?.type === `css-selector` && (rule.action === undefined || rule.action.type === `style`)) {
            this.add(this.styles, `${first.arg}{${rule.action?.arg ?? GONE}}`);
        } else if (find !== undefined) {
            this.rules.push({ find, rule, mark, hidden: new Set() });
        }
    }

    begin(): void {
        const checkBreak = twitchBreaks(location.hostname, (rule) => this.add(this.styles, inLayer(rule)));
        this.adopt();
        checkBreak?.();
        const watcher = new MutationObserver((changes) => {
            const moves: MutationRecord[] = [];
            let targetChanged = false;
            for (const change of changes) {
                const { attributeName } = change;
                if (attributeName === null) {
                    moves.push(change);
                } else if (attributeName === `data-a-target`) {
                    targetChanged = true;
                } else if (attributeName === `src`) {
                    this.meetFrame(change.target);
                } else {
                    this.rename(change.target as Element);
                }
            }
            if (targetChanged || moves.length > 0) {
                checkBreak?.();
            }
            for (const node of cameBy(moves, this.leftovers.hasOut)) {
                this.arrive(node);
            }
            this.soon();
        });
        const attributeFilter = this.given.tells ? [`class`, `id`] : [`class`, `id`, `src`];
        if (checkBreak) {
            attributeFilter.push(`data-a-target`);
        }
        watcher.observe(document, { attributes: true, attributeFilter, childList: true, subtree: true });
        if (!this.given.tells) {
            const failed = ({ target }: Event): void => {
                if (target instanceof HTMLImageElement && /^https?:/.test(target.src)) {
                    this.empty.pictures.push(target.currentSrc || target.src);
                    this.soon();
                }
            };
            addEventListener(`error`, failed, true);
        }
        if (document.documentElement !== null) {
            this.arrive(document.documentElement);
        }
        // What is left over of a page is known once there is no more of it to come.
        document.addEventListener(`readystatechange`, () => {
            this.unlooked = this.hides === `` ? [] : [this.hides];
            this.isAnew = true;
            this.soon();
        });
        this.soon();
    }

    /** What was asked for and not let through leaves no hole: the pictures and frames that show one of `urls`. */
    collapse(urls: readonly string[]): void {
        this.leftovers.stopped();
        this.soon();
        const stopped = new Set(urls);
        for (const one of document.querySelectorAll<HTMLImageElement | HTMLIFrameElement>(`img, iframe`)) {
            // What is asked for says nothing of the place in it.
            const isGone = stopped.has(one.src.replace(/#.*$/s, ``)) || (one instanceof HTMLImageElement && stopped.has(one.currentSrc));
            // A counting pixel is no hole, and a page may be waiting for it to say something.
            if (isGone && one.offsetWidth * one.offsetHeight > 9) {
                one.setAttribute(MARK, ``);
                this.leftovers.gone(one);
            }
        }
    }

    /** A page that sets the sheets it wears drops the ones it never put there. */
    private adopt(): void {
        const own = [this.sheet, this.styles, this.veil.sheet];
        if (!own.every((sheet) => document.adoptedStyleSheets.includes(sheet))) {
            document.adoptedStyleSheets = [...document.adoptedStyleSheets.filter((sheet) => !own.includes(sheet)), ...own];
        }
    }

    /** Those of `selectors` this engine knows hide something here. */
    private hidesBy(selectors: readonly string[]): void {
        const known = selectors.filter((selector) => CSS.supports(`selector(${selector})`));
        this.unlooked.push(...known);
        this.hides = [...(this.hides === `` ? [] : [this.hides]), ...known].join(`,`);
    }

    private add(sheet: CSSStyleSheet, rule: string): void {
        try {
            sheet.insertRule(rule, sheet.cssRules.length);
        } catch {
            // a selector of another engine's: the rule is left out.
        }
    }

    /** Looks through what came for words, and tells what adverts are out by now: all over the page for what hides anew, and
     *  else in what changed. */
    private lookThrough(): void {
        const { came, renamed, hides, unlooked } = this;
        const found = unlooked.length === 0 ? [] : [...document.querySelectorAll(unlooked.join(`,`))];
        for (const one of outermost(came)) {
            this.leftovers.meetWords(one);
            if (hides !== `` && one instanceof Element) {
                found.push(...one.querySelectorAll(hides));
                renamed.add(one);
            }
        }
        if (hides !== ``) {
            found.push(...[...renamed].filter((one) => one.isConnected && one.matches(hides)));
        }
        this.unlooked = [];
        came.clear();
        renamed.clear();
        for (const one of found) {
            this.leftovers.gone(one);
        }
    }

    /** What `node` and all in it are called is read at once, since it may be gone in a moment and come back; the rest can
     *  wait until the page is looked at. */
    private arrive(node: Node): void {
        if (node instanceof Element) {
            this.meetAll(node);
        }
        this.came.add(node);
        this.leftovers.changed(node);
    }

    private rename(one: Element): void {
        this.meet(one);
        this.leftovers.changed(one);
        // What hides nothing yet is looked for all over the page once it does.
        if (this.hides !== ``) {
            this.renamed.add(one);
        }
    }

    private meetAll(from: Element): void {
        this.meet(from);
        if (!from.hasChildNodes()) {
            return this.meetFrame(from);
        }
        const inside = this.names.in(from);
        for (let at = 0; at < inside.length; at += 1) {
            // SAFETY: a list has one at each place before its length.
            this.meet(inside[at] as Element);
        }
        if (!this.given.tells) {
            for (const one of [from, ...from.querySelectorAll(`iframe`)]) {
                this.meetFrame(one);
            }
        }
    }

    /** A frame says nothing when it is stopped, so each is asked about as it is given an address. */
    private meetFrame(one: Node): void {
        if (!this.given.tells && one instanceof HTMLIFrameElement && /^https?:/.test(one.src)) {
            this.empty.frames.push(one.src);
        }
    }

    private meet(one: Element): void {
        if (this.names.read(one)) {
            this.leftovers.place(one);
        }
    }

    private soon(): void {
        if (this.pending) {
            return;
        }
        this.pending = true;
        const wait = Math.max(0, this.last + Math.min(AGAIN_MOST_MS, Math.max(AGAIN_MS, this.took * 10)) - performance.now());
        setTimeout(() => {
            if (this.page !== document) {
                return;
            }
            this.adopt();
            this.askAbout();
            onceDrawn(() => {
                this.pending = false;
                const from = performance.now();
                this.look();
                this.last = performance.now();
                this.took = this.last - from;
                if (this.names.hasFresh || this.empty.pictures.length + this.empty.frames.length > 0) {
                    this.soon();
                }
            });
        }, wait);
    }

    /** Asks the app about what the page has got since it was last asked. */
    private askAbout(): void {
        if (this.names.hasFresh) {
            const { classes, ids } = this.names.take();
            void this.ask.hidden(classes, ids).then((found) => {
                this.veil.add(found?.notices ?? []);
                for (const selector of found?.hide ?? []) {
                    this.add(this.sheet, inLayer(gone(selector)));
                }
                if (found !== undefined && found.hide.length > 0) {
                    this.hidesBy(found.hide);
                    this.soon();
                }
            });
        }
        const { pictures, frames } = this.empty;
        if (pictures.length + frames.length > 0) {
            this.empty = { pictures: [], frames: [] };
            void this.ask.stopped(pictures, frames).then((found) => this.collapse(found ?? []));
        }
    }

    private look(): void {
        if (this.page !== document) {
            return;
        }
        for (const rule of this.rules) {
            this.act(rule);
        }
        this.lookThrough();
        const isLeft = this.leftovers.look(this.isAnew);
        this.isAnew = false;
        if (isLeft && this.retry === undefined) {
            this.retry = setTimeout(() => {
                this.retry = undefined;
                this.soon();
            }, RETRY_MS);
        }
    }

    private act(one: Looked): void {
        const found = one.find();
        const action = one.rule.action;
        if (action === undefined) {
            // What a rule meant and means no longer (a word of the page's changed) is seen again.
            for (const element of one.hidden) {
                if (!found.has(element)) {
                    element.removeAttribute(MARK);
                }
            }
            one.hidden = found;
        }
        for (const element of found) {
            switch (action?.type) {
                case undefined:
                    if (!element.hasAttribute(MARK)) {
                        element.setAttribute(MARK, one.mark);
                    }
                    if (one.mark !== NOTICE) {
                        this.leftovers.gone(element);
                    }
                    break;
                case `remove`:
                    element.remove();
                    break;
                case `remove-attr`:
                    element.removeAttribute(action?.arg ?? ``);
                    break;
                case `remove-class`:
                    element.classList.remove(action?.arg ?? ``);
                    break;
                case `style`:
                    this.style(element, action?.arg ?? ``);
                    break;
                default:
            }
        }
    }

    private style(element: Element, declarations: string): void {
        if (!(element instanceof HTMLElement)) {
            return;
        }
        for (const declaration of declarations.split(`;`)) {
            const at = declaration.indexOf(`:`);
            const [name, value] = [
                declaration.slice(0, at).trim(),
                declaration
                    .slice(at + 1)
                    .replace(/!\s*important\s*$/i, ``)
                    .trim(),
            ];
            if (at > 0 && element.style.getPropertyValue(name) !== value) {
                element.style.setProperty(name, value, `important`);
            }
        }
    }
}
