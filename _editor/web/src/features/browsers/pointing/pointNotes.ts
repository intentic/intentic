import type { InspectedElement } from "@intentic/sandbox-contract/browser-wire";
import type { Rect, Size } from "./pointGeometry";

// WHAT THE AGENT READS about what the person pointed at in the live browser: the person's own words first, then the page
// and, per pick, numbered as on the images that go with it, what an agent needs to find it again (its role and name,
// its text, a selector, a Playwright locator, its box in the page's CSS pixels). Markdown, since the chat renders the
// message it becomes.

interface PickBase {
    readonly url: string;
    readonly title: string;
    // The page's viewport in CSS px when it was picked: what the box is measured in.
    readonly viewport: Size;
    readonly note: string;
}

export interface ElementPick extends PickBase {
    readonly kind: `element`;
    readonly element: InspectedElement;
}

export interface RegionPick extends PickBase {
    readonly kind: `region`;
    // In the page's CSS px.
    readonly rect: Rect;
}

export type PickFacts = ElementPick | RegionPick;

// The words a reader is given for a box: where its top-left corner is, then its size.
export const boxWords = (rect: Rect): string => `${Math.round(rect.x)},${Math.round(rect.y)} ${Math.round(rect.width)}×${Math.round(rect.height)}`;

// A pick's short name, for its row in the tray and its line here: an element by its role (or tag) and name, an area by
// its size.
export const pickLabel = (pick: PickFacts): string => {
    if (pick.kind === `region`) {
        return `area ${Math.round(pick.rect.width)}×${Math.round(pick.rect.height)}`;
    }
    const what = pick.element.role ?? pick.element.tag;
    return pick.element.name === undefined ? what : `${what} "${pick.element.name}"`;
};

// Inline code in markdown, fenced with more backticks than the text holds.
const code = (text: string): string => {
    const longest = Math.max(0, ...(text.match(/`+/gu) ?? []).map((run) => run.length));
    const fence = `\``.repeat(longest + 1);
    return longest > 0 ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
};

// One pick's lines, numbered `n`; a page other than the first pick's is named on it.
const pickLines = (pick: PickFacts, n: number, page: string): string[] => {
    const note = pick.note.trim();
    const head = `${n}. ${pickLabel(pick)}${pick.kind === `element` ? ` <${pick.element.tag}>` : ``}${note === `` ? `` : ` — ${note}`}`;
    const lines = [head];
    if (pick.url !== page) {
        lines.push(`   page: ${pick.url}`);
    }
    if (pick.kind === `region`) {
        lines.push(`   box: ${boxWords(pick.rect)}`);
        return lines;
    }
    const { element } = pick;
    if (element.text !== undefined && element.text !== element.name) {
        lines.push(`   text: "${element.text}"`);
    }
    lines.push(`   selector: ${code(element.selector)}`, `   locator: ${code(`page.${element.locator}`)}`, `   box: ${boxWords(element.bounds)}`);
    if (element.frame !== undefined) {
        lines.push(`   in frame: ${element.frame}`);
    }
    return lines;
};

// The message's text: the person's note, then the page and every pick. Boxes are CSS px from the viewport's top-left;
// the images named carry each pick outlined and numbered.
export const describePicks = (picks: readonly PickFacts[], note: string, images: readonly string[]): string => {
    const first = picks[0];
    if (first === undefined) {
        return note.trim();
    }
    const said = note.trim();
    const page = `${first.title === `` ? first.url : `${first.title} — ${first.url}`} (viewport ${first.viewport.width}×${first.viewport.height})`;
    const lines = [
        ...(said === `` ? [] : [said, ``]),
        `Pointed out in the live browser, on ${page}. Boxes are x,y width×height in CSS px from the viewport's top-left.`,
        ``,
        ...picks.flatMap((pick, index) => pickLines(pick, index + 1, first.url)),
    ];
    if (images.length > 0) {
        lines.push(``, `Attached: ${images.join(`, `)}, each pick outlined and numbered.`);
    }
    return lines.join(`\n`);
};
