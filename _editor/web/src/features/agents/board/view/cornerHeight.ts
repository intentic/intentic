import { FOLD_MS, FOLDS_TO, foldingBy, lessMotion } from "@intentic/ui/motion";
import { onBeforeUnmount, type Ref } from "vue";
import { boxFoot, type LaneRoomLines } from "./cornerCut";

// HOW MUCH OF THE LANE THE CORNER TAKES (cornerFit.ts), WHOLE AND FOLDED, KEPT FROM WHEN IT LAST STOOD STILL. It folds and
// unfolds over FOLD_MS (ChatCapacityRail, capacityFold.ts) and the card box follows its edge frame by frame, so a cut read
// off the box on the way would take cards out and give them back as it passed. Which cards are drawn is decided once,
// against where the corner will stand: what it says it is on its way to (`data-folds-to`), and until it has said so, what
// was read last. Never measured yet (a corner that arrived over a filter), it is read as it stands.

/** The corner's whole height (px) the lane is cut to. */
export interface CornerHold {
    readonly height: number;
    // The chat it was read beside.
    readonly by: string | undefined;
    // What the lane held and stood in then.
    readonly lane: string;
}

// Two reads of one corner this near each other are a rounding, not a change.
const STEADY_PX = 2;

/**
 * READING ANOTHER CHAT MOVES NO CARD TWICE. Usage left always draws the account the chat beside it runs on, so it is a row
 * taller beside one chat than beside the next: until 2026-12-24 going between two routines on two accounts took a card out
 * above them and put it back at every press, and the row about to be pressed moved from under the pointer. A corner that
 * grew has to be made room for; one that shrank because another chat is read gives nothing back until the lane itself
 * changes, or the corner shrinks beside the chat it was read beside.
 */
export const holdCorner = (held: CornerHold | undefined, now: CornerHold): CornerHold => {
    if (held === undefined || held.lane !== now.lane) {
        return now;
    }
    if (Math.abs(now.height - held.height) <= STEADY_PX) {
        return held;
    }
    return now.height < held.height && now.by !== held.by ? held : now;
};

const POLL_MS = 60;

export interface CornerHeightHost {
    readonly box: Readonly<Ref<HTMLElement | undefined>>;
    // The lane's height, and the chat the corner stands beside.
    readonly height: () => number;
    readonly beside: () => string | undefined;
    // Told once a fold has come to rest.
    readonly settled: () => void;
}

export const useCornerHeight = ({ box, height, beside, settled }: CornerHeightHost) => {
    let full: CornerHold | undefined;
    let slim: number | undefined;
    let moving: ReturnType<typeof setTimeout> | undefined;
    const corner = (): HTMLElement | undefined => {
        const next = box.value?.nextElementSibling;
        return next instanceof HTMLElement ? next : undefined;
    };
    // An endless loop in it (a spinner) is no fold.
    const folding = (): boolean =>
        (corner()?.getAnimations?.({ subtree: true }) ?? []).some(
            (run) => run.playState === `running` && run.effect?.getTiming().iterations !== Number.POSITIVE_INFINITY,
        );
    const wait = (ms: number): void => {
        moving = setTimeout(() => {
            if (folding()) {
                wait(POLL_MS);
                return;
            }
            moving = undefined;
            settled();
        }, ms);
    };
    const settle = (): void => {
        clearTimeout(moving);
        moving = undefined;
    };
    onBeforeUnmount(settle);
    return {
        // It has just started to fold or unfold.
        moved: (): void => {
            settle();
            wait(lessMotion() ? 0 : FOLD_MS);
        },
        // Another corner, or none.
        forget: (): void => {
            settle();
            full = undefined;
            slim = undefined;
        },
        // `holds`: what the lane holds, by which it is the same lane as at the last read.
        lines: (cards: HTMLElement, folded: boolean, holds: string): LaneRoomLines => {
            const lane = height();
            const stands = corner();
            const now = lane - boxFoot(cards) - (stands === undefined ? 0 : foldingBy(stands));
            if (moving === undefined || stands?.querySelector(`[${FOLDS_TO}]`)) {
                if (folded) {
                    slim = now;
                } else {
                    full = holdCorner(full, { height: now, by: beside(), lane: `${lane} ${holds}` });
                }
            }
            return { full: lane - (full?.height ?? now), slim: lane - (slim ?? now) };
        },
    };
};
