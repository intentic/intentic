import type { FoundWords } from "./foundWords";

// FOUND WORDS ON SCREEN: lit where they stand, and one of them brought into view. Painted by the browser over the text as it
// is (styles.css `::highlight`), so no element is wrapped and nothing moves. One set in the window, whoever lit it last.

const ALL = `message-find`;
const CURRENT = `message-find-current`;

const lit = (): HighlightRegistry | undefined => (typeof Highlight === `undefined` ? undefined : CSS.highlights);

/** Whether this browser can light words at all. */
export const canLight = (): boolean => lit() !== undefined;

/** Lights every match, `current` over the rest. */
export const light = (found: readonly FoundWords[], current: FoundWords | undefined): void => {
    const registry = lit();
    if (registry === undefined) {
        return;
    }
    const all = new Highlight();
    for (const match of found) {
        all.add(new StaticRange(match));
    }
    registry.set(ALL, all);
    const one = new Highlight(...(current === undefined ? [] : [new StaticRange(current)]));
    one.priority = 1;
    registry.set(CURRENT, one);
};

export const unlight = (): void => {
    lit()?.delete(ALL);
    lit()?.delete(CURRENT);
};

/** Brings a match to the middle of the pane at once, through a wide table or code block that scrolls by itself. */
export const bringTo = (pane: HTMLElement, match: FoundWords): void => {
    (match.startContainer.parentElement ?? match.root).scrollIntoView({ block: `nearest`, inline: `nearest` });
    const range = match.root.ownerDocument.createRange();
    range.setStart(match.startContainer, match.startOffset);
    range.setEnd(match.endContainer, match.endOffset);
    // A test DOM lays nothing out.
    const at = range.getBoundingClientRect?.();
    if (at !== undefined) {
        const top = pane.getBoundingClientRect().top;
        pane.scrollTo({ top: pane.scrollTop + at.top - top - pane.clientHeight / 2 });
    }
};
