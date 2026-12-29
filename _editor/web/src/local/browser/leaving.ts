import { onScopeDispose } from "vue";
import { afterPaint } from "../../lib/afterPaint";

// WHAT LAY OVER THE WEB PAGE A MOMENT AGO. A menu that closes is gone with this page's next frame, and the web page is back
// under it a frame or two later, from another process: in between there is an empty plate the menu's size. So what left is
// put back where it was, for nobody to press or read, until the web page lies there again; and behind a list that got
// shorter stands the list as it was.

const LEAVING = `data-leaving`;
/** What is as large whatever is in it, which it says of itself: the list of a panel, and with that the panel. */
export const KEEPS_SIZE = `[data-keeps-size]`;

/** Whether `element` is there for itself, and not only kept to be seen. */
export const stays = (element: Element): boolean => element.closest(`[${LEAVING}]`) === null;

/**
 * Takes `element` to the end of its way in or out, and says whether it was on one. Over a web page there is no fading: what
 * is behind it is this page's empty plate. What moves inside one that is there already (a switch) is left to.
 */
export const isRushed = (element: Element, { subtree }: { readonly subtree: boolean }): boolean => {
    const moving = (element.getAnimations?.({ subtree }) ?? []).filter(
        // One that goes round for ever has no end to be taken to.
        ({ effect }) => Number(effect?.getComputedTiming().endTime ?? 0) !== Number.POSITIVE_INFINITY,
    );
    for (const animation of moving) {
        animation.finish();
    }
    return moving.length > 0;
};

// Whatever became of the page, nothing that was closed is seen for longer.
const LONGEST_MS = 400;

interface Seen {
    readonly surface: Element;
    readonly box: DOMRect;
    /** As it looked; none of one that takes part in the layout around it, where a second would push the first, nor of one that
     *  keeps its size. */
    readonly copy: Element | undefined;
}

const seenOf = (surface: Element): Seen | undefined => {
    const { opacity, position } = getComputedStyle(surface);
    // One that fades out is as good as gone already.
    if (Number(opacity || 1) < 1) {
        return undefined;
    }
    // One that keeps its size gets no shorter, and all of a long list is much to copy at each change.
    const isLaidFree = (position === `absolute` || position === `fixed`) && surface.querySelector(KEEPS_SIZE) === null;
    return { surface, box: surface.getBoundingClientRect(), copy: isLaidFree ? (surface.cloneNode(true) as Element) : undefined };
};

const isShorter = (surface: Element, before: DOMRect): boolean => {
    const { x, y, width, height } = surface.getBoundingClientRect();
    return x === before.x && y === before.y && (width < before.width || height < before.height);
};

/** Puts what `records` say was taken away with `surface` back where it was. */
const putBack = (records: readonly MutationRecord[], surface: Element): Element | undefined => {
    for (const { target, removedNodes, nextSibling } of records) {
        const left = [...removedNodes].find((node) => node.contains(surface));
        if (left instanceof Element && !left.isConnected && target.isConnected) {
            target.insertBefore(left, nextSibling?.parentNode === target ? nextSibling : null);
            if (target === document.body && left instanceof HTMLElement) {
                // Under whatever came as it went: a button's tooltip goes as the button's card opens.
                left.style.setProperty(`z-index`, `0`, `important`);
            }
            return left;
        }
    }
    return undefined;
};

const putBehind = (surface: Element, copy: Element): Element => {
    // Its names are the other's.
    for (const named of [copy, ...copy.querySelectorAll(`[id]`)]) {
        named.removeAttribute(`id`);
    }
    surface.before(copy);
    return copy;
};

export interface Leaving {
    /** What lies over the page now. */
    readonly see: (surfaces: readonly Element[]) => void;
    /** Keeps what was seen last and is gone since, or in part. */
    readonly hold: (records: readonly MutationRecord[]) => void;
    /** What is held by now, to be taken away once the web page has been said to lie there again. */
    readonly release: () => () => Promise<void>;
}

export const useLeaving = (): Leaving => {
    let seen: readonly Seen[] = [];
    const held = new Map<Element, ReturnType<typeof setTimeout>>();
    const away = (element: Element): void => {
        clearTimeout(held.get(element));
        held.delete(element);
        element.remove();
    };
    const keep = (element: Element): void => {
        element.setAttribute(LEAVING, ``);
        element.setAttribute(`inert`, ``);
        element.setAttribute(`aria-hidden`, `true`);
        // Put in the page anew, it would fade in all over again.
        isRushed(element, { subtree: true });
        held.set(
            element,
            setTimeout(() => away(element), LONGEST_MS),
        );
    };
    onScopeDispose(() => [...held.keys()].forEach(away));
    return {
        see: (surfaces) => {
            seen = surfaces.flatMap((surface) => seenOf(surface) ?? []);
        },
        hold: (records) => {
            for (const { surface, box, copy } of seen) {
                const kept = !surface.isConnected
                    ? putBack(records, surface)
                    : copy !== undefined && isShorter(surface, box)
                      ? putBehind(surface, copy)
                      : undefined;
                if (kept !== undefined) {
                    keep(kept);
                }
            }
        },
        release: () => {
            const now = [...held.keys()];
            return async () => {
                if (now.length > 0) {
                    await afterPaint();
                    await afterPaint();
                    now.forEach(away);
                }
            };
        },
    };
};
