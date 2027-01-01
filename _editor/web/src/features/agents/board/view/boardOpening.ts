import { useScreenWait } from "@intentic/ui";
import { useLoadingReveal } from "@intentic/ui/loading-reveal";
import { computed, nextTick, onBeforeUnmount, type Ref, ref, shallowRef, watch } from "vue";
import type { FleetLane } from "../../../../models/agent-status/agentStatus-lanes";
import { type LaneFillsHost, useLaneFills } from "./laneFill";
import type { LaneGroup } from "./laneGroups";

// THE BOARD IS PUT TOGETHER OUT OF SIGHT AND SHOWN ONCE, WHOLE. A cover painted as the board's own ground stands over it
// (BoardCover.vue) while its lanes are drawn, measured and cut to the room there is, and is then taken off in one
// dissolve. Nothing on the board itself is animated in: what a frame of the opening shows is the finished board, more or
// less covered.
//
// Until 2026-12-27 the cards came in row by row as they were drawn. That read well while each was a box of its own; once
// a lane's rows were pieces of one sheet (styles.css `.sheet-row`) it raised and faded a sheet slice by slice, its corners
// jumping from row to row. Lanes that share a column moved each other in sight, a panel stood empty before its rows did,
// and glass inside a fading row lost its blur until the fade was over: some ten different boards in half a second.
//
// THE PRESS IS ANSWERED FIRST, with the ground and nothing to draw on it: twenty cards in the press's own task kept the
// page the reader had left on the glass (175ms, 2026-12-22). The cards follow a lane to a task, so a key or a click gets
// in between two of them, and of a long lane only what is in sight (laneFill.ts).
//
// A ROSTER STILL ON ITS WAY keeps the cover on for the moment an answer may yet take, then gives way to the lanes'
// placeholders. The cards take their places in one frame, with no second cover over what the reader is already looking at.
//
// A TURN ONTO THE BOARD (the kit's motion/turn.ts) is held until it is whole, so the page the reader left gives way to the
// board and not to its ground, and the cover, which nobody saw, is not dissolved but gone.

export { BOARD_COVER } from "../../../../skins/boardCoverKey";

// A board of this many cards or fewer is drawn whole.
const WHOLE = 4;
const DEAL: readonly FleetLane[] = [`attention`, `active`, `finished`];

export interface BoardOpeningHost {
    readonly groupsFor: (lane: FleetLane) => readonly LaneGroup[];
    // The roster is not read yet: the opening starts when it is.
    readonly waiting: Readonly<Ref<boolean>>;
    // The sandbox whose board this is. Another one's is another board, and opens as one.
    readonly sandbox: Readonly<Ref<string | undefined>>;
    readonly board: Readonly<Ref<HTMLElement | undefined>>;
    readonly covered: Ref<boolean>;
}

// A task of its own ahead of the answers coming in: a page just opened asks the daemon for what went stale, and the first
// cards waited behind 50ms of it. Answers what takes it back; a plain task where the browser has no priorities (Safari).
const soon = (run: () => void): (() => void) => {
    if (typeof TaskController === `undefined` || !(`scheduler` in globalThis)) {
        const task = setTimeout(run);
        return () => clearTimeout(task);
    }
    const task = new TaskController({ priority: `user-blocking` });
    // it rejects only with the AbortError of a step taken back.
    scheduler.postTask(run, { signal: task.signal }).catch(() => undefined);
    return () => task.abort();
};

const onFrame = (run: () => void): (() => void) => {
    const frame = requestAnimationFrame(run);
    return () => cancelAnimationFrame(frame);
};

// In the frame that shows what was just asked to be drawn, after what measures and cuts it there (cornerFit.ts, which asks
// for its place in that frame as the cards are drawn). No frame is waited out: a slow display takes its time over each.
const onceDrawn = (run: () => void): (() => void) => {
    let live = true;
    let back = (): void => {
        live = false;
    };
    void nextTick(() => {
        if (live) {
            back = onFrame(run);
        }
    });
    return () => back();
};

const sizeOf = (groups: readonly LaneGroup[]): number => groups.reduce((sum, group) => sum + group.shown.length, 0);

// Whatever was set moving under the cover (a card given back by the corner's cut, a lane sliding to its pin) is where it
// was going by the time it is seen. A loop has no end to be put at.
const arrive = (board: HTMLElement | undefined): void => {
    for (const motion of board?.getAnimations?.({ subtree: true }) ?? []) {
        if (Number.isFinite(motion.effect?.getComputedTiming().endTime)) {
            motion.finish();
        }
    }
};

export const useBoardOpening = ({ groupsFor, waiting, sandbox, board, covered }: BoardOpeningHost) => {
    // How many of the lanes, in DEAL's order, have their cards.
    const dealt = shallowRef(0);
    // The board has been seen with its cards on it: from here on, one that arrives is news.
    const opened = ref(false);
    let cancel = (): void => {};

    const show = (): void => {
        arrive(board.value);
        covered.value = false;
        cancel = onFrame(() => {
            opened.value = !waiting.value;
        });
    };
    const showSoon = (): void => {
        cancel = onceDrawn(show);
    };
    const deal = (): void => {
        dealt.value += 1;
        if (dealt.value < DEAL.length) {
            cancel = soon(deal);
        } else {
            showSoon();
        }
    };
    const dealAll = (): void => {
        cancel();
        dealt.value = DEAL.length;
        showSoon();
    };
    // Under the cover: the ground is on the glass before the first card is drawn.
    const start = (): void => {
        cancel();
        covered.value = true;
        opened.value = false;
        dealt.value = 0;
        if (waiting.value) {
            return;
        }
        if (DEAL.reduce((sum, lane) => sum + sizeOf(groupsFor(lane)), 0) <= WHOLE) {
            dealAll();
            return;
        }
        cancel = onFrame(() => {
            cancel = soon(deal);
        });
    };
    start();
    watch(sandbox, start, { flush: `pre` });
    watch(
        waiting,
        () => {
            if (covered.value) {
                start();
                return;
            }
            opened.value = false;
            if (!waiting.value) {
                dealAll();
            }
        },
        { flush: `pre` },
    );
    // The answer has taken long enough to be waited for in sight.
    const outlined = useLoadingReveal(
        waiting,
        computed(() => sandbox.value ?? ``),
    );
    watch(outlined, (shown) => {
        if (shown && waiting.value && covered.value) {
            showSoon();
        }
    });
    onBeforeUnmount(() => cancel());
    useScreenWait(() => covered.value || waiting.value, { at: () => board.value });

    return {
        /** The lane's groups, once its cards are dealt. */
        groupsFor: (lane: FleetLane): readonly LaneGroup[] => (dealt.value > DEAL.indexOf(lane) ? groupsFor(lane) : []),
        opened: opened as Readonly<Ref<boolean>>,
        /** Deals whatever is left at once, for a card about to be scrolled to. */
        finish: async (): Promise<void> => {
            if (!waiting.value && dealt.value < DEAL.length) {
                dealAll();
                await nextTick();
            }
        },
    };
};

/** The board's cards as they are drawn: dealt by its opening, and each lane filled in from what is dealt (laneFill.ts). */
export const useBoardCards = ({ groupsFor, waiting, sandbox, covered, reveal, ...host }: BoardOpeningHost & LaneFillsHost) => {
    const opening = useBoardOpening({ groupsFor, waiting, sandbox, covered, board: host.board });
    const { fills, reveal: revealDrawn } = useLaneFills({
        ...host,
        groupsFor: opening.groupsFor,
        // A card asked for while the board is still being dealt is not there to scroll to.
        reveal,
    });
    return {
        opening,
        fills,
        reveal: async (id: string): Promise<void> => {
            await opening.finish();
            await revealDrawn(id);
        },
    };
};
