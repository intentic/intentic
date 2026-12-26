import { oneLine } from "@intentic/base/one-line";

// WHAT AN ELEMENT IS CALLED, and which element a name means: read here the way a screen reader reads it, for the agent
// tools (agentControlTools.ts) and for whatever drives the page from outside through agentPage.ts. An element that
// answers to no name here has none for a person using a screen reader either.

// How far up from a control its name is looked for in a row's title: a row's control sits a few wrappers deep.
const ROW_TITLE_DEPTH = 8;

export const spaced = (text: string | null | undefined): string => (text ?? ``).replace(/\s+/gu, ` `).trim();

/** Case, accents and spacing folded away, so "theme" finds "Theme" and "cafe" finds "Café". */
export const folded = (text: string): string =>
    spaced(text)
        .normalize(`NFD`)
        .replace(/\p{Mn}/gu, ``)
        .toLowerCase();

export const labelledByText = (element: Element): string => {
    const ids = element.getAttribute(`aria-labelledby`)?.split(/\s+/u) ?? [];
    return spaced(ids.map((id) => element.ownerDocument.getElementById(id)?.textContent ?? ``).join(` `));
};

const labelsText = (element: Element): string =>
    `labels` in element && element.labels instanceof NodeList ? spaced(Array.from(element.labels, (label) => label.textContent).join(` `)) : ``;

// A control drawn in a <Row>'s trailing cluster is named by that row's title, the one `[data-row-title]` in the nearest
// wrapper holding any; a wrapper holding several is a group of rows, and naming by it would be a guess.
const rowTitleText = (element: Element): string => {
    let at: Element | null = element;
    for (let depth = 0; at !== null && depth < ROW_TITLE_DEPTH; depth += 1, at = at.parentElement) {
        const titles = at.querySelectorAll(`[data-row-title]`);
        if (titles.length > 1) {
            return ``;
        }
        const [title] = titles;
        if (title !== undefined) {
            return spaced(title.textContent);
        }
    }
    return ``;
};

/** The name an element is given by its attributes, its label or its row, before any text of its own. */
export const givenName = (element: Element): string => {
    for (const name of [spaced(element.getAttribute(`aria-label`)), labelledByText(element), labelsText(element), rowTitleText(element)]) {
        if (name !== ``) {
            return name;
        }
    }
    return ``;
};

/** Drawn, and not behind an open dialog or in a hidden branch. */
export const onScreen = (element: Element | undefined): boolean =>
    element !== undefined && element.isConnected && element.getClientRects().length > 0 && element.closest(`[inert], [aria-hidden="true"]`) === null;

/** Whether `name` holds `wanted` as whole words; both folded. */
export const holdsWords = (name: string, wanted: string): boolean =>
    new RegExp(`(^|[^\\p{L}\\p{N}])${wanted.replace(/[.*+?^${}()|[\]\\]/gu, `\\$&`)}($|[^\\p{L}\\p{N}])`, `u`).test(name);

// ---- which element a name means ------------------------------------------------------------------------------------

const PRESSED = `button, a[href], summary, label, select, input, textarea, [contenteditable="true"], [role="button"], [role="link"], [role="tab"], [role="option"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="switch"], [role="checkbox"], [role="radio"], [role="combobox"], [role="treeitem"], [role="row"], [role="slider"]`;
const TYPED = `input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="file"], [type="hidden"]), textarea, [contenteditable="true"], [role="textbox"], [role="searchbox"]`;
const REGIONS = `[role="dialog"], [role="alertdialog"], dialog, main, nav, aside, section, article, form, [role="region"], [role="menu"], [role="listbox"], [role="group"], [role="tabpanel"]`;
const HEADINGS = `h1, h2, h3, h4, h5, h6, [role="heading"]`;

/** What a name is asked for: something to press or point at, a field to type in, or a part of the page to look at. */
export type Sought = `press` | `field` | `region`;

// A press reads the element's own words first ("Save changes"), a field its label, then what it says while empty.
const pressName = (element: Element): readonly string[] => {
    const own = spaced(element instanceof HTMLElement ? element.innerText : element.textContent);
    return [
        spaced(element.getAttribute(`aria-label`)),
        labelledByText(element),
        own,
        spaced(element.getAttribute(`title`)),
        givenName(element),
        spaced(element.getAttribute(`placeholder`)),
    ];
};
const fieldName = (element: Element): readonly string[] => [
    givenName(element),
    spaced(element.getAttribute(`placeholder`)),
    spaced(element.getAttribute(`title`)),
    spaced(element.getAttribute(`name`)),
];

// A region by its own name, else by the first heading in it that belongs to no region nested inside.
const regionName = (element: Element): readonly string[] => {
    const heading = [...element.querySelectorAll(HEADINGS)].find((each) => each.closest(REGIONS) === element);
    return [spaced(element.getAttribute(`aria-label`)), labelledByText(element), spaced(heading?.textContent)];
};

const KINDS = {
    press: { selector: PRESSED, names: pressName },
    field: { selector: TYPED, names: fieldName },
    region: { selector: REGIONS, names: regionName },
} as const satisfies Record<Sought, { readonly selector: string; readonly names: (element: Element) => readonly string[] }>;

const SHOWN_NAMES = 14;
const NAME_LENGTH = 60;
const short = (name: string): string => oneLine(name, NAME_LENGTH);

// The layer on top: the last open dialog, menu or list, which is what a press reaches first.
const topLayer = (): Element | undefined =>
    [...document.querySelectorAll(`[role="dialog"], [role="alertdialog"], dialog[open], [role="menu"], [role="listbox"]`)].findLast(onScreen);

// The smallest drawn element whose own words are exactly these, for what is drawn as plain text but can be pointed at.
const byWords = (wanted: string): Element[] =>
    [...document.querySelectorAll(`body *`)].filter(
        (element) =>
            onScreen(element) &&
            folded(element.textContent ?? ``) === wanted &&
            ![...element.children].some((child) => folded(child.textContent ?? ``) === wanted),
    );

const SELECTOR = /^(css=|[.#[]|(main|aside|nav|section|dialog|header|footer|form)\b[\s>.[:#]?)/u;

const nested = (found: readonly Element[]): Element[] =>
    found.filter((element) => !found.some((other) => other !== element && element.contains(other)));

/**
 * The one element `asked` names among those drawn now: its whole name first, then whole words inside a longer one, in
 * the open dialog or menu before the page behind it. `asked` may be a CSS selector, and may end in `#2` for the second of
 * several. Throws with the names there are when none answers, or with the count when several do.
 */
export const elementNamed = (asked: string, sought: Sought): Element => {
    const numbered = /^(.*\S)\s+#(\d+)$/u.exec(asked);
    const words = numbered?.[1] ?? asked;
    const nth = numbered === null ? undefined : Number(numbered[2]);
    const pick = (found: readonly Element[]): Element | undefined => {
        // Regions of one name sit in each other, the outermost first; of controls it is the innermost that is meant.
        const own = sought !== `region` ? nested(found) : nth === undefined ? found.slice(0, 1) : found;
        const chosen = nth === undefined ? own[0] : own[nth - 1];
        if (nth === undefined && own.length > 1) {
            const top = topLayer();
            const onTop = top === undefined ? [] : own.filter((element) => top.contains(element));
            if (onTop.length === 1) {
                return onTop[0];
            }
            throw new Error(
                `"${asked}" names ${String(own.length)} things on screen: ${own
                    .slice(0, 6)
                    .map((element, index) => `#${String(index + 1)} ${whereabouts(element)}`)
                    .join(`, `)}. Add #1, #2, … to the name`,
            );
        }
        if (chosen === undefined && own.length > 0) {
            throw new Error(`"${words}" names ${String(own.length)} on screen, so there is no #${String(nth)}`);
        }
        return chosen;
    };
    if (SELECTOR.test(words)) {
        const chosen = pick([...document.querySelectorAll(words.replace(/^css=/u, ``))].filter(onScreen));
        if (chosen === undefined) {
            throw new Error(`nothing on screen matches ${words}`);
        }
        return chosen;
    }
    const wanted = folded(words);
    const { selector, names } = KINDS[sought];
    const drawn = [...document.querySelectorAll(selector)]
        .filter(onScreen)
        .map((element) => ({ element, names: names(element).filter((name) => name !== ``) }));
    const whole = drawn.filter((each) => each.names.some((name) => folded(name) === wanted));
    const holding = whole.length > 0 ? whole : drawn.filter((each) => each.names.some((name) => holdsWords(folded(name), wanted)));
    const chosen = pick(holding.map((each) => each.element)) ?? (sought === `field` ? undefined : pick(byWords(wanted)));
    if (chosen === undefined) {
        const seen = [...new Set(drawn.map((each) => short(each.names[0] ?? ``)).filter((name) => name !== ``))];
        const near = seen.filter((name) => wanted.split(` `).some((word) => word.length > 2 && folded(name).includes(word)));
        const listed = (near.length > 0 ? near : seen).slice(0, SHOWN_NAMES);
        throw new Error(
            `nothing on screen is named "${asked}"${listed.length > 0 ? `; there is: ${listed.map((name) => `"${name}"`).join(`, `)}` : ``}`,
        );
    }
    // A region named by a heading's words is the box that heading is in.
    return sought === `region` && !chosen.matches(REGIONS) ? (chosen.closest(REGIONS) ?? chosen) : chosen;
};

/** An element in a few words, for a person or an agent to find it by: its tag and what it says, else where it is. */
export const whereabouts = (element: Element): string => {
    const own = pressName(element).find((name) => name !== ``) ?? ``;
    const tag = element.getAttribute(`role`) ?? element.tagName.toLowerCase();
    if (own !== ``) {
        return `${tag} "${short(own)}"`;
    }
    const home = element.parentElement?.closest(`[aria-label], [data-row-title], ${REGIONS}`);
    const around = home === null || home === undefined ? `` : (regionName(home).find((name) => name !== ``) ?? home.tagName.toLowerCase());
    return around === `` ? tag : `${tag} in ${short(around)}`;
};
