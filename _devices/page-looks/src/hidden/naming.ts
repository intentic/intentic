// HOW A THING ON A PAGE IS FOUND AGAIN the next time the page is there: by a selector that finds it alone now, and is made of
// what its site calls it rather than of what a build made up. An id or a class like `css-1q2w3e` is another word after the
// site's next release, and would find nothing, or something else.

/** Made up by a build, or counted: `css-1q2w3e`, `sc-bdVaJa`, `x1yztbdb`, `:r1a:`, `item-20481`. */
const MADE_UP =
    /^:|\d{3,}|[a-z]\d+[a-z]|^(?:css|sc|jss|jsx|emotion|styled|svelte|ember|radix|react-aria|headlessui|yui|gwt|ext-gen)[-_:]?\w*\d|^sc-[a-z]{5,}$/i;
/** What a build put on the end of a name: `Card_root__x3Kp2`. In `card__header` it is a word. */
const HASHED = /__(?=[\w-]*[A-Z\d])[\w-]{5,}$/;
/** Letters and digits thrown together, as nobody writes them: `a8-Fk2_4q`; and not `col-md-12`. */
const THROWN = /^(?=(?:\D*\d){2})(?=.*[a-z])[a-z0-9_-]{5,}$/i;
const WORDY = /^[a-z]+(?:[-_]+[a-z]+)*[-_]?\d{0,2}$/i;
/** Nobody writes a longer one, and what is looked at stays short whatever a page puts there. */
const MAX_NAME = 60;
export const isGiven = (name: string): boolean =>
    name.length > 1 && name.length <= MAX_NAME && !MADE_UP.test(name) && !HASHED.test(name) && (WORDY.test(name) || !THROWN.test(name));

/** What a site says of a thing for itself or for a screen reader, which outlives how it looks. */
const SAID = [`data-testid`, `data-test`, `data-qa`, `data-component`, `aria-label`, `name`, `title`, `role`] as const;
const MAX_CLASSES = 3;
const MAX_VALUE = 80;

const isAlone = (selector: string, one: Element): boolean => {
    const found = one.ownerDocument.querySelectorAll(selector);
    return found.length === 1 && found[0] === one;
};

const tagOf = (one: Element): string => CSS.escape(one.localName);

/** What `one` may be called by itself, the plainest first. */
const names = function* (one: Element): Generator<string> {
    if (isGiven(one.id)) {
        yield `#${CSS.escape(one.id)}`;
    }
    const tag = tagOf(one);
    const classes = [...one.classList].filter(isGiven).map((name) => `.${CSS.escape(name)}`);
    for (const name of classes) {
        yield `${tag}${name}`;
    }
    if (classes.length > 1) {
        yield `${tag}${classes.slice(0, MAX_CLASSES).join(``)}`;
    }
    for (const said of SAID) {
        const value = one.getAttribute(said);
        if (value !== null && value !== `` && value.length <= MAX_VALUE && !/\d{3,}/.test(value)) {
            yield `${tag}[${said}=${JSON.stringify(value)}]`;
        }
    }
    // A site may have one of them on a page: `header`, a component of its own.
    yield tag;
};

const nth = (one: Element): string => {
    const tag = tagOf(one);
    const alike = [...(one.parentElement?.children ?? [])].filter(({ localName }) => localName === one.localName);
    return alike.length < 2 ? tag : `${tag}:nth-of-type(${alike.indexOf(one) + 1})`;
};

/** A selector that finds `one` and nothing else on the page as it is; none where there is no such. Where it has no name of its
 *  own, its place under the nearest thing that has one. */
export const nameOf = (one: Element): string | undefined => {
    const steps: string[] = [];
    for (let at: Element | null = one; at !== null; at = at.parentElement) {
        const under = steps.length === 0 ? `` : ` > ${steps.join(` > `)}`;
        for (const name of names(at)) {
            const selector = `${name}${under}`;
            if (isAlone(name, at) && isAlone(selector, one)) {
                return selector;
            }
        }
        steps.unshift(nth(at));
    }
    return undefined;
};
