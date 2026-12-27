import { t } from "@intentic/ui/i18n";
import { computed, type Ref, ref, watch } from "vue";
import { agentDisplayTitle } from "../../../../models/agent-status/agentStatus-meta";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { filedOrder } from "../beyondDays";
import type { ViewEvent } from "./boardView";

// Going through what a query found with the keyboard, the caret staying in the field: Enter opens the next match beside the
// board, Shift+Enter the one before it, as a find bar walks a page (2026-12-24: until then Enter did nothing unless the
// query was an id, and reading six candidates was six trips of the pointer). The order is the one the matches are read in,
// the lanes' and then, once it is unfolded, the archive's under them.
//
// A card a query names by its id (idMatch.ts) is the one match there is to open: the lanes lead with it (boardLanes), and
// here it is brought into sight wherever it is drawn, the archive's matches unfolding for one filed there. One card only:
// two cards named whole (two sandboxes can mint the same id) are each marked, and neither is picked for the reader.

export interface FoundHost {
    readonly filter: {
        readonly needle: Readonly<Ref<string>>;
        readonly exact: (agent: FleetAgent) => boolean;
        readonly apart: (agent: FleetAgent) => boolean;
    };
    readonly lanes: {
        // Every card and child row the lanes draw, in drawing order.
        readonly paneOrder: Readonly<Ref<readonly FleetAgent[]>>;
        // The ones among them the query matched, and how many matches the board holds, in words.
        readonly hits: Readonly<Ref<readonly FleetAgent[]>>;
        readonly matchTally: Readonly<Ref<string>>;
        // What the query found in the archive, drawn under the lanes while `beyondVisible`.
        readonly archivedHits: Readonly<Ref<readonly FleetAgent[]>>;
        readonly beyondVisible: Readonly<Ref<boolean>>;
    };
    // The matches off the board are unfolded, so a walk through the results goes on into them.
    readonly unfolded: Readonly<Ref<boolean>>;
    // The card whose chat is on screen: one the reader clicked is where the walk goes on from.
    readonly selected: Readonly<Ref<string | undefined>>;
    readonly move: (event: ViewEvent) => void;
    // Scrolls a card or child row into view once it is drawn (laneMotion).
    readonly reveal: (id: string) => Promise<void>;
    // What a click on the card does (useCardFocus.focusAgent).
    readonly open: (agent: FleetAgent) => void;
}

export const useFoundCard = (host: FoundHost) => {
    const { filter, lanes } = host;
    const found = computed<FleetAgent | undefined>(() => {
        const drawn = lanes.beyondVisible.value ? [...lanes.paneOrder.value, ...lanes.archivedHits.value] : lanes.paneOrder.value;
        const named = drawn.filter(filter.exact);
        return named.length === 1 ? named[0] : undefined;
    });
    const filed = computed(() => found.value !== undefined && lanes.archivedHits.value.includes(found.value));
    // Re-run on every query, not only when the card changes: a new query folds the archive's matches (boardView's
    // `requery`), and the card the query still names must not fold away with them. After the render, so that fold has
    // landed and the card is drawn where it is being scrolled to.
    watch(
        () => [filter.needle.value, found.value?.id] as const,
        ([, id]) => {
            if (id === undefined) {
                return;
            }
            if (filed.value && lanes.beyondVisible.value) {
                host.move({ kind: `unfold` });
                return;
            }
            void host.reveal(id);
        },
        { flush: `post` },
    );
    // The walk: the match it stands on, none until the first step of a query, so the first Enter opens the first match and
    // not the one after whatever chat happens to be on screen.
    const walked = computed(() =>
        lanes.beyondVisible.value && host.unfolded.value
            ? [...lanes.hits.value, ...filedOrder(lanes.archivedHits.value, filter.apart)]
            : lanes.hits.value,
    );
    const standing = ref<string | undefined>(undefined);
    watch(filter.needle, () => {
        standing.value = undefined;
    });
    watch(host.selected, (id) => {
        if (id !== undefined && walked.value.some((agent) => agent.id === id)) {
            standing.value = id;
        }
    });
    // Nowhere until a step is taken, and nothing is put in order to learn it: the walk goes through thousands filed.
    const at = computed(() => (standing.value === undefined ? -1 : walked.value.findIndex((agent) => agent.id === standing.value)));
    // Opens the match `by` steps on, round the end and back to the start; the card a query names whole, whichever way. False
    // when there is nothing to open, so the field knows whether its key did anything.
    const step = (by: 1 | -1): boolean => {
        const count = walked.value.length;
        const from = at.value === -1 && by === -1 ? 0 : at.value;
        const next = found.value ?? walked.value[(from + by + count) % count];
        if (next === undefined) {
            return false;
        }
        standing.value = next.id;
        host.open(next);
        void host.reveal(next.id);
        return true;
    };
    // What the field says of the results: how many there are, and which one the walk stands on.
    const tally = computed(() =>
        at.value === -1 || walked.value.length < 2 ? lanes.matchTally.value : t(`agents.boardLanes.matchAt`, { at: at.value + 1, count: walked.value.length }),
    );
    // What the halo says to a reader who cannot see it.
    const announcement = computed(() =>
        found.value === undefined ? `` : t(`agents.agentsView.foundById`, { title: agentDisplayTitle(found.value) }),
    );
    return { found, step, tally, announcement };
};
