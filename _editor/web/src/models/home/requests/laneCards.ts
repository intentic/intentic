import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { usePollWhile } from "@intentic/ui/async";
import { computed, type ComputedRef, onScopeDispose, watch } from "vue";
import { onScreen } from "../../../workbench/window/onScreen";
import { agentById } from "../../fleet/useAgents-fleet";
import { otherBoxes, readFleetAt, subscribe } from "../../sandbox/live/fleetAcross";
import { type HomeLane, laneOpen } from "./homeLanes";

// WHAT A PIECE OF WORK IS DOING THIS MOMENT, read where it runs: the card of its conversation, on this sandbox's roster or
// on the other sandbox's own. The task's standing (asked, blocked, finished, landed) is pushed to this sandbox and lives on
// the lane; only the passing detail is read here, straight from the sandbox doing the work, and nothing keeps it.

// How often a sandbox with work under way is read while somebody watches: a step takes a few seconds, and a slower read
// would show one long over.
const READ_MS = 5_000;

type Card = Pick<AgentSummary, `activity` | `startedAt`>;

/** The card of a lane's conversation, wherever it lives; nothing until that sandbox answered. */
export const useLaneCards = (lanes: ComputedRef<readonly HomeLane[]>): ((lane: HomeLane) => Card | undefined) => {
    const working = computed(() => [...new Set(lanes.value.flatMap((lane) => (lane.sandbox?.id !== undefined && lane.stage === `working` ? [lane.sandbox.id] : [])))]);
    // What was pushed about the work moved, so its card did too: read then, ahead of the clock.
    const moves = computed(() => lanes.value.filter((lane) => lane.sandbox !== undefined && laneOpen(lane)).map((lane) => `${lane.id}:${lane.stage}:${lane.workers}`).join(`,`));
    const read = async (): Promise<void> => {
        await Promise.all(working.value.map((id) => readFleetAt(id)));
    };
    // allow(product-polling): other sandboxes, to which this window holds no event stream; only while work runs there and is on screen
    usePollWhile(() => working.value.length > 0, { everyMs: READ_MS, visible: onScreen, check: read });
    watch(moves, () => void read());

    // The store reads only while somebody holds it.
    let release: (() => void) | undefined;
    watch(
        () => working.value.length > 0,
        (on) => {
            release?.();
            release = on ? subscribe() : undefined;
        },
        { immediate: true },
    );
    onScopeDispose(() => release?.());

    return (lane) => {
        const { conversationId, sandbox } = lane;
        if (conversationId === undefined) {
            return undefined;
        }
        return sandbox === undefined ? agentById(conversationId) : otherBoxes.value.find((box) => box.sandbox.id === sandbox.id)?.agents.find((agent) => agent.id === conversationId);
    };
};
