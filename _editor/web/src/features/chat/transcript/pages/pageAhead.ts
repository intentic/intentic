import { onBeforeUnmount, onMounted, readonly, type Ref, ref } from "vue";
import { whenIdle } from "../../../../lib/whenIdle";
import { leanNow } from "../../../../workbench/window/lean";

// A PAGE IN A CHAT IS DRAWN BEFORE THE READER REACHES IT. Drawn on sight, it was a blank box for as long as its file
// took to arrive and its frame to start: one to four seconds at an ordinary scroll, with pages of 0.4 to 6 MB
// (2026-12-26). Drawn while it is still off the screen, it has only its picture left to paint when it scrolls in: one to
// three frames, whatever its size.
//
// The pages nearest the reader stand ready: their files are read one after another, and they are drawn one at a time,
// only while the window is idle, so opening a chat costs the press nothing. As the reader comes to one, the next in line
// takes its place. A page they reach first (a jump, a scrollbar dragged) is drawn at once, out of turn.

/** How many pages past what the reader has come near are drawn, and how many have at least their file here. */
export interface PageRoom {
    readonly drawn: number;
    readonly read: number;
}
// Most chats hold one or two pages in all, few more than four.
const ROOM: PageRoom = { drawn: 4, read: 8 };
// On a phone or a slow link each costs more, and the reader sees less of the chat at a time.
const ROOM_LEAN: PageRoom = { drawn: 1, read: 2 };

// How far from the chat's visible part a page counts as reached: a screen and a half either way.
const NEAR = `150% 0px`;

/** One page waiting to be drawn. */
export interface PageTurn {
    /** How far it is from what the reader sees, in px; undefined while it is drawn nowhere (a hidden pane). */
    readonly distance: () => number | undefined;
    /** Reads its file, so that drawing it waits on nothing. */
    readonly read: () => Promise<unknown>;
    readonly draw: () => void;
}

const nearestOf = (turns: ReadonlySet<PageTurn>): PageTurn | undefined => {
    let found: PageTurn | undefined;
    let least = Number.POSITIVE_INFINITY;
    for (const turn of turns) {
        const distance = turn.distance();
        if (distance !== undefined && distance < least) {
            found = turn;
            least = distance;
        }
    }
    return found;
};

/** Reads and draws the pages in line, nearest first, one read and one drawing at a time, as far as `room` goes. */
export const pageQueue = (room: () => PageRoom, idle: (task: () => void) => void) => {
    // Where each page in line stands: still to be read, read and still to be drawn, drawn (or being drawn).
    const waiting = new Set<PageTurn>();
    const held = new Set<PageTurn>();
    const standing = new Set<PageTurn>();
    let reading: PageTurn | undefined;
    let drawing: PageTurn | undefined;
    let asked = false;

    const readNext = (): void => {
        const turn = reading === undefined && held.size + standing.size < room().read ? nearestOf(waiting) : undefined;
        if (turn === undefined) {
            return;
        }
        waiting.delete(turn);
        reading = turn;
        const done = (into?: Set<PageTurn>): void => {
            if (reading === turn) {
                reading = undefined;
                into?.add(turn);
            }
            advance();
        };
        // One that could not be read is out of line rather than drawn as missing this early: it is read again when the
        // reader comes to it.
        turn.read().then(
            () => done(held),
            () => done(),
        );
    };
    const drawNext = (): void => {
        const turn = drawing === undefined && standing.size < room().drawn ? nearestOf(held) : undefined;
        if (turn === undefined) {
            return;
        }
        held.delete(turn);
        standing.add(turn);
        drawing = turn;
        turn.draw();
    };
    const advance = (): void => {
        if (asked) {
            return;
        }
        asked = true;
        idle(() => {
            asked = false;
            readNext();
            drawNext();
        });
    };

    return {
        wait: (turn: PageTurn): void => {
            waiting.add(turn);
            advance();
        },
        /** The page is drawn, or could not be: the next one's turn. */
        settle: (turn: PageTurn): void => {
            if (drawing === turn) {
                drawing = undefined;
                advance();
            }
        },
        /** The page is out of line: the reader has come to it, or it is gone. */
        leave: (turn: PageTurn): void => {
            for (const line of [waiting, held, standing]) {
                line.delete(turn);
            }
            reading = reading === turn ? undefined : reading;
            drawing = drawing === turn ? undefined : drawing;
            advance();
        },
    };
};

// One line for the window, whichever pane a page is in.
const queue = pageQueue(() => (leanNow() ? ROOM_LEAN : ROOM), whenIdle);

const distanceTo = (box: HTMLElement | null, scroller: Element | null): number | undefined => {
    if (box === null || box.getClientRects().length === 0) {
        return undefined;
    }
    const { top, bottom } = box.getBoundingClientRect();
    const seen = scroller?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
    return Math.max(0, seen.top - bottom, top - seen.bottom);
};

/**
 * Whether the page in `box` is to be drawn by now, and then for good: scrolling past must not undo a page someone is
 * using. `ahead` says whether it may be before the reader comes near. `settle` is owed once it is drawn, or could not be.
 */
export const usePageAhead = (
    box: Readonly<Ref<HTMLElement | null>>,
    { ahead, read }: { readonly ahead: () => boolean; readonly read: () => Promise<unknown> },
): { readonly due: Readonly<Ref<boolean>>; readonly settle: () => void } => {
    const due = ref(false);
    let scroller: Element | null = null;
    let sight: IntersectionObserver | undefined;
    const turn: PageTurn = {
        distance: () => distanceTo(box.value, scroller),
        read,
        draw: () => {
            due.value = true;
        },
    };

    onMounted(() => {
        if (typeof IntersectionObserver === `undefined` || box.value === null) {
            due.value = true;
            return;
        }
        // The scroller itself is the root. Left out, the root is the window, whose margin does not reach through a
        // scroller in between: the page then counted as near only once it was already on the screen.
        scroller = box.value.closest(`.chat-scroller`);
        sight = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) {
                    due.value = true;
                    sight?.disconnect();
                    queue.leave(turn);
                }
            },
            { root: scroller, rootMargin: NEAR },
        );
        sight.observe(box.value);
        if (ahead()) {
            queue.wait(turn);
        }
    });
    onBeforeUnmount(() => {
        sight?.disconnect();
        queue.leave(turn);
    });

    return { due: readonly(due), settle: () => queue.settle(turn) };
};
