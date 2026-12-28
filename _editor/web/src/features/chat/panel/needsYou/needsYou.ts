import { computed, type ComputedRef, type InjectionKey, inject, provide } from "vue";
import { type AskDock, useAskDock } from "../asks/askDock";
import { type LeftSending, useLeftSending } from "../leftOpen/leftSending";

// WHAT WAITS ON THE READER IN THIS CHAT, FROM WHEREVER IT CAME, IS ONE LIST WITH ONE COUNT: the asks (a card, a need, a
// child, another chat's card) and what the last reply asked in words. Until 2026-12-28 they were two, each a line of the
// dock of its own, each headed "Needs you" and counting only its own.
//
// ONE OF THEM STANDS. What parks the turn, since nothing goes on without it; else what the reply asked, which the next
// message answers; else a need the agent went on without. The reader brings any ask up from the list, and once that one is
// answered this order holds again: a need left open for days would otherwise stand in front of every reply's question.

export interface NeedsYou {
    readonly left: LeftSending;
    /** Which of the two the dock's line is. */
    readonly front: ComputedRef<"asks" | "reply">;
    /** The asks come before the reply's questions in the list and in the count. */
    readonly asksFirst: ComputedRef<boolean>;
    /** How many there are, offers aside: nobody has to answer those. */
    readonly total: ComputedRef<number>;
}

const NEEDS_YOU: InjectionKey<NeedsYou> = Symbol(`needs-you`);

export const createNeedsYou = (left: LeftSending, asks: Pick<AskDock, "asks" | "parked" | "brought"> | undefined): NeedsYou => {
    const count = computed(() => asks?.asks.value.length ?? 0);
    const asksFirst = computed(() => asks?.parked.value === true);
    return {
        left,
        asksFirst,
        front: computed(() => (count.value === 0 || (left.asks.value && !asksFirst.value && asks?.brought.value !== true) ? `reply` : `asks`)),
        total: computed(() => count.value + left.forYou.value.length),
    };
};

/** One pane's, for the lines of its dock. `reads` is whether it takes answers to its last reply at all. */
export const provideNeedsYou = (reads: () => boolean, answered: () => void): NeedsYou => {
    const needs = createNeedsYou(useLeftSending(reads, answered), useAskDock());
    provide(NEEDS_YOU, needs);
    return needs;
};

/** The pane's; none round a line drawn outside a chat's dock. */
export const useNeedsYou = (): NeedsYou | undefined => inject(NEEDS_YOU, undefined);
