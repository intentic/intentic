import { reader, type Rule } from "./procedural.js";

// TAKES WHAT A FILTER LIST NAMES OUT OF SIGHT on a page: by one sheet of selectors where that says it, by looking again as
// the page changes where it does not (procedural.ts). A list's rules for every site (`.ad-banner`) are tens of thousands and
// a page meets a handful, so the app is asked only about the classes and ids the page has, as it gets them.

/** What the app has for a page's address (`blocker.rs`). */
export interface Given {
    /** Selectors to hide. */
    readonly hide: readonly string[];
    /** Rules that ask for more than a selector, or for something else than hiding. */
    readonly rules: readonly Rule[];
    /** Whether the rules for every site hold here. */
    readonly generic: boolean;
    /** Whether the app says what it stopped (`collapse`). Where its engine keeps that to itself, the page asks. */
    readonly tells: boolean;
}

/** What is asked of the app as the page goes on; no answer where it has none. */
export interface Ask {
    /** Selectors for those of these classes and ids that are adverts anywhere. */
    hidden(classes: readonly string[], ids: readonly string[]): Promise<readonly string[] | undefined>;
    /** Those of these addresses that were not let through. */
    stopped(pictures: readonly string[], frames: readonly string[]): Promise<readonly string[] | undefined>;
}

const GONE = `display:none!important`;
/** Marks what is hidden by a rule no selector says; the sheet hides the mark. */
const MARK = `data-intentic-hidden`;
/** A page that keeps changing is looked at again this often, and no oftener than it takes. */
const AGAIN_MS = 120;

export class Hiding {
    private readonly sheet = new CSSStyleSheet();
    private readonly styles = new CSSStyleSheet();
    private readonly classes = new Set<string>();
    private readonly ids = new Set<string>();
    private fresh: { classes: string[]; ids: string[] } = { classes: [], ids: [] };
    private empty: { pictures: string[]; frames: string[] } = { pictures: [], frames: [] };
    private readonly rules: { readonly find: () => Set<Element>; readonly rule: Rule; hidden: Set<Element> }[] = [];
    /** The document this is of: its window may go on to another (page.ts). */
    private readonly page = document;
    private pending = false;
    private last = 0;
    private took = 0;

    constructor(
        private readonly given: Given,
        private readonly ask: Ask,
    ) {
        for (const rule of given.rules) {
            const find = reader(rule);
            const [first] = rule.selector;
            if (rule.selector.length === 1 && first?.type === `css-selector` && (rule.action === undefined || rule.action.type === `style`)) {
                this.add(this.styles, first.arg, rule.action?.arg ?? GONE);
            } else if (find !== undefined) {
                this.rules.push({ find, rule, hidden: new Set() });
            }
        }
        // A list writes a selector this engine may not know: each is a rule of its own, so none takes another with it.
        this.sheet.replaceSync([`[${MARK}]`, ...given.hide].map((selector) => `${selector}{${GONE}}`).join(`\n`));
    }

    begin(): void {
        this.adopt();
        const watcher = new MutationObserver((changes) => {
            for (const change of changes) {
                if (change.attributeName === `src`) {
                    this.meetFrame(change.target);
                } else if (change.type === `attributes`) {
                    this.meet(change.target as Element);
                }
                for (const node of change.addedNodes) {
                    if (node instanceof Element) {
                        this.meetAll(node);
                    }
                }
            }
            this.soon();
        });
        const attributeFilter = this.given.tells ? [`class`, `id`] : [`class`, `id`, `src`];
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
            this.meetAll(document.documentElement);
        }
        this.soon();
    }

    /** What was asked for and not let through leaves no hole: the pictures and frames that show one of `urls`. */
    collapse(urls: readonly string[]): void {
        const gone = new Set(urls);
        for (const one of document.querySelectorAll<HTMLImageElement | HTMLIFrameElement>(`img, iframe`)) {
            const isGone = gone.has(one.src) || (one instanceof HTMLImageElement && gone.has(one.currentSrc));
            // A counting pixel is no hole, and a page may be waiting for it to say something.
            if (isGone && one.offsetWidth * one.offsetHeight > 9) {
                one.setAttribute(MARK, ``);
            }
        }
    }

    /** A page that sets the sheets it wears drops the ones it never put there. */
    private adopt(): void {
        const own = [this.sheet, this.styles];
        if (!own.every((sheet) => document.adoptedStyleSheets.includes(sheet))) {
            document.adoptedStyleSheets = [...document.adoptedStyleSheets.filter((sheet) => !own.includes(sheet)), ...own];
        }
    }

    private add(sheet: CSSStyleSheet, selector: string, style: string): void {
        try {
            sheet.insertRule(`${selector}{${style}}`, sheet.cssRules.length);
        } catch {
            // allow(silent-catch): a selector of another engine's: the rule is left out.
        }
    }

    private meetAll(from: Element): void {
        this.meet(from);
        if (this.given.generic) {
            for (const one of from.querySelectorAll(`[class],[id]`)) {
                this.meet(one);
            }
        }
        if (!this.given.tells) {
            for (const one of [from, ...from.querySelectorAll(`iframe`)]) {
                this.meetFrame(one);
            }
        }
    }

    /** A frame says nothing when it is stopped, so each is asked about as it is given an address. */
    private meetFrame(one: Node): void {
        if (one instanceof HTMLIFrameElement && /^https?:/.test(one.src)) {
            this.empty.frames.push(one.src);
        }
    }

    private meet(one: Element): void {
        if (!this.given.generic) {
            return;
        }
        const { id } = one;
        if (typeof id === `string` && id !== `` && !this.ids.has(id)) {
            this.ids.add(id);
            this.fresh.ids.push(id);
        }
        for (const name of one.classList) {
            if (!this.classes.has(name)) {
                this.classes.add(name);
                this.fresh.classes.push(name);
            }
        }
    }

    private soon(): void {
        if (this.pending) {
            return;
        }
        this.pending = true;
        const wait = Math.max(0, this.last + Math.max(AGAIN_MS, this.took * 10) - performance.now());
        setTimeout(() => {
            this.pending = false;
            const from = performance.now();
            this.look();
            this.last = performance.now();
            this.took = this.last - from;
        }, wait);
    }

    private look(): void {
        if (this.page !== document) {
            return;
        }
        this.adopt();
        const { classes, ids } = this.fresh;
        if (classes.length + ids.length > 0) {
            this.fresh = { classes: [], ids: [] };
            void this.ask.hidden(classes, ids).then((found) => {
                for (const selector of found ?? []) {
                    this.add(this.sheet, selector, GONE);
                }
            });
        }
        const { pictures, frames } = this.empty;
        if (pictures.length + frames.length > 0) {
            this.empty = { pictures: [], frames: [] };
            void this.ask.stopped(pictures, frames).then((found) => this.collapse(found ?? []));
        }
        for (const rule of this.rules) {
            this.act(rule);
        }
    }

    private act(one: { readonly find: () => Set<Element>; readonly rule: Rule; hidden: Set<Element> }): void {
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
                        element.setAttribute(MARK, ``);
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
