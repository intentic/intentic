import { isOpenNeed, type Need } from "@intentic/sandbox-contract/schemas/needs";
import { type ComputedRef, computed, onScopeDispose, shallowRef, watch } from "vue";
import type { NeedAsk, PendingAsk } from "../../../../models/conversations/panel/pendingAsks";

// A NEED THAT ENDS WHILE ITS CARD IS UP SAYS HOW BEFORE THE NEXT ONE STANDS THERE: the card stays for a moment with its
// buttons gone and its "Allowed" on. The next is often its near-twin (one title, one row of buttons), and until 2026-12-28
// it took the place in the same frame: the owner pressed Allow on card after card and saw one that would not go. It holds
// for a card that ended by itself too, so none changes under a finger on its way down.

/** How long the card that ended stays, in ms: long enough to read one word, and for a second press to find no button. */
export const ENDED_MS = 1_200;

interface CardUp {
    readonly ask: NeedAsk;
    /** Where in the list it stands, so the count and the one after it stay as they were. */
    readonly at: number;
}

/** The asks that wait, with the one that just ended still in its place; `shows` is told which need's whole card is up. */
export const useAskEnding = (waiting: ComputedRef<readonly PendingAsk[]>, needById: (id: string) => Need | undefined) => {
    const up = shallowRef<CardUp | undefined>();
    const ended = shallowRef<CardUp | undefined>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const drop = (): void => {
        clearTimeout(timer);
        ended.value = undefined;
    };
    onScopeDispose(drop);
    // Sync, so the ask is back in the list before the dock's pick hears that it left.
    watch(
        () => (up.value === undefined ? undefined : needById(up.value.ask.need.id)),
        (need) => {
            const card = up.value;
            if (card === undefined || need === undefined || isOpenNeed(need) || ended.value?.ask.key === card.ask.key) {
                return;
            }
            drop();
            ended.value = { ...card, ask: { ...card.ask, need } };
            timer = setTimeout(drop, ENDED_MS);
        },
        { flush: `sync` },
    );
    return {
        asks: computed<readonly PendingAsk[]>(() => {
            const over = ended.value;
            return over === undefined || waiting.value.some(({ key }) => key === over.ask.key) ? waiting.value : waiting.value.toSpliced(over.at, 0, over.ask);
        }),
        over: (key: string): boolean => ended.value?.ask.key === key,
        shows: (card: CardUp | undefined): void => {
            up.value = card;
            if (ended.value !== undefined && ended.value.ask.key !== card?.ask.key) {
                drop();
            }
        },
    };
};
