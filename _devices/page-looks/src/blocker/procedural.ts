// RULES NO SELECTOR CAN SAY: "the box three above the words Sponsored". A list writes one as steps, each taking the elements
// the last found to others (`:has-text`, `:upward`, `:xpath` …), and may say what becomes of those left instead of hiding
// them. The app hands each over as the filter engine reads it (`adblock`'s ProceduralOrActionFilter).

export interface Step {
    readonly type: string;
    readonly arg: string;
}

export interface Rule {
    readonly selector: readonly Step[];
    readonly action?: { readonly type: string; readonly arg?: string };
}

/** What a rule's words mean: a text anywhere, or `/a pattern/`. */
const finder = (words: string): ((text: string) => boolean) => {
    const pattern = /^\/(.+)\/([imsu]*)$/s.exec(words);
    if (pattern?.[1] !== undefined) {
        try {
            const made = new RegExp(pattern[1], pattern[2]);
            return (text) => made.test(text);
        } catch {
            // allow(silent-catch): not a pattern this engine reads: taken as the text it is.
        }
    }
    return (text) => text.includes(words);
};

/** A step made ready once: what it takes one element to. Undefined where this engine cannot read it. */
type Taken = (from: ParentNode) => Iterable<Element>;

const only =
    (is: (one: Element) => boolean): Taken =>
    (from) =>
        from instanceof Element && is(from) ? [from] : [];

const ofStyle = (words: string, pseudo?: string): Taken | undefined => {
    const [, property, value] = /^([\w-]+)\s*:\s*(.+)$/s.exec(words) ?? [];
    if (property === undefined || value === undefined) {
        return undefined;
    }
    const found = /^\/.+\/[imsu]*$/s.test(value) ? finder(value) : (text: string) => text === value;
    return only((one) => found(getComputedStyle(one, pseudo).getPropertyValue(property)));
};

const attribute = (words: string): Taken => {
    const parts = /^(?:"([^"]*)"|([^=]*))(?:=(?:"([^"]*)"|(.*)))?$/s.exec(words.trim()) ?? [];
    const text = (at: number): string | undefined => parts[at] ?? parts[at + 1];
    const names = /^\/.+\/$/.test(text(1) ?? ``) ? finder(text(1) ?? ``) : (name: string) => name === text(1);
    const value = text(3);
    const values = value === undefined ? () => true : /^\/.+\/$/.test(value) ? finder(value) : (given: string) => given === value;
    return only((one) => [...one.attributes].some(({ name, value: given }) => names(name) && values(given)));
};

const xpath = (words: string): Taken | undefined => {
    try {
        const made = document.createExpression(words);
        return (from) => {
            const found = made.evaluate(from, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE);
            return Array.from({ length: found.snapshotLength }, (_, at) => found.snapshotItem(at)).filter((node) => node instanceof Element);
        };
    } catch {
        // allow(silent-catch): not a path this engine reads: the rule is left out.
        return undefined;
    }
};

const upward = (words: string): Taken => {
    const count = /^\d+$/.test(words.trim()) ? Number(words) : undefined;
    return (from) => {
        let up = from instanceof Element ? from.parentElement : null;
        if (count === undefined) {
            up = up?.closest(words) ?? null;
        }
        for (let left = (count ?? 1) - 1; left > 0 && up !== null; left -= 1) {
            up = up.parentElement;
        }
        return up === null ? [] : [up];
    };
};

const selected = (words: string, isFirst: boolean): Taken | undefined => {
    // After another step a selector goes on from what was found: `:has-text(x) > .y`, or `.y` on the element itself.
    const on = isFirst ? words : /^\s*[>+~]/.test(words) ? `:scope ${words}` : /^\s/.test(words) ? `:scope${words}` : undefined;
    try {
        document.querySelector(on ?? words);
    } catch {
        // allow(silent-catch): not a selector this engine reads: the rule is left out.
        return undefined;
    }
    if (on === undefined) {
        return only((one) => one.matches(words));
    }
    // A sibling is looked for from the parent: `querySelectorAll` stays under its element.
    return (from) =>
        /^\s*[+~]/.test(words) && from instanceof Element && from.parentElement !== null ? siblings(from, words) : from.querySelectorAll(on);
};

/** By its place among its parent's children: a mark on it would be there for the page to see. */
const siblings = (from: Element, words: string): Element[] => {
    const around = from.parentElement;
    const at = around === null ? -1 : [...around.children].indexOf(from);
    return at < 0 ? [] : [...(around?.querySelectorAll(`:scope > :nth-child(${at + 1})${words}`) ?? [])];
};

const taken = ({ type, arg }: Step, at: number): Taken | undefined => {
    switch (type) {
        case `css-selector`:
            return selected(arg, at === 0);
        case `has-text`: {
            const found = finder(arg);
            return only((one) => found(one.textContent ?? ``));
        }
        case `min-text-length`:
            return only((one) => (one.textContent ?? ``).length >= Number(arg));
        case `matches-attr`:
            return attribute(arg);
        case `matches-css`:
            return ofStyle(arg);
        case `matches-css-before`:
            return ofStyle(arg, `::before`);
        case `matches-css-after`:
            return ofStyle(arg, `::after`);
        case `matches-path`: {
            const found = finder(arg);
            return (from) => (found(location.pathname + location.search) ? (from instanceof Element ? [from] : [document.documentElement]) : []);
        }
        case `upward`:
            return upward(arg);
        case `xpath`:
            return xpath(arg);
        default:
            return undefined;
    }
};

/** The elements `rule` means now, by a function made once; undefined where a step of it is none known here. */
export const reader = (rule: Rule): (() => Set<Element>) | undefined => {
    const steps: Taken[] = [];
    for (const [at, step] of rule.selector.entries()) {
        const made = taken(step, at);
        if (made === undefined) {
            return undefined;
        }
        steps.push(made);
    }
    // A rule that begins with its path goes on from the whole page.
    const isPath = rule.selector[0]?.type === `matches-path`;
    return () => {
        let found = new Set<ParentNode>([document]);
        for (const [at, step] of steps.entries()) {
            const next = new Set<ParentNode>();
            for (const one of found) {
                for (const to of step(one)) {
                    next.add(to);
                }
            }
            if (next.size === 0) {
                return new Set();
            }
            found = isPath && at === 0 ? new Set([document]) : next;
        }
        return new Set([...found].filter((one) => one instanceof Element));
    };
};
