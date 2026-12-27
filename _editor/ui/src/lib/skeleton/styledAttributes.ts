// WHICH ATTRIBUTES A STYLESHEET SELECTS ON. A look keeps an element's classes, but a rule can hang on an attribute as well
// (a list row's title is a line taller under `[data-row-title]`, an open row's chevron turns under `[aria-expanded]`), and
// a ghost without it lays out as something the page never drew. An attribute can also hold a reader's words (a path, a
// name), and a look keeps none. So what is kept is what the page's own stylesheets already say: a name one of them
// tests, and a value only when a rule tests for that very value. Read from the sheets themselves rather than from a list
// here, which every new rule would have to be added to.

export interface StyledAttributes {
    /** Attribute names the sheets test, each with the values they test it for (none where only its presence is tested). */
    readonly tested: ReadonlyMap<string, ReadonlySet<string>>;
    /** Names whose words a sheet draws itself (`content: attr(data-label)`): what they said is dropped, their room is not. */
    readonly quoted: ReadonlySet<string>;
}

interface Reading {
    readonly tested: Map<string, Set<string>>;
    readonly quoted: Set<string>;
}

// Meaning, not looks, or nothing a ghost may carry: a ghost is hidden from assistive technology and takes no input.
const REFUSED = new Set([`aria-hidden`, `aria-label`, `data-skeleton-snapshot`]);
const KEPT_PLAIN = new Set([`dir`]);

// `[name]` and `[name="value"]` in a selector; a backslash before the bracket is a utility's own name (`.data-\[on\]\:…`).
// A test for part of a value (`^=`, `*=`) names no value to keep.
const TEST = /(?<!\\)\[\s*([\w-]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\]\s"']+))\s*(?:[is]\s*)?)?\]/g;

const QUOTE = /\battr\(\s*([\w-]+)/g;
const GENERATED = /::?(?:before|after)\b/;

const readSelector = (selector: string, into: Reading[`tested`]): void => {
    if (!selector.includes(`[`)) {
        return;
    }
    for (const [, name = ``, ...values] of selector.matchAll(TEST)) {
        if (REFUSED.has(name) || !(name.startsWith(`data-`) || name.startsWith(`aria-`) || KEPT_PLAIN.has(name))) {
            continue;
        }
        const known = into.get(name) ?? new Set();
        const value = values.find((entry) => entry !== undefined);
        if (value !== undefined) {
            known.add(value);
        }
        into.set(name, known);
    }
};

// A breath between rules, for a reading taken in slices.
function* readRules(rules: CSSRuleList, into: Reading): Generator<void, void> {
    for (const rule of rules) {
        yield;
        if (`selectorText` in rule && typeof rule.selectorText === `string`) {
            readSelector(rule.selectorText, into.tested);
        }
        // The whole rule is read, not its `content`: a utility quotes through a variable (`--tw-content: attr(data-label)`).
        if (`selectorText` in rule && GENERATED.test(String(rule.selectorText))) {
            for (const [, name = ``] of rule.cssText.matchAll(QUOTE)) {
                into.quoted.add(name);
            }
        }
        // A media, layer or support block, or a rule with others nested in it.
        if (`cssRules` in rule && rule.cssRules instanceof CSSRuleList && rule.cssRules.length > 0) {
            yield* readRules(rule.cssRules, into);
        }
    }
}

// Each sheet is read once, and again only when rules were added to it; the union is made again only when a sheet was.
interface SheetReading {
    readonly rules: number;
    readonly names: Reading;
    /** What is left of it to read; undefined once it is whole. */
    rest: Generator<void, void> | undefined;
}
const read = new WeakMap<CSSStyleSheet, SheetReading>();
let union: { readonly key: readonly StyledAttributes[]; readonly names: StyledAttributes } | undefined;

const readingOf = (sheet: CSSStyleSheet): SheetReading | undefined => {
    try {
        const rules = sheet.cssRules;
        const known = read.get(sheet);
        if (known !== undefined && known.rules === rules.length) {
            return known;
        }
        const names: Reading = { tested: new Map(), quoted: new Set() };
        const reading: SheetReading = { rules: rules.length, names, rest: readRules(rules, names) };
        read.set(sheet, reading);
        return reading;
    } catch {
        // another origin's sheet cannot be read, and none of the app's own rules are in one.
        return undefined;
    }
};

// Reads on until the sheet is whole or `until` says to stop; whether it is whole.
const readOn = (reading: SheetReading, until: () => boolean): boolean => {
    while (reading.rest !== undefined) {
        if (until()) {
            return false;
        }
        if (reading.rest.next().done === true) {
            reading.rest = undefined;
        }
    }
    return true;
};

// An installed extension's classes are in a sheet the app makes rather than one it was sent, and with them its own.
const sheets = (): CSSStyleSheet[] => [...document.styleSheets, ...(`adoptedStyleSheets` in document ? document.adoptedStyleSheets : [])];

const readings = (): SheetReading[] =>
    sheets()
        .map(readingOf)
        .filter((reading) => reading !== undefined);

// THE FIRST READING IS THOUSANDS OF RULES. In one go it was the longest thing a screen did after it was drawn (190-230ms
// on a slow phone, on the first press that landed there), and outside the budget the walk after it keeps. So whoever can
// wait reads it a slice at a time.
/** Reads what of the page's stylesheets is not read yet, for `budgetMs` at the most; whether that was all of it. */
export const readStyledAttributes = (budgetMs: number): boolean => {
    const end = performance.now() + budgetMs;
    const until = (): boolean => performance.now() >= end;
    return readings().every((reading) => readOn(reading, until));
};

/** What the page's stylesheets test for and quote now. Cheap once read (`readStyledAttributes`), else it reads the rest here. */
export const styledAttributes = (): StyledAttributes => {
    const key = readings().map((reading) => {
        readOn(reading, () => false);
        return reading.names;
    });
    if (union !== undefined && union.key.length === key.length && union.key.every((names, index) => names === key[index])) {
        return union.names;
    }
    const tested = new Map<string, Set<string>>();
    for (const sheet of key) {
        for (const [name, values] of sheet.tested) {
            tested.set(name, new Set([...(tested.get(name) ?? []), ...values]));
        }
    }
    const names: StyledAttributes = { tested, quoted: new Set(key.flatMap(({ quoted }) => [...quoted])) };
    union = { key, names };
    return names;
};
