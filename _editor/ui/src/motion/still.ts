// THE VIEW BEING LEFT, KEPT ON SCREEN. Its component is gone in the same render that made the next one, and its elements stay
// where they were, over the next, until that one is whole (./stage.ts). They are the very elements the reader was looking at,
// so nothing about them changes by a pixel: no picture of them is taken, and none has to be.

export const LEFT = `data-stage-left`;
/** On a stage in the render that takes its view away, while that is still whole. */
export const LEAVES = `data-stage-leaves`;

const clips = (overflow: string): boolean => overflow !== `visible`;

/** What can be seen of `box`, which `el` stands in: cut by everything round it that cuts or scrolls. */
const inSight = (el: HTMLElement, box: DOMRect): { readonly left: number; readonly top: number; readonly width: number; readonly height: number } => {
    let [left, top, right, bottom] = [
        Math.max(0, box.left),
        Math.max(0, box.top),
        Math.min(globalThis.innerWidth, box.right),
        Math.min(globalThis.innerHeight, box.bottom),
    ];
    for (let round = el.parentElement; round !== null; round = round.parentElement) {
        const { overflowX, overflowY } = getComputedStyle(round);
        if (!clips(overflowX) && !clips(overflowY)) {
            continue;
        }
        const cut = round.getBoundingClientRect();
        left = Math.max(left, cut.left + round.clientLeft);
        top = Math.max(top, cut.top + round.clientTop);
        right = Math.min(right, cut.left + round.clientLeft + round.clientWidth);
        bottom = Math.min(bottom, cut.top + round.clientTop + round.clientHeight);
    }
    return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
};

// What `el` is drawn on, its own included: every ground up to the first that lets nothing through, the nearest on top.
const groundUnder = (el: Element): string => {
    const own = getComputedStyle(el).backgroundImage;
    const grounds = own === `` || own === `none` ? [] : [own];
    for (let round: Element | null = el; round !== null; round = round.parentElement) {
        const { backgroundColor } = getComputedStyle(round);
        const through = /[,/]\s*([\d.]+%?)\s*\)$/u.exec(backgroundColor.startsWith(`rgb(`) ? `` : backgroundColor)?.[1];
        if (backgroundColor === `` || backgroundColor === `transparent` || through === `0`) {
            continue;
        }
        grounds.push(`linear-gradient(${backgroundColor}, ${backgroundColor})`);
        if (through === undefined || through === `1`) {
            break;
        }
    }
    return grounds.join(`, `);
};

export interface Still {
    /** Puts it back where it was on the glass, once what it stands in has moved or scrolled. */
    readonly seat: () => void;
    /** Has it lie over all that shows of its stage now, which the next view may have made longer. */
    readonly cover: () => void;
}

/**
 * Takes `el` out of the layout of `stage`, standing over it exactly where it is, as far scrolled as it is. Nothing of it can
 * be pressed, reached with the keyboard or heard any more. Nothing where none of it is in sight.
 */
export const standStill = (el: HTMLElement, stage: HTMLElement, layer: number): Still | undefined => {
    const stood = el.getBoundingClientRect();
    const isScroller = clips(getComputedStyle(el).overflowY);
    const { scrollTop, scrollLeft } = el;
    // All of the stage that shows, where the view itself is shorter: the next one is behind it.
    const seen = isScroller ? stood : inSight(stage, stage.getBoundingClientRect());
    if (seen.width < 1 || seen.height < 1) {
        return undefined;
    }
    const ground = groundUnder(el);
    el.setAttribute(LEFT, ``);
    el.inert = true;
    Object.assign(el.style, {
        position: `absolute`,
        inset: `0 auto auto 0`,
        boxSizing: `border-box`,
        margin: `0`,
        width: `${seen.width}px`,
        height: `${seen.height}px`,
        maxWidth: `none`,
        minWidth: `0`,
        maxHeight: `none`,
        minHeight: `0`,
        zIndex: String(layer),
        ...(ground === `` ? {} : { backgroundImage: ground }),
        ...(isScroller ? {} : { overflow: `hidden` }),
    });
    el.scrollTop = isScroller ? scrollTop : seen.top - stood.top;
    el.scrollLeft = isScroller ? scrollLeft : seen.left - stood.left;
    let [x, y] = [0, 0];
    const seat = (): void => {
        const at = el.getBoundingClientRect();
        if (at.left === seen.left && at.top === seen.top) {
            return;
        }
        x += seen.left - at.left;
        y += seen.top - at.top;
        Object.assign(el.style, { left: `${x}px`, top: `${y}px` });
    };
    seat();
    const cover = (): void => {
        const { top, height } = inSight(stage, stage.getBoundingClientRect());
        if (!isScroller && top + height > seen.top + seen.height) {
            el.style.height = `${top + height - seen.top}px`;
        }
    };
    return { seat, cover };
};

/**
 * Takes down a widget that empties its own box as it goes (a code editor), and leaves what it looked like in it: the box may be
 * part of a view that is to stand a moment longer. `down` is the taking down.
 */
export const leaveLook = (box: HTMLElement | null | undefined, down: () => void): void => {
    if (box === null || box === undefined || !box.isConnected || box.closest(`[${LEAVES}]`) === null) {
        down();
        return;
    }
    const look = [...box.childNodes].map((node) => node.cloneNode(true));
    const drawn = [...box.querySelectorAll(`canvas`)];
    const scrolled = [...box.querySelectorAll(`*`)].map(({ scrollTop, scrollLeft }) => [scrollTop, scrollLeft] as const);
    const shell = document.createDocumentFragment();
    shell.append(...look);
    // What is drawn on a canvas is not copied with it.
    shell.querySelectorAll(`canvas`).forEach((copy, at) => {
        const was = drawn[at];
        if (was !== undefined && was.width > 0 && was.height > 0) {
            copy.getContext(`2d`)?.drawImage(was, 0, 0);
        }
    });
    down();
    box.replaceChildren(shell);
    box.querySelectorAll(`*`).forEach((el, at) => {
        const [top, left] = scrolled[at] ?? [0, 0];
        if (top !== 0 || left !== 0) {
            el.scrollTop = top;
            el.scrollLeft = left;
        }
    });
};
