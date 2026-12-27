import type { FoundWords } from "./foundWords";

// FOUND WORDS ON SCREEN: lit where they stand, and one of them brought into view. Painted by the browser over the text as it
// is (styles.css `::highlight`), so no element is wrapped and nothing moves. Who lights words has one set of them: two places
// side by side each keep their own by saying whose they are, and all who do not say have one between them.

const ALL = `message-find`;
const CURRENT = `message-find-current`;

const lit = (): HighlightRegistry | undefined => (typeof Highlight === `undefined` ? undefined : CSS.highlights);

/** Whether this browser can light words at all. */
export const canLight = (): boolean => lit() !== undefined;

interface Lit {
    readonly found: readonly FoundWords[];
    readonly current: FoundWords | undefined;
}
const ANYBODY = {};
const sets = new Map<object, Lit>();

const paint = (): void => {
    const registry = lit();
    if (registry === undefined) {
        return;
    }
    if (sets.size === 0) {
        registry.delete(ALL);
        registry.delete(CURRENT);
        return;
    }
    const all = new Highlight();
    const one = new Highlight();
    one.priority = 1;
    for (const { found, current } of sets.values()) {
        for (const match of found) {
            all.add(new StaticRange(match));
        }
        if (current !== undefined) {
            one.add(new StaticRange(current));
        }
    }
    registry.set(ALL, all);
    registry.set(CURRENT, one);
};

/** Lights every match, `current` over the rest, in place of what `whose` was lit before. */
export const light = (found: readonly FoundWords[], current: FoundWords | undefined, whose: object = ANYBODY): void => {
    sets.set(whose, { found, current });
    paint();
};

export const unlight = (whose: object = ANYBODY): void => {
    if (sets.delete(whose)) {
        paint();
    }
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
