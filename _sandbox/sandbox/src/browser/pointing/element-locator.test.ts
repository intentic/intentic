import { locatorFor, selectorFor, type LocatorFacts, type PathStep } from "./element-locator.js";

// The names an agent gets for what the person pointed at. A wrong selector is one that matches another element, or
// none, and reads fine in the chat; so each rule is pinned on the exact string it yields.

const step = (tag: string, over: Partial<PathStep> = {}): PathStep => ({ tag, classes: [], attributes: {}, nth: 1, ofType: 1, ...over });

// A document's answers, by selector: what the page would count. Anything not listed matches several elements.
const counting =
    (unique: readonly string[]) =>
    (selector: string): number =>
        unique.includes(selector) ? 1 : 3;

const TOP = [step(`html`), step(`body`)];

test.each([
    [
        `a test id before anything else it has`,
        step(`button`, { id: `save`, classes: [`primary`], attributes: { "data-testid": `save-button` } }),
        [`[data-testid="save-button"]`, `#save`, `button.primary`],
        `[data-testid="save-button"]`,
    ],
    [`a stable id`, step(`input`, { id: `email` }), [`#email`], `#email`],
    // React's useId, and a counter: either changes on the next render or build.
    [`no id React generated`, step(`input`, { id: `:r3:`, attributes: { name: `email` } }), [`#\\:r3\\:`, `input[name="email"]`], `input[name="email"]`],
    [`no id with a counter`, step(`div`, { id: `item-48213`, classes: [`card`] }), [`#item-48213`, `div.card`], `div.card`],
    [`no class that is a hash or a utility`, step(`button`, { classes: [`css-1x2y3z`, `hover:bg-red`, `cta`] }), [`button.css-1x2y3z`, `button.hover\\:bg-red`, `button.cta`], `button.cta`],
    [`an id starting with a digit, escaped`, step(`a`, { id: `1st` }), [`#\\31 st`], `#\\31 st`],
    [`an id with a dot, escaped`, step(`a`, { id: `a.b` }), [`#a\\.b`], `#a\\.b`],
    [`a label with quotes, escaped`, step(`button`, { attributes: { "aria-label": `Say "hi"` } }), [`button[aria-label="Say \\"hi\\""]`], `button[aria-label="Say \\"hi\\""]`],
])(`selectorFor names an element by %s`, (_rule, element, unique, selector) => {
    expect(selectorFor([...TOP, element], counting(unique))).toBe(selector);
});

test(`selectorFor climbs to the nearest ancestor that names itself, else counts children down from the top`, () => {
    const path = [...TOP, step(`section`, { id: `plans` }), step(`div`, { classes: [`card`], nth: 2, ofType: 3 }), step(`button`)];
    expect(selectorFor(path, counting([`div.card > button`]))).toBe(`div.card > button`);
    expect(selectorFor(path, counting([`#plans > div:nth-of-type(2) > button`]))).toBe(`#plans > div:nth-of-type(2) > button`);
    // Nothing the page keeps names it: the whole chain matches one element by construction.
    expect(selectorFor(path, () => 5)).toBe(`html > body > section > div:nth-of-type(2) > button`);
});

test(`selectorFor reads a selector the page cannot parse as not naming the element`, () => {
    const throwing = (selector: string): number => {
        if (selector.startsWith(`#`)) {
            throw new Error(`SyntaxError`);
        }
        return selector === `a.more` ? 1 : 2;
    };
    expect(selectorFor([...TOP, step(`a`, { id: `x`, classes: [`more`] })], throwing)).toBe(`a.more`);
});

const LONG = `word `.repeat(40);
const locators: readonly (readonly [LocatorFacts, string])[] = [
    [{ testId: `buy`, role: `button`, name: `Buy` }, `getByTestId('buy')`],
    [{ role: `button`, name: `Buy now` }, `getByRole('button', { name: 'Buy now' })`],
    // Chromium's own role for ARIA's img.
    [{ role: `image`, name: `Logo` }, `getByRole('img', { name: 'Logo' })`],
    // A landmark is found by its role alone; a button is not.
    [{ role: `main` }, `getByRole('main')`],
    [{ role: `button` }, `locator('#plans > button')`],
    [{ role: `generic`, label: `Email` }, `getByLabel('Email')`],
    [{ placeholder: `you@example.com` }, `getByPlaceholder('you@example.com')`],
    [{ alt: `Chart of sales` }, `getByAltText('Chart of sales')`],
    [{ role: `StaticText`, text: `  Free   shipping \n over $50 ` }, `getByText('Free shipping over $50')`],
    [{ text: LONG }, `getByText('${LONG.slice(0, 60).trim()}')`],
    [{ title: `Close` }, `getByTitle('Close')`],
    [{ role: `link`, name: `Don't go` }, `getByRole('link', { name: 'Don\\'t go' })`],
];
test.each(locators)(`locatorFor writes what Playwright would find %j by`, (facts, locator) => {
    expect(locatorFor(facts, `#plans > button`)).toBe(locator);
});
