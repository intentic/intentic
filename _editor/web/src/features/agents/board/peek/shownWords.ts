// WHAT A CARD ALREADY SAYS IN FULL, read off the card as it stands: the peek leaves those words out, so it holds only what
// the card draws as a glyph, cuts short or has no room for. Read rather than worked out, since what a card shows depends on
// its fit, its lane, the width its facts line got and what each fact gave way to (boardGrid.ts, factCuts.ts).

// Rounding: a line's box and the text in it seldom end on the same fraction of a pixel.
const SLACK = 1;

// Drawn for a screen reader or kept only to be measured, or a press floating over the card.
const UNSEEN = `.sr-only, [data-cut-out], [data-card-bar]`;

const within = (text: DOMRect, box: DOMRect): boolean =>
    text.left >= box.left - SLACK && text.right <= box.right + SLACK && text.top >= box.top - SLACK && text.bottom <= box.bottom + SLACK;

const textBox = (node: Text): DOMRect => {
    const range = node.ownerDocument.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect();
};

// Whether a text is drawn, and every box around it that cuts what runs past its edge leaves it whole.
const whole = (node: Text, from: HTMLElement, card: HTMLElement, view: Window): boolean => {
    if (view.getComputedStyle(from).visibility === `hidden`) {
        return false;
    }
    for (let el: HTMLElement | null = from; el !== null; el = el === card ? null : el.parentElement) {
        const { display, overflow } = view.getComputedStyle(el);
        if (display === `none` || (overflow.includes(`hidden`) && !within(textBox(node), el.getBoundingClientRect()))) {
            return false;
        }
    }
    return true;
};

/** The words a card or a tray's row shows whole now, run together in reading order. */
export const shownWords = (card: HTMLElement): string => {
    const view = card.ownerDocument.defaultView;
    if (view === null) {
        return ``;
    }
    const words: string[] = [];
    const walk = card.ownerDocument.createTreeWalker(card, NodeFilter.SHOW_TEXT);
    while (walk.nextNode() !== null) {
        const node = walk.currentNode as Text;
        const from = node.parentElement;
        if (from !== null && from.closest(`[data-peek]`) === card && from.closest(UNSEEN) === null && whole(node, from, card, view)) {
            words.push(node.data);
        }
    }
    return words.join(``);
};
