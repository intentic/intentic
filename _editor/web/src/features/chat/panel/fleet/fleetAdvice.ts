import { adviceForSession } from "@intentic/sandbox-contract/schemas/offload";
import { keepPreviousData } from "@tanstack/vue-query";
import { computed, type MaybeRefOrGetter, toValue } from "vue";
import { useSandboxScope } from "../../../../client/sandbox/scope/useSandboxScope";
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
// - Whether this draft may leave this machine at all (GET /offload/fit): its own query, by its provider, harness and
//   conversation, which measures nothing and so answers at once.

// Machines' load moves on a scale of seconds; the daemon re-measures a runner at most this often anyway (fleet-facts.ts).
const POLL_MS = 10_000;

// The advice for one conversation, read while `active` says so and the draft could still be placed: `advice` is this
// draft's, `fleet` the machines' read every draft shares.
export const useFleetAdvice = (of: MaybeRefOrGetter<Conversation>, active: MaybeRefOrGetter<boolean> = true) => {
    const { ready } = useRunners();
    const scope = useSandboxScope();
    const open = computed(() => {
        const conversation = toValue(of);
        return toValue(active) && !conversation.registered.value && conversation.box.value === undefined && ready.value.length > 0;
    });
    // compat(daemon<1.436.0): no GET /offload/fleet; such a daemon answers each draft's advice whole, one read per draft.
    const split = computed(() => scope.supportsRoute(`offload.fleet`));
    const session = () => {
        const conversation = toValue(of);
        return {
            agent: conversation.selection.provider.value,
            harness: conversation.selection.harness.value,
            conversationId: conversation.conversationId,
        };
    };
    const { query: fleetQuery } = useSandboxQuery(
        {
            ...scope.query(`offload.fleet`, undefined, { unpersisted: true, background: true }),
            enabled: computed(() => open.value && split.value),
            // allow(product-polling): runners' load is sampled on their machines, and nothing pushes it; only while the split is open
            refetchInterval: POLL_MS,
        },
        scope.at,
    );
    const { query: fitQuery } = useSandboxQuery(
        {
            ...scope.query(`offload.fit`, session, { unpersisted: true, background: true }),
            enabled: computed(() => open.value && split.value),
            // A model switched on the draft keeps the last answer until the new one lands, a moment later, rather than
            // the strip blinking out and back.
            placeholderData: keepPreviousData,
        },
        scope.at,
    );
    const { query: wholeQuery } = useSandboxQuery(
        {
            ...scope.query(`offload.placement`, session, { unpersisted: true, background: true }),
            enabled: computed(() => open.value && !split.value),
            // allow(product-polling): runners' load is sampled on their machines, and nothing pushes it; only while the strip is open
            refetchInterval: POLL_MS,
        },
        scope.at,
    );
    // Undefined while closed, so a registered conversation never shows a stale verdict from its draft days.
    const fleet = computed(() => {
        if (!open.value) {
            return undefined;
        }
        return split.value ? fleetQuery.data.value : wholeQuery.data.value;
    });
    const advice = computed(() => {
        if (!open.value) {
            return undefined;
        }
        if (!split.value) {
            return wholeQuery.data.value;
        }
        const machines = fleetQuery.data.value;
        const fit = fitQuery.data.value;
        return machines === undefined || fit === undefined ? undefined : adviceForSession(machines, fit.unfit);
    });
    return { advice, fleet, open };
};
