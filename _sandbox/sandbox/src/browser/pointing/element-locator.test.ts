import { ariaRole, foldText, locatorFor, selectorFor, type PathStep } from "./element-locator.js";

// The names an agent gets for what the person pointed at. A wrong selector is one that matches another element, or
// none, and reads fine in the chat; so each rule is pinned on the exact string it yields.

const step = (tag: string, over: Partial<PathStep> = {}): PathStep => ({ tag, classes: [], attributes: {}, nth: 1, ofType: 1, ...over });

// A document's answers, by selector: what the page would count. Anything not listed matches several elements.
const counting =
    (unique: readonly string[], none: readonly string[] = []) =>
    (selector: string): number =>
        unique.includes(selector) ? 1 : none.includes(selector) ? 0 : 3;

const HTML = step(`html`);
const BODY = step(`body`);

describe(`selectorFor`, () => {
    it(`names the element by its test id before anything else it has`, () => {
        const button = step(`button`, { id: `save`, classes: [`primary`], attributes: { "data-testid": `save-button` } });
        expect(selectorFor([HTML, BODY, button], counting([`[data-testid="save-button"]`, `#save`, `button.primary`]))).toBe(`[data-testid="save-button"]`);
    });

    it(`takes a stable id, and passes over one a framework generated`, () => {
        expect(selectorFor([HTML, BODY, step(`input`, { id: `email` })], counting([`#email`]))).toBe(`#email`);
        // React's useId, and a counter: either changes on the next render or build.
        const generated = step(`input`, { id: `:r3:`, attributes: { name: `email` } });
        expect(selectorFor([HTML, BODY, generated], counting([`#\\:r3\\:`, `input[name="email"]`]))).toBe(`input[name="email"]`);
        const counted = step(`div`, { id: `item-48213`, classes: [`card`] });
        expect(selectorFor([HTML, BODY, counted], counting([`#item-48213`, `div.card`]))).toBe(`div.card`);
    });

    it(`escapes what CSS would read as something else`, () => {
        expect(selectorFor([HTML, BODY, step(`a`, { id: `1st` })], counting([`#\\31 st`]))).toBe(`#\\31 st`);
        expect(selectorFor([HTML, BODY, step(`a`, { id: `a.b` })], counting([`#a\\.b`]))).toBe(`#a\\.b`);
        const quoted = step(`button`, { attributes: { "aria-label": `Say "hi"` } });
        expect(selectorFor([HTML, BODY, quoted], counting([`button[aria-label="Say \\"hi\\""]`]))).toBe(`button[aria-label="Say \\"hi\\""]`);
    });

    it(`leaves out classes that are hashes or utilities`, () => {
        const button = step(`button`, { classes: [`css-1x2y3z`, `hover:bg-red`, `col/2`, `cta`] });
        const seen: string[] = [];
        const count = (selector: string): number => {
            seen.push(selector);
            return selector === `button.cta` ? 1 : 3;
        };
        expect(selectorFor([HTML, BODY, button], count)).toBe(`button.cta`);
        expect(seen.some((selector) => selector.includes(`css-`) || selector.includes(`hover`) || selector.includes(`col`))).toBe(false);
    });

    it(`climbs to the nearest ancestor that names itself, then counts children down from it`, () => {
        const plans = step(`section`, { id: `plans` });
        const card = step(`div`, { classes: [`card`], nth: 2, ofType: 3 });
        const button = step(`button`);
        const path = [HTML, BODY, plans, card, button];
        expect(selectorFor(path, counting([`div.card > button`]))).toBe(`div.card > button`);
        expect(selectorFor(path, counting([`#plans > div:nth-of-type(2) > button`]))).toBe(`#plans > div:nth-of-type(2) > button`);
    });

    it(`falls back to the whole chain from the top, which matches one element by construction`, () => {
        const path = [HTML, step(`body`), step(`div`, { nth: 2, ofType: 2 }), step(`span`, { nth: 3, ofType: 4 })];
        expect(selectorFor(path, () => 5)).toBe(`html > body > div:nth-of-type(2) > span:nth-of-type(3)`);
    });

    it(`reads a selector the page cannot parse as not naming the element`, () => {
        const throwing = (selector: string): number => {
            if (selector.startsWith(`#`)) {
                throw new Error(`SyntaxError`);
            }
            return selector === `a.more` ? 1 : 2;
        };
        expect(selectorFor([HTML, BODY, step(`a`, { id: `x`, classes: [`more`] })], throwing)).toBe(`a.more`);
    });

    it(`says nothing for an empty path`, () => {
        expect(selectorFor([], () => 1)).toBe(``);
    });
});

describe(`locatorFor`, () => {
    const CSS = `#plans > button`;

    it(`prefers a test id, then the role and its name`, () => {
        expect(locatorFor({ testId: `buy`, role: `button`, name: `Buy` }, CSS)).toBe(`getByTestId('buy')`);
        expect(locatorFor({ role: `button`, name: `Buy now` }, CSS)).toBe(`getByRole('button', { name: 'Buy now' })`);
        expect(locatorFor({ role: `image`, name: `Logo` }, CSS)).toBe(`getByRole('img', { name: 'Logo' })`);
    });

    it(`finds a landmark by its role alone, and nothing else that way`, () => {
        expect(locatorFor({ role: `main` }, CSS)).toBe(`getByRole('main')`);
        expect(locatorFor({ role: `button` }, CSS)).toBe(`locator('#plans > button')`);
    });

    it(`goes to a field's label, placeholder or an image's alt when the role says nothing`, () => {
        expect(locatorFor({ role: `generic`, label: `Email` }, CSS)).toBe(`getByLabel('Email')`);
        expect(locatorFor({ placeholder: `you@example.com` }, CSS)).toBe(`getByPlaceholder('you@example.com')`);
        expect(locatorFor({ alt: `Chart of sales` }, CSS)).toBe(`getByAltText('Chart of sales')`);
    });

    it(`uses the text, cut to its start when it is a paragraph, then the title`, () => {
        expect(locatorFor({ role: `StaticText`, text: `  Free   shipping \n over $50 ` }, CSS)).toBe(`getByText('Free shipping over $50')`);
        const long = `word `.repeat(40);
        expect(locatorFor({ text: long }, CSS)).toBe(`getByText('${long.slice(0, 60).trim()}')`);
        expect(locatorFor({ title: `Close` }, CSS)).toBe(`getByTitle('Close')`);
    });

    it(`writes a JavaScript literal that survives quotes and newlines`, () => {
        expect(locatorFor({ role: `link`, name: `Don't go` }, CSS)).toBe(`getByRole('link', { name: 'Don\\'t go' })`);
        expect(locatorFor({}, `a[title="x\\y"]`)).toBe(`locator('a[title="x\\\\y"]')`);
    });

    it(`falls back to the selector`, () => {
        expect(locatorFor({ role: `generic` }, CSS)).toBe(`locator('#plans > button')`);
    });
});

describe(`ariaRole and foldText`, () => {
    it(`keeps ARIA's roles and drops Chromium's own`, () => {
        expect(ariaRole(`button`)).toBe(`button`);
        expect(ariaRole(`image`)).toBe(`img`);
        expect(ariaRole(`StaticText`)).toBeUndefined();
        expect(ariaRole(`generic`)).toBeUndefined();
        expect(ariaRole(undefined)).toBeUndefined();
    });

    it(`folds whitespace and says nothing for blank text`, () => {
        expect(foldText(`  a \n\t b `)).toBe(`a b`);
        expect(foldText(` \n `)).toBeUndefined();
        expect(foldText(undefined)).toBeUndefined();
    });
});
