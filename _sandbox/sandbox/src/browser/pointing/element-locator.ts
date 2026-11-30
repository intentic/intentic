// How an element the person picked on the live picture is named for an agent: a CSS selector that matches it alone in
// its document, and a Playwright locator in the words a screen reader would use. Both are pure over what the page
// reported (element-inspect.ts), so their rules are tested without a browser.
//
// `selectorFor` also runs INSIDE the page, as source (element-inspect.ts inlines it into the function it calls there),
// since only the page can say how many elements a candidate matches. So it must stay self-contained: every helper it
// uses is declared inside it, and it reads nothing from this module.

// One element on the way from the top of its document (or shadow root) down to the one picked: its tag as the DOM
// spells it, the attributes worth naming it by, and its place among its siblings of the same tag.
export interface PathStep {
    readonly tag: string;
    readonly id?: string | undefined;
    readonly classes: readonly string[];
    // Only the attributes a selector may lean on: test ids, name, aria-label, type, role.
    readonly attributes: Readonly<Record<string, string>>;
    // 1-based, among the siblings with the same tag.
    readonly nth: number;
    // How many siblings share that tag, itself included.
    readonly ofType: number;
}

// The shortest selector that matches the last step alone, judged by `count` (how many elements a selector matches in
// the document; anything a selector cannot parse is not 1). The picked element's own name is tried first (a test id,
// a stable id, a name, an aria-label, its classes); failing that, a chain of children down from the nearest ancestor
// such a name makes unique; then one down from the nearest ancestor its tag or place makes unique; and failing even
// that, the full chain from the top, unique by construction.
export const selectorFor = (path: readonly PathStep[], count: (selector: string) => number): string => {
    // CSS.escape's rules, since this also runs where `CSS` is not (the daemon's own tests): a leading digit (after an
    // optional dash) and a control character go as code points, a lone dash and any other ASCII punctuation behind a
    // backslash.
    const ident = (value: string): string =>
        value === `-`
            ? `\\-`
            : value.replace(/^-?\d|[\0-\x1f\x7f]|[^\w\u0080-\uFFFF-]/gu, (match: string) => {
                  if (/\d$/u.test(match)) {
                      return `${match.length === 2 ? `-` : ``}\\3${match.at(-1) ?? ``} `;
                  }
                  const code = match.charCodeAt(0);
                  return code < 32 || code === 127 ? `\\${code.toString(16)} ` : `\\${match}`;
              });
    const quoted = (value: string): string => `"${value.replace(/\\/gu, `\\\\`).replace(/"/gu, `\\"`).replace(/\n/gu, `\\a `)}"`;
    // A framework's generated id or class (React's `:r1:`, a counter, a hash) changes on the next build or render.
    const stableId = (id: string): boolean => id.length > 0 && id.length <= 64 && !/\d{3,}|:|^[0-9a-f-]{12,}$/iu.test(id);
    const stableClass = (name: string): boolean =>
        /^[A-Za-z][\w-]{0,40}$/u.test(name) && !/\d{3,}/u.test(name) && !/^(css|sc|jsx|emotion|svelte|ng-)-?/iu.test(name);
    const TEST_IDS = [`data-testid`, `data-test-id`, `data-test`, `data-qa`, `data-cy`];
    const unique = (selector: string): boolean => {
        try {
            return count(selector) === 1;
            // allow(silent-catch): a candidate the page cannot parse names nothing, so the next one is tried.
        } catch {
            return false;
        }
    };
    // A test id, then a stable id: what names a step by itself, the surest first.
    const named = (step: PathStep): string[] => [
        ...TEST_IDS.flatMap((name) => {
            const value = step.attributes[name];
            return value === undefined || value === `` ? [] : [`[${name}=${quoted(value)}]`];
        }),
        ...(step.id !== undefined && stableId(step.id) ? [`#${ident(step.id)}`] : []),
    ];
    // Then its tag with a name, an aria-label, its classes or its type; its tag alone last.
    const described = (step: PathStep): string[] => {
        const tag = ident(step.tag);
        const attribute = (name: string, max = 80): string[] => {
            const value = step.attributes[name];
            return value === undefined || value === `` || value.length > max ? [] : [`${tag}[${name}=${quoted(value)}]`];
        };
        const classes = step.classes.filter(stableClass).slice(0, 3).map((name) => `.${ident(name)}`);
        return [
            ...attribute(`name`),
            ...attribute(`aria-label`),
            ...classes.map((one) => `${tag}${one}`),
            ...(classes.length > 1 ? [`${tag}${classes.join(``)}`] : []),
            ...attribute(`type`),
            tag,
        ];
    };
    const anchors = (step: PathStep): string[] => [...named(step), ...described(step)];
    // Where a step is among its siblings: what makes a chain of children name exactly one element under its top.
    const place = (step: PathStep): string => (step.ofType > 1 ? `${ident(step.tag)}:nth-of-type(${step.nth})` : ident(step.tag));
    const last = path.at(-1);
    if (last === undefined) {
        return ``;
    }
    for (const candidate of anchors(last)) {
        if (unique(candidate)) {
            return candidate;
        }
    }
    // A chain of children down from an ancestor, the ancestor named by `top`: first by what names it, so the chain hangs
    // off something a page keeps; only then by its bare tag or its place, so a positional chain is the last resort.
    const climb = (top: (step: PathStep) => readonly string[]): string | undefined => {
        for (let at = path.length - 2; at >= 0; at -= 1) {
            const step = path[at];
            const below = path.slice(at + 1).map(place).join(` > `);
            const found = step === undefined ? undefined : top(step).find((anchor) => unique(`${anchor} > ${below}`));
            if (found !== undefined) {
                return `${found} > ${below}`;
            }
        }
        return undefined;
    };
    const bare = (step: PathStep): string[] => [ident(step.tag), place(step)];
    return climb((step) => anchors(step).filter((anchor) => anchor !== ident(step.tag))) ?? climb(bare) ?? path.map(place).join(` > `);
};

// What the page and its accessibility tree say about the element, for the locator: Chromium's role and accessible
// name, its own visible text, and the attributes Playwright's other locators read.
export interface LocatorFacts {
    readonly role?: string | undefined;
    readonly name?: string | undefined;
    readonly text?: string | undefined;
    readonly label?: string | undefined;
    readonly placeholder?: string | undefined;
    readonly testId?: string | undefined;
    readonly alt?: string | undefined;
    readonly title?: string | undefined;
}

// The ARIA roles getByRole takes, less the ones that name nothing (generic, none, presentation): Chromium's own
// internal roles (StaticText, RootWebArea, LabelText) are not among them, and `image` is ARIA's `img`.
const ROLES: ReadonlySet<string> = new Set(
    (
        `alert alertdialog application article banner blockquote button caption cell checkbox code columnheader combobox ` +
        `complementary contentinfo definition deletion dialog document emphasis feed figure form grid gridcell group heading ` +
        `img insertion link list listbox listitem log main marquee math meter menu menubar menuitem menuitemcheckbox ` +
        `menuitemradio navigation note option paragraph progressbar radio radiogroup region row rowgroup rowheader ` +
        `scrollbar search searchbox separator slider spinbutton status strong subscript superscript switch tab table ` +
        `tablist tabpanel term textbox time timer toolbar tooltip tree treegrid treeitem`
    ).split(` `),
);
// Roles a page has once, which getByRole finds without a name.
const LANDMARKS: ReadonlySet<string> = new Set([`banner`, `main`, `contentinfo`, `navigation`, `search`, `complementary`]);

// A name past this is a paragraph, not a name; getByText matches a part, so a long text is cut to its start.
const NAME_MAX = 80;
const TEXT_CUT = 60;

// Chromium's role as an ARIA role getByRole takes, or undefined for one that names nothing.
export const ariaRole = (role: string | undefined): string | undefined => {
    const aria = role === `image` ? `img` : role;
    return aria !== undefined && ROLES.has(aria) ? aria : undefined;
};

// Whitespace folded to single spaces, ends trimmed: what a person reads and what Playwright's text matching compares.
export const foldText = (text: string | undefined): string | undefined => {
    const folded = text?.replace(/\s+/gu, ` `).trim();
    return folded === undefined || folded === `` ? undefined : folded;
};

// A JavaScript string literal in single quotes, as Playwright's own codegen writes them.
const literal = (value: string): string => `'${value.replace(/\\/gu, `\\\\`).replace(/'/gu, `\\'`).replace(/\n/gu, `\\n`)}'`;

const short = (value: string | undefined): string | undefined => {
    const folded = foldText(value);
    return folded !== undefined && folded.length <= NAME_MAX ? folded : undefined;
};

// The locator an agent's Playwright would find the element by, in the order Playwright's codegen prefers: a test id,
// the role and its name, a form field's label, its placeholder, an image's alt text, its text, its title, and failing
// all of those, the CSS selector.
export const locatorFor = (facts: LocatorFacts, selector: string): string => {
    const testId = short(facts.testId);
    if (testId !== undefined) {
        return `getByTestId(${literal(testId)})`;
    }
    const role = ariaRole(facts.role);
    const name = short(facts.name);
    if (role !== undefined && name !== undefined) {
        return `getByRole(${literal(role)}, { name: ${literal(name)} })`;
    }
    if (role !== undefined && LANDMARKS.has(role)) {
        return `getByRole(${literal(role)})`;
    }
    for (const [method, value] of [
        [`getByLabel`, facts.label],
        [`getByPlaceholder`, facts.placeholder],
        [`getByAltText`, facts.alt],
    ] as const) {
        const said = short(value);
        if (said !== undefined) {
            return `${method}(${literal(said)})`;
        }
    }
    const text = foldText(facts.text);
    if (text !== undefined) {
        return `getByText(${literal(text.length <= NAME_MAX ? text : text.slice(0, TEXT_CUT).trimEnd())})`;
    }
    const title = short(facts.title);
    if (title !== undefined) {
        return `getByTitle(${literal(title)})`;
    }
    return `locator(${literal(selector)})`;
};
