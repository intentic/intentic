// WHAT A TURN SHOWS OF THE SCREEN OPENED STAYS DRAWN UNTIL THE TURN IS OVER. The browser draws those elements live, and the
// moment one of them leaves the page, or is hidden on it, it drops both its pictures: whatever had been made of the next
// screen by then was in full view, in one frame. Any answer that redraws the head of a page does that to a mark on its way,
// and so does a press that goes on somewhere else. So one that goes is kept out of sight, where the browser still finds it.

/** On what a page has hidden while a turn still shows it: drawn for the browser's sake, and for nobody else (styles/turn.css). */
const KEPT = `data-turn-kept`;

const hiddenRound = (el: HTMLElement): readonly HTMLElement[] => {
    const found: HTMLElement[] = [];
    for (let round: HTMLElement | null = el; round !== null; round = round.parentElement) {
        if (getComputedStyle(round).display === `none`) {
            found.push(round);
        }
    }
    return found;
};

/** Keeps `els` drawn whatever the page does with them. `gone` is told of each as it goes; what is returned gives them back. */
export const keepDrawn = (els: Iterable<HTMLElement>, gone: (el: HTMLElement) => void): (() => void) => {
    const all = [...els];
    const lost = new Set<HTMLElement>();
    // Where each was taken from, for a page put away whole and brought back later.
    const seats = new Map<HTMLElement, Comment>();
    const shown = new Set<HTMLElement>();
    let pen: HTMLElement | undefined;
    const lose = (el: HTMLElement): void => {
        if (!lost.has(el)) {
            lost.add(el);
            gone(el);
        }
    };
    const taken = (): void => {
        for (const el of all) {
            const seat = seats.get(el);
            if (seat?.isConnected === true) {
                seat.replaceWith(el);
                seats.delete(el);
            } else if (!el.isConnected) {
                pen ??= Object.assign(document.createElement(`div`), { inert: true });
                pen.style.cssText = `position:fixed;inset:0;visibility:hidden;pointer-events:none;contain:strict`;
                document.body.append(pen);
                const place = document.createComment(``);
                el.replaceWith(place);
                seats.set(el, place);
                pen.append(el);
                lose(el);
            }
        }
    };
    // Asked once a frame, before it is drawn: whether a thing is hidden takes the whole of its style to say.
    let frame = 0;
    const hidden = (): void => {
        taken();
        for (const el of all) {
            if (el.checkVisibility?.() === false) {
                hiddenRound(el).forEach((round) => {
                    round.setAttribute(KEPT, ``);
                    shown.add(round);
                });
                lose(el);
            }
        }
        frame = requestAnimationFrame(hidden);
    };
    const watch = new MutationObserver(taken);
    if (all.length > 0) {
        watch.observe(document, { childList: true, subtree: true });
        frame = requestAnimationFrame(hidden);
    }
    return () => {
        watch.disconnect();
        cancelAnimationFrame(frame);
        seats.forEach((seat, el) => seat.replaceWith(el));
        shown.forEach((el) => el.removeAttribute(KEPT));
        pen?.remove();
    };
};
