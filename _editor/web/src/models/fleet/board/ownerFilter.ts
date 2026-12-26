import { recall, remember, useRemembered } from "@intentic/ui";
import { onScopeDispose } from "vue";

const KEPT_AS = `board.owner`;

// The board's owner filter: one address, the reader's own for Mine, `undefined` for everybody's. The page's rather than the
// board's, so a press on the Agents tile can widen it (attentionOutside.ts); per sandbox, since the address can name a member
// of this board only; for the working day, since it hides other people's work.
// allow(module-state): kept per sandbox by the kit's store, which reads the open one's again on a switch
export const ownerFilter = useRemembered<string | undefined>(KEPT_AS, undefined, `filter`);

/** The board's to call as it opens. A page may stay open for days, so how long the choice is kept counts from when the board was last on screen. */
export const holdOwnerFilter = (): void => {
    if (recall(KEPT_AS, `filter`) === undefined) {
        ownerFilter.value = undefined;
    }
    onScopeDispose(() => remember(KEPT_AS, `filter`, ownerFilter.value));
};
