import type { BoardSnippet } from "../useAgentFilter";
import type { WorkflowRun } from "@intentic/sandbox-contract/schemas/workflows";
import { composingKey } from "@intentic/ui/keys";
import { computed, type Ref } from "vue";
import { agentDisplayTitle } from "../../../../models/agent-status/agentStatus-meta";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { type FoundHost, useFoundCard } from "./foundCard";
import { useResultsScroll } from "./resultsScroll";

// The board as a query's results: what the field says and what its keys do, what the rows that are no agent's card mark
// and quote, and where the board and its lanes stand scrolled. Which cards those results are is the lanes' (boardLanes.ts, laneHits.ts).

export interface BoardSearchHost extends FoundHost {
    readonly filter: FoundHost[`filter`] & {
        readonly active: Readonly<Ref<boolean>>;
        readonly matchCase: Readonly<Ref<boolean>>;
        readonly snippetOf: (agent: FleetAgent) => BoardSnippet | undefined;
        // Has the board read the words the field holds now (queryPace.ts).
        readonly catchUp: () => void;
    };
    readonly lanes: FoundHost[`lanes`] & { readonly foundStep: (run: WorkflowRun) => FleetAgent | undefined };
    // What of the board can be scrolled (laneBox.scrollersIn).
    readonly scrollers: () => readonly HTMLElement[];
    readonly mobile: Readonly<Ref<boolean>>;
}

export const useBoardSearch = (host: BoardSearchHost) => {
    const { filter, lanes, mobile } = host;
    const { found, step, tally, announcement } = useFoundCard(host);
    useResultsScroll(host.scrollers, filter.needle, filter.active);
    // On to the next match, or back to the one before; whether there was one.
    const walk = (by: 1 | -1): boolean => {
        // An Enter right behind the last letter means the word it ended, not the one the board was still reading.
        filter.catchUp();
        return (!mobile.value || found.value !== undefined) && step(by);
    };
    return {
        tally,
        announcement,
        walk,
        // The filter as a row that marks its own words takes it (WorkflowRunCard, HeldWakeCard): nothing while there is no query.
        marked: computed(() => ({ query: filter.active.value ? filter.needle.value : ``, matchCase: filter.matchCase.value })),
        // The step of a run the query was found in, as its card quotes it.
        stepOf: (run: WorkflowRun): { step?: string; stepMatch?: BoardSnippet } => {
            const by = lanes.foundStep(run);
            return by === undefined ? {} : { step: agentDisplayTitle(by), stepMatch: filter.snippetOf(by) };
        },
        // A key that confirms an IME composition is the composition's, not a request to open anything. A phone opens a match over
        // the board, so there is no walking them: only a card the query names by its id opens, else its Enter puts the keyboard away.
        onFieldStep: (event: KeyboardEvent, by: 1 | -1): void => {
            if (!composingKey(event) && walk(by)) {
                event.preventDefault();
            }
        },
    };
};
