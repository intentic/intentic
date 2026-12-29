import { adviceForSession } from "@intentic/sandbox-contract/schemas/offload";
import { keepPreviousData } from "@tanstack/vue-query";
import { computed, type MaybeRefOrGetter, toValue, watch } from "vue";
import { rpcQuery } from "../../../../client/sandbox/rpcQuery";
import { useSandboxQuery } from "../../../../client/sandbox/useSandboxQuery";
import { useRunners } from "../../../../models/sandbox/devices/useRunners";
import type { Conversation } from "../../../../models/conversations/session/conversation";

// The fleet advice for one draft (settings `offload.sessions`): which machine a new chat should start on while this one
// is busy. Read only while the conversation is still a draft on this sandbox with runners to go to, since placement
// latches with its first turn, and from two reads joined as the daemon joins them (schemas/offload.ts adviceForSession):
//
// - How full every machine is (GET /offload/fleet): one query, keyed by nothing of the draft, which every composer and
//   placement menu open at once shares. Two drafts therefore never disagree about this machine, and a draft opened
//   later draws at once from what is already read instead of waiting on a read of its own.
// - What of this draft's own keeps it off the runners, or off one of them (GET /offload/fit): its own query, by its
//   provider, harness and conversation, which measures nothing and so answers at once.

// Machines' load moves on a scale of seconds; the daemon re-measures a runner at most this often anyway (fleet-facts.ts).
const POLL_MS = 10_000;

// The advice for one conversation, read while the draft could still be placed: `advice` is this
// draft's, `fleet` the machines' read every draft shares. `wanted` holds both reads to while it is true.
export const useFleetAdvice = (of: MaybeRefOrGetter<Conversation>, wanted: () => boolean = () => true) => {
    const { ready } = useRunners();
    const open = computed(() => {
        const conversation = toValue(of);
        return wanted() && !conversation.registered.value && conversation.box.value === undefined && ready.value.length > 0;
    });
    const session = () => {
        const conversation = toValue(of);
        return {
            agent: conversation.selection.provider.value,
            harness: conversation.selection.harness.value,
            conversationId: conversation.conversationId,
        };
    };
    const { query: fleetQuery } = useSandboxQuery({
        ...rpcQuery(`offload.fleet`, undefined, { unpersisted: true, background: true }),
        enabled: open,
        // allow(product-polling): runners' load is sampled on their machines, and nothing pushes it; only while the strip is open
        refetchInterval: POLL_MS,
    });
    const { query: fitQuery } = useSandboxQuery({
        ...rpcQuery(`offload.fit`, session, { unpersisted: true, background: true }),
        enabled: open,
        // A model switched on the draft keeps the last answer until the new one lands, a moment later, rather than
        // the strip blinking out and back.
        placeholderData: keepPreviousData,
    });
    // A runner back on another build may use a sign-in the one before could not, and one back at all is no longer away.
    watch(
        () => ready.value.map(({ id, version, parity }) => [id, version, parity].join(` `)).join(`,`),
        () => {
            if (open.value) {
                void fitQuery.refetch();
                void fleetQuery.refetch();
            }
        },
    );
    // Undefined while closed, so a registered conversation never shows a stale verdict from its draft days.
    const fleet = computed(() => (open.value ? fleetQuery.data.value : undefined));
    const advice = computed(() => {
        if (!open.value) {
            return undefined;
        }
        const machines = fleetQuery.data.value;
        const fit = fitQuery.data.value;
        return machines === undefined || fit === undefined ? undefined : adviceForSession(machines, fit);
    });
    // The machines read again now, for what just changed one of them.
    const refresh = (): void => {
        if (open.value) {
            void fleetQuery.refetch();
        }
    };
    return { advice, fleet, open, refresh };
};
