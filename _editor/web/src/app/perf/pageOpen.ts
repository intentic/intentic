import { afterFrame } from "./boot";
import { recordPerf } from "./perf";

// HOW LONG A SECTION TOOK TO OPEN, as whoever pressed for it waited: from the navigation's start until the page is on
// screen with every read it made as it opened answered. A slow one reached nobody before this: the client log held slow
// calls and slow boots, never which section was slow to open, whether for the first time, or for want of its code. One
// `page.open` span each (budget in perf.ts), so a report of "it feels slow" can be looked up by section.
//
// IT IS ALSO WHAT BACKGROUND WORK STANDS ASIDE FOR (`pageSettled`). The idle walk of the app's code (shell/prefetch/) took
// every gap in which a page just pressed for was waiting for its data, and evaluated other sections' code in it, on the
// thread that page was about to be drawn on: Connections opened slower with the walk than without it.
//
// Only a change of page is one: a tab, a filter or another agent on the page already open is not. The page load is
// `boot`'s (boot.ts), and a page left before it had answered is filed as `left`, since that wait was somebody's too.

interface Opening {
    readonly page: string;
    readonly from: number;
    /** Not opened before in this window. */
    readonly first: boolean;
    /** Its code was not here when it was asked for. */
    readonly cold: boolean;
    /** The navigation to it is over, so another one is a page left rather than this one sent on. */
    landed: boolean;
}

// How long background work is held for one page: past this it waits on a sandbox that is not answering.
const HELD_MS = 5_000;

// allow(module-state): the window's one page being opened, and which it has opened
let opening: Opening | undefined;
const opened = new Set<string>();
// What the page on screen last said of itself (components/asyncView.ts): a page whose component is kept as only its
// address changes says nothing more unless it waits again.
let waiting = false;
const held: (() => void)[] = [];

const done = (): Opening | undefined => {
    const was = opening;
    opening = undefined;
    for (const go of held.splice(0)) {
        go();
    }
    return was;
};

const file = (left: boolean): void => {
    const filed = done();
    if (filed === undefined) {
        return;
    }
    recordPerf(`page.open`, performance.now() - filed.from, { page: filed.page, first: filed.first, cold: filed.cold, ...(left ? { left } : {}) });
};

// Drawn by the next frame, unless another page was pressed for or a read began in the meantime.
const settle = (): void => {
    const settling = opening;
    if (settling !== undefined && !waiting) {
        afterFrame(() => {
            if (opening === settling && !waiting) {
                file(false);
            }
        });
    }
};

/** A navigation to another page has started; `cold` when the page's code still has to be fetched. */
export const pageAsked = (page: string, cold: boolean): void => {
    // A page that only sends on to another (an old address, the chat's on a desktop) is one press, timed from it.
    const from = opening?.landed === false ? opening.from : performance.now();
    if (opening?.landed === true) {
        file(true);
    }
    opening = { page, from, first: !opened.has(page), cold, landed: false };
};

/** The navigation to `page` did not happen: a guard kept the reader where they are, or another press overtook it. */
export const pageKept = (page: string): void => {
    if (opening?.page === page && !opening.landed) {
        done();
    }
};

/** The window went out of sight: how long the page takes from here is nobody's wait, and a hidden page draws no frame to end it. */
export const pageUnseen = (): void => {
    done();
};

/** The navigation landed: the page asked for is the one on screen, or about to be. */
export const pageLanded = (): void => {
    if (opening !== undefined) {
        opening.landed = true;
        opened.add(opening.page);
    }
    // Once what it draws first has been mounted and has said whether it waits.
    afterFrame(settle);
};

/** Whether the page on screen, or a read it made, is still out: its view's to say. */
export const pageWaits = (waits: boolean): void => {
    waiting = waits;
    settle();
};

/** Once no page is being opened, for work nobody is waiting on; at once where none is. */
export const pageSettled = (): Promise<void> =>
    new Promise((resolve) => {
        if (opening === undefined) {
            resolve();
            return;
        }
        held.push(resolve);
        setTimeout(resolve, HELD_MS);
    });

/** The page the window opened on, whose own opening is the load's (boot.ts). */
export const pageStarted = (page: string): void => {
    opened.add(page);
};
