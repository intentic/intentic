import { nextTick, onBeforeUnmount, type Ref, shallowRef, watch } from "vue";
import type { FleetLane } from "../../../../models/agent-status/agentStatus-lanes";
import { type LaneFillHost, useLaneFill } from "./laneFill";
import type { LaneGroup } from "./laneGroups";

// THE BOARD ANSWERS THE PRESS WITH ITS LANES, AND DEALS ITS CARDS OVER THE NEXT FRAMES. Coming back to a board of twenty
// cards drew all of them in the press's own task, then all of them again once the board's width was measured, while the
// page the reader had left stayed on the glass (175ms, 2026-12-22). Nothing of that wait could be seen: the opening plays
// the cards in row by row anyway (useRowReveal), so a card drawn a frame or two later is still ahead of its turn, and
// starts at the moment it always did. The lanes, their heads and the corner are drawn first, so the width and the corner's
// room are read off a board that is cheap to draw twice; then a few cards of what needs the reader, then Finished, whole,
// since the corner cuts it to what fits (cornerFit.ts); then the rest, a few to a frame.
//
// NOTHING IN SIGHT IS PUSHED BY A CARD ARRIVING. A lane under one still being dealt waits, unseen, until that one is whole
// (`holds`), and so does a group's head under its group.

// A board of this many cards or fewer is drawn whole.
const WHOLE = 4;
// How many cards of Attention and Active a step deals, in reading order. Five and what rides under them are about a frame.
const STEP = 5;

export interface BoardOpeningHost {
    readonly groupsFor: (lane: FleetLane) => readonly LaneGroup[];
    // The roster is not read yet: the opening starts when it is.
    readonly waiting: Readonly<Ref<boolean>>;
}

// How many cards are dealt: of Attention then Active, and whether Finished is.
interface Dealt {
    readonly lead: number;
    readonly finished: boolean;
}
const NONE: Dealt = { lead: 0, finished: false };
const WHOLE_BOARD: Dealt = { lead: Number.POSITIVE_INFINITY, finished: true };

// A task of its own ahead of the answers coming in: a page just opened asks the daemon for what went stale, and the first
// cards waited behind 50ms of it. Answers what takes it back; a plain task where the browser has no priorities (Safari).
const soon = (run: () => void): (() => void) => {
    if (typeof TaskController === `undefined` || !(`scheduler` in globalThis)) {
        const task = setTimeout(run);
        return () => clearTimeout(task);
    }
    const task = new TaskController({ priority: `user-blocking` });
    // allow(silent-catch): it rejects only with the AbortError of a step taken back.
    scheduler.postTask(run, { signal: task.signal }).catch(() => undefined);
    return () => task.abort();
};

const sizeOf = (groups: readonly LaneGroup[]): number => groups.reduce((sum, group) => sum + group.shown.length, 0);

// The groups with the first `count` cards of them, and no head of a group none of whose cards are dealt.
const firstOf = (groups: readonly LaneGroup[], count: number): readonly LaneGroup[] => {
    const dealt: LaneGroup[] = [];
    let left = count;
    for (const group of groups) {
        if (left <= 0) {
            break;
        }
        dealt.push(group.shown.length <= left ? group : { ...group, shown: group.shown.slice(0, left) });
        left -= group.shown.length;
    }
    return dealt;
};

export const useBoardOpening = ({ groupsFor, waiting }: BoardOpeningHost) => {
    const leadSize = (): number => sizeOf(groupsFor(`attention`)) + sizeOf(groupsFor(`active`));
    const fresh = (): Dealt => (!waiting.value && leadSize() + sizeOf(groupsFor(`finished`)) > WHOLE ? NONE : WHOLE_BOARD);
    const dealt = shallowRef(fresh());

    // After a paint, never in one: what a step draws is then measured by the frame that shows it (cornerFit.ts cuts Finished
    // in that frame), and the frame before it is on the glass by then.
    let cancel = (): void => {};
    const next = (): void => {
        cancel();
        const frame = requestAnimationFrame(() => {
            cancel = soon(deal);
        });
        cancel = () => cancelAnimationFrame(frame);
    };
    const deal = (): void => {
        const { lead, finished } = dealt.value;
        const after = lead > 0 && !finished ? { lead, finished: true } : { lead: lead + STEP, finished };
        if (after.finished && after.lead >= leadSize()) {
            dealt.value = WHOLE_BOARD;
            return;
        }
        dealt.value = after;
        next();
    };
    const start = (): void => {
        dealt.value = fresh();
        if (dealt.value !== WHOLE_BOARD) {
            next();
        }
    };
    start();
    watch(waiting, (now, was) => was && !now && start(), { flush: `pre` });
    onBeforeUnmount(() => cancel());

    const isWhole = (lane: FleetLane): boolean => {
        const { lead, finished } = dealt.value;
        if (lead === Number.POSITIVE_INFINITY) {
            return true;
        }
        return lane === `finished` ? finished : lead >= (lane === `attention` ? sizeOf(groupsFor(`attention`)) : leadSize());
    };
    return {
        /** The lane's groups with the cards dealt so far. */
        groupsFor: (lane: FleetLane): readonly LaneGroup[] => {
            const groups = groupsFor(lane);
            const { lead, finished } = dealt.value;
            if (isWhole(lane)) {
                return groups;
            }
            return lane === `finished`
                ? firstOf(groups, finished ? Number.POSITIVE_INFINITY : 0)
                : firstOf(groups, lane === `attention` ? lead : lead - sizeOf(groupsFor(`attention`)));
        },
        isWhole,
        /** Cards are still to come: a row drawn now is part of the opening. */
        opening: (): boolean => dealt.value !== WHOLE_BOARD,
        /** What a step changes, for who looks for new rows. */
        key: (): string => `${dealt.value.lead}/${dealt.value.finished}`,
        /** Deals whatever is left at once, for a card about to be scrolled to. */
        finish: async (): Promise<void> => {
            cancel();
            if (dealt.value !== WHOLE_BOARD) {
                dealt.value = WHOLE_BOARD;
                await nextTick();
            }
        },
    };
};

/** The board's cards as they are drawn: dealt by its opening, and Finished's filled in from what is dealt (laneFill.ts). */
export const useBoardCards = ({ groupsFor, waiting, board, view, reveal }: BoardOpeningHost & Omit<LaneFillHost, `lanes`>) => {
    const opening = useBoardOpening({ groupsFor, waiting });
    const fill = useLaneFill({
        board,
        lanes: opening,
        view,
        // A card asked for while the board is still being dealt is not there to scroll to.
        reveal: async (id) => {
            await opening.finish();
            await reveal(id);
        },
    });
    return { opening, fill };
};
