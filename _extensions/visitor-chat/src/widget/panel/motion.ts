/* HOW THE PANEL MOVES. The button becomes the panel: its disc opens from the corner into the whole of it, and shrinks as it does
   into the button that sends, which was under it all along. What rises in the conversation rises by one offset that runs out,
   whether a line of an answer pushed it or a message did, so nothing on its way is ever started over. */

export const EASE = "cubic-bezier(.22,1,.36,1)";
const OPEN_MS = 460;
const CLOSE_MS = 300;

export const isStill = (): boolean => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** What is drawn runs there and back on the same track: stopped halfway, it goes on from where it stands. */
export interface Opening {
    readonly run: (open: boolean) => Promise<void>;
}

export interface OpeningParts {
    readonly launcher: HTMLElement;
    /** The panel's ground, edge and shadow, with nothing in it. */
    readonly frame: HTMLElement;
    readonly panel: HTMLElement;
    readonly send: HTMLElement;
    /** Where a message is written, around the button that sends. */
    readonly well: HTMLElement;
    /** What is read in it, and what is read over it: each waits for the room to be read in. */
    readonly wellWords: readonly HTMLElement[];
    readonly words: readonly HTMLElement[];
    /** The button's own face, over the panel's, while it is still more button than panel. */
    readonly disc: HTMLElement;
}

export const createOpening = ({ launcher, frame, panel, send, well, wellWords, words, disc }: OpeningParts): Opening => {
    let running: readonly Animation[] = [];
    let isOpen = false;

    const tracks = (): readonly Animation[] => {
        const [from, to, at] = [launcher.getBoundingClientRect(), panel.getBoundingClientRect(), send.getBoundingClientRect()];
        const radius = getComputedStyle(panel).borderRadius;
        const timing = { duration: OPEN_MS, easing: EASE, fill: "both" } as const;
        const [top, right, bottom, left] = [from.top - to.top, to.right - from.right, to.bottom - from.bottom, from.left - to.left].map((side) => `${Math.max(0, side)}px`);
        const [x, y] = [from.left + from.width / 2 - (at.left + at.width / 2), from.top + from.height / 2 - (at.top + at.height / 2)];
        return [
            panel.animate({ clipPath: [`inset(${top} ${right} ${bottom} ${left} round ${from.width / 2}px)`, `inset(0 0 0 0 round ${radius})`] }, timing),
            frame.animate({ inset: [`${top} ${right} ${bottom} ${left}`, "0"], borderRadius: [`${from.width / 2}px`, radius] }, timing),
            // What is written in opens with it, from around the button, so no edge ever cuts through a line.
            well.animate({ marginLeft: [`${at.left - well.getBoundingClientRect().left - 5}px`, "0px"] }, timing),
            ...wellWords.map((part) => part.animate({ opacity: [0, 0, 1], offset: [0, 0.62, 1] }, timing)),
            ...words.map((part) => part.animate({ opacity: [0, 0, 1], offset: [0, 0.93, 1] }, timing)),
            // The disc goes to where the send button is, and is the send button by then.
            disc.animate(
                {
                    transform: [`translate(${x}px,${y}px) scale(${from.width / at.width})`, "none"],
                    borderRadius: [`${at.width / 2}px`, getComputedStyle(send).borderRadius],
                    opacity: [1, 1, 0],
                },
                timing,
            ),
            // Its own mark is gone before what is under it shows, so no frame has two.
            ...[...disc.children].map((mark) => mark.animate({ opacity: [1, 0, 0], offset: [0, 0.45, 1] }, timing)),
        ];
    };

    return {
        run: async (open) => {
            if (open === isOpen) {
                return;
            }
            isOpen = open;
            if (isStill() || typeof panel.animate !== "function") {
                return;
            }
            if (running.length === 0) {
                running = tracks();
            }
            const mine = running;
            for (const track of mine) {
                // Read back to front it leaves slowly and arrives at speed, which is how a thing is put away; quicker, since it is.
                track.updatePlaybackRate(open ? 1 : -OPEN_MS / CLOSE_MS);
                track.play();
            }
            // one replaced by the next press ends there
            await Promise.all(mine.map((track) => track.finished)).catch(() => undefined);
            if (running === mine && isOpen === open) {
                for (const track of mine) {
                    track.cancel();
                }
                running = [];
            }
        },
    };
};

export interface ResizeParts {
    readonly frame: HTMLElement;
    readonly panel: HTMLElement;
    readonly well: HTMLElement;
    readonly head: HTMLElement;
    /** What stands at the panel's left edge, and what stands in its middle. */
    readonly atEdge: readonly HTMLElement[];
    readonly inMiddle: readonly HTMLElement[];
    /** What is laid out anew at the other size: out before it is, and back once it has been. */
    readonly words: HTMLElement;
}

const GROW_MS = 360;

/** The panel grown to its larger size and back, on one track: laid out large the whole way, so nothing in it is ever stretched
    or wrapped again under the eye. `set` puts it at a size. */
export const createResize = ({ frame, panel, well, head, atEdge, inMiddle, words }: ResizeParts, set: (isLarge: boolean) => void) => {
    let isLarge = false;
    let running = false;
    const tracks = (): readonly Animation[] => {
        const rects = (large: boolean): readonly [DOMRect, DOMRect] => {
            set(large);
            return [panel.getBoundingClientRect(), well.getBoundingClientRect()];
        };
        const [small, smallWell] = rects(false);
        const [large, largeWell] = rects(true);
        const timing = { duration: GROW_MS, easing: EASE, fill: "both" } as const;
        const inset = [small.top - large.top, large.right - small.right, large.bottom - small.bottom, small.left - large.left].map((side) => `${Math.max(0, side)}px`).join(" ");
        const radius = getComputedStyle(panel).borderRadius;
        const from = (x: number) => (part: HTMLElement) => part.animate({ transform: [`translateX(${x}px)`, "none"] }, timing);
        return [
            panel.animate({ clipPath: [`inset(${inset} round ${radius})`, `inset(0 0 0 0 round ${radius})`] }, timing),
            frame.animate({ inset: [inset, "0"] }, timing),
            well.animate({ marginLeft: [`${smallWell.left - largeWell.left}px`, "0px"], marginRight: [`${largeWell.right - smallWell.right}px`, "0px"] }, timing),
            head.animate({ transform: [`translateY(${small.top - large.top}px)`, "none"] }, timing),
            ...atEdge.map(from(small.left - large.left)),
            ...inMiddle.map(from((small.left + small.right - large.left - large.right) / 2)),
        ];
    };
    const fade = (to: 0 | 1): Animation => words.animate({ opacity: [1 - to, to] }, { duration: to === 0 ? 90 : 200, fill: "both", easing: "ease-out" });

    return async (): Promise<void> => {
        if (running) {
            return;
        }
        isLarge = !isLarge;
        if (isStill() || typeof panel.animate !== "function") {
            set(isLarge);
            return;
        }
        running = true;
        const out = fade(0);
        if (isLarge) {
            await out.finished;
        }
        const moving = tracks();
        if (!isLarge) {
            for (const track of moving) {
                track.updatePlaybackRate(-1.2);
                track.play();
            }
        }
        await Promise.all(moving.map((track) => track.finished));
        for (const track of [...moving, out]) {
            track.cancel();
        }
        set(isLarge);
        running = false;
        const back = fade(1);
        // a panel shut meanwhile has nothing to fade in
        await back.finished.catch(() => undefined);
        back.cancel();
    };
};

// How long an offset takes to run down to a third of itself.
const GLIDE_MS = 90;

/** Holds a column where it was and lets it go to where it is. `by` is how far it was moved from under the eye. */
export const createGlide = (column: HTMLElement) => {
    let offset = 0;
    let last = 0;
    const step = (now: number): void => {
        offset *= Math.exp(-Math.min(64, now - last) / GLIDE_MS);
        last = now;
        if (Math.abs(offset) < 0.4) {
            offset = 0;
            column.style.transform = "";
            return;
        }
        column.style.transform = `translate3d(0,${offset.toFixed(2)}px,0)`;
        requestAnimationFrame(step);
    };
    return (by: number): void => {
        if (Math.abs(by) < 0.5 || isStill() || document.visibilityState === "hidden") {
            return;
        }
        const rests = offset === 0;
        offset += by;
        column.style.transform = `translate3d(0,${offset.toFixed(2)}px,0)`;
        if (rests) {
            last = performance.now();
            requestAnimationFrame(step);
        }
    };
};

/** A message that was just sent, on its way up from the composer to its place. */
export const rise = (node: HTMLElement, from: number): void => {
    if (!isStill() && typeof node.animate === "function" && from > 0) {
        node.animate({ transform: [`translateY(${Math.round(from)}px)`, "none"] }, { duration: Math.min(520, 300 + from * 0.4), easing: EASE });
    }
};
export const appear = (node: HTMLElement): void => {
    if (!isStill() && typeof node.animate === "function") {
        node.animate({ opacity: [0, 1], transform: ["translateY(6px)", "none"] }, { duration: 260, easing: EASE });
    }
};
