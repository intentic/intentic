import { type Change, noted, type Read, read, readWhole, type Style, WAS, wasOf, type Whole } from "./declarations.js";
import { isDarkGround } from "./shapes.js";
import type { Recolour } from "./values.js";
import type { Variables } from "./variables.js";

// THE PAGE'S OWN STYLESHEETS, CHANGED WHERE THEY STAND. Each rule keeps its place, so everything that decided between two
// rules in the light (order, layers, a hover, a media query, `!important`) decides between them in the dark, and nothing is
// written twice. What each declaration was is kept beside what it is, and turning the page light again is putting it back.

interface Put {
    readonly aside: () => void;
    readonly back: () => void;
}

const set = (style: Style, { property, value, priority }: Change): void => {
    if (value === ``) {
        style.removeProperty(property);
    } else {
        style.setProperty(property, value, priority);
    }
};

export class Ledger {
    private readonly puts: Put[] = [];
    private out = false;

    readonly put = (style: Style, change: Change): void => {
        const { property } = change;
        const was: Change = { property, value: style.getPropertyValue(property), priority: style.getPropertyPriority(property) };
        set(style, change);
        // The engine takes no value it cannot read, and there is then nothing to put back.
        if (style.getPropertyValue(property) !== was.value) {
            this.keep({ aside: () => set(style, was), back: () => set(style, change) });
        }
    };

    readonly putWhole = (style: Style, { shorthands, apart }: Whole): void => {
        const all = (which: `was` | `value`) => (): void => {
            shorthands.forEach((shorthand) => set(style, { ...shorthand, value: shorthand[which] }));
            apart.forEach((part) => set(style, part));
        };
        const back = all(`value`);
        back();
        this.keep({ aside: all(`was`), back });
    };

    private keep(put: Put): void {
        this.puts.push(put);
        if (this.out) {
            put.aside();
        }
    }

    /** Every declaration as the page wrote it, until `back`. */
    aside(): void {
        if (!this.out) {
            this.out = true;
            // Backwards: a shorthand put in after a part of it took that part with it.
            this.puts.toReversed().forEach((put) => put.aside());
        }
    }

    back(): void {
        if (this.out) {
            this.out = false;
            this.puts.forEach((put) => put.back());
        }
    }
}

/** Whether a rule is one of the paper's: a page is printed as it was made. */
const forPrint = (rule: CSSRule): boolean => rule instanceof CSSMediaRule && /^\s*print\b/.test(rule.media.mediaText);

export class Sheets {
    // A rule is changed once: what it holds after that is no longer the page's.
    private seen = new WeakSet<CSSRule>();
    private counts = new WeakMap<CSSStyleSheet, number>();
    private unread = new WeakSet<CSSStyleSheet>();
    /** Rules with a shorthand only their sheet's text says. */
    private unsaid = new Set<CSSRule>();

    constructor(
        private readonly recolour: Recolour,
        private readonly variables: Variables,
        private readonly ledger: Ledger,
        private readonly outside: {
            /** A sheet of another site's, whose rules the engine keeps to itself. */
            readonly closed: (sheet: CSSStyleSheet) => void;
            /** The text of a sheet that was made here in another's place. */
            readonly textOf: (sheet: CSSStyleSheet) => string | undefined;
            /** The text at a sheet's own address. */
            readonly fetchText: (url: string) => Promise<string | undefined>;
            /** A rule that draws with a picture, or lays something dark. */
            readonly draws: (how: NonNullable<Read[`draws`]> | `dark`, selector: string) => void;
        },
    ) {}

    /** Changes what is new in `sheets`; true if there was anything. */
    look(sheets: Iterable<CSSStyleSheet>): boolean {
        let found = false;
        for (const sheet of sheets) {
            found = this.sheet(sheet) || found;
        }
        return found;
    }

    private sheet(sheet: CSSStyleSheet): boolean {
        const rules = this.rulesOf(sheet);
        if (rules === undefined) {
            return false;
        }
        // Rules come in at either end, or all at once with as many as before: the first and the last tell.
        const [first, last] = [rules[0], rules[Math.max(0, rules.length - 1)]];
        const known =
            this.counts.get(sheet) === rules.length && (first === undefined || this.seen.has(first)) && (last === undefined || this.seen.has(last));
        if (known) {
            return false;
        }
        this.counts.set(sheet, rules.length);
        this.rules(rules);
        if (this.unsaid.size > 0) {
            this.bySource(sheet, this.unsaid);
            this.unsaid = new Set();
        }
        return true;
    }

    private bySource(sheet: CSSStyleSheet, unsaid: ReadonlySet<CSSRule>): void {
        const readBy = (text: string | undefined): void => {
            if (text !== undefined && text !== ``) {
                const twin = new CSSStyleSheet();
                twin.replaceSync(noted(text));
                this.together(sheet.cssRules, twin.cssRules, unsaid);
            }
        };
        const made = this.outside.textOf(sheet);
        if (made !== undefined) {
            readBy(made);
        } else if (sheet.ownerNode instanceof HTMLStyleElement) {
            readBy(sheet.ownerNode.textContent);
        } else if (sheet.href !== null) {
            void this.outside.fetchText(sheet.href).then(readBy);
        }
    }

    /** Walks a sheet's rules beside those of its own text. */
    private together(rules: CSSRuleList, notes: CSSRuleList, unsaid: ReadonlySet<CSSRule>): void {
        // A sheet made here takes in no other, so `@import` is in one of the two only.
        const own = [...rules].filter((rule) => !(rule instanceof CSSImportRule));
        // The page has put in or taken out a rule since: which is which is no longer told by place.
        if (own.length !== notes.length) {
            return;
        }
        own.forEach((rule, at) => {
            const note = notes[at];
            if (rule instanceof CSSStyleRule && note instanceof CSSStyleRule && unsaid.has(rule) && rule.selectorText === note.selectorText) {
                const whole = readWhole(rule.style, note.style, this.recolour);
                if (whole !== undefined) {
                    this.ledger.putWhole(rule.style, whole);
                    whole.shorthands
                        .filter(({ property }) => property === `background`)
                        .forEach(({ was, priority }) => this.ledger.put(rule.style, { property: WAS, value: was, priority }));
                }
            }
            if (rule instanceof CSSGroupingRule || rule instanceof CSSStyleRule) {
                if (note instanceof CSSGroupingRule || note instanceof CSSStyleRule) {
                    this.together(rule.cssRules, note.cssRules, unsaid);
                }
            }
        });
    }

    private rulesOf(sheet: CSSStyleSheet): CSSRuleList | undefined {
        try {
            return sheet.cssRules;
        } catch {
            // allow(silent-catch): another site's stylesheet, or one still on its way; the page is told of the first.
            if (!this.unread.has(sheet)) {
                this.unread.add(sheet);
                this.outside.closed(sheet);
            }
            return undefined;
        }
    }

    private rules(rules: CSSRuleList): void {
        for (const rule of rules) {
            if (this.seen.has(rule)) {
                continue;
            }
            this.seen.add(rule);
            if (rule instanceof CSSImportRule) {
                if (rule.styleSheet !== null) {
                    this.sheet(rule.styleSheet);
                }
                continue;
            }
            if (forPrint(rule)) {
                continue;
            }
            if (`style` in rule && rule.style instanceof CSSStyleDeclaration && !(rule instanceof CSSFontFaceRule)) {
                this.style(rule, rule.style);
            }
            if (`cssRules` in rule && rule.cssRules instanceof CSSRuleList) {
                this.rules(rule.cssRules);
            }
        }
    }

    private style(rule: CSSRule, style: CSSStyleDeclaration): void {
        const { changes, variables, unsaid, draws } = read(style, this.recolour);
        if (unsaid) {
            this.unsaid.add(rule);
        }
        if (draws !== undefined && rule instanceof CSSStyleRule) {
            this.outside.draws(draws, rule.selectorText);
        }
        const was = wasOf(style);
        if (was !== undefined) {
            if (rule instanceof CSSStyleRule && isDarkGround(was.value, this.recolour)) {
                this.outside.draws(`dark`, rule.selectorText);
            }
            this.ledger.put(style, was);
        }
        // Set before they are used, so that a rule that does both finds them.
        variables.forEach(({ property, value, priority }) => this.variables.set(property, { style, value, priority }));
        changes.forEach((change) => this.ledger.put(style, change));
    }
}
