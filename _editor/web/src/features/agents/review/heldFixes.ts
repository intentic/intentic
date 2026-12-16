import type { QueuedFix } from "@intentic/sandbox-contract/schemas/queued-fix";
import { computed, type ComputedRef } from "vue";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { supportsRouteAt } from "../../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { rpcKey, rpcKeyAt } from "../../../lib/queryKeys";
import { queryClient } from "../../../lib/queryPersistence";

// THE QUEUED CONFLICT FIX, AS THE SANDBOX HOLDS IT (contract schemas/queued-fix.ts). A Fix pressed while the agent's turn
// runs is the sandbox's to ask now: it asks the moment that turn ends, whoever is looking, after checking the clash is
// still one a turn can fix, and every window reads the same promise, a reloaded one and another device's included, from
// one list the sandbox pushes (`intents`). This is that list and the two presses on it; queuedFix.ts draws the review's
// "Queued" and "Fixing…" from it and says how one ended.

/** Whether sandbox `at` (the active one, undefined) keeps a queued fix itself; otherwise this window does (queuedFix.ts). */
// compat(daemon<1.454.0): the agents.queueFix route
export const heldFixesOffered = (at: string | undefined): boolean => supportsRouteAt(at, `agents.queueFix`);

const heldKey = (at: string | undefined): unknown[] => (at === undefined ? rpcKey(`agents.queuedFixes`) : rpcKeyAt(at, `agents.queuedFixes`));

/** Every queued fix sandbox `at` holds, waiting or asked, with how the recent ones ended; empty where none is offered. */
export const useHeldFixes = (at: () => string | undefined): ComputedRef<readonly QueuedFix[]> => {
    const { query } = useSandboxQuery({
        queryKey: computed(() => heldKey(at())),
        queryFn: async () => (await sandboxRpc.agents.queuedFixes(undefined, { context: { at: at() } })).fixes,
        enabled: computed(() => heldFixesOffered(at())),
    });
    return computed(() => query.data.value ?? []);
};

/** Whether a queued fix ended without asking, one way or another. */
export const fixEnded = (fix: QueuedFix): boolean => fix.state === `withdrawn` || fix.state === `refused` || fix.state === `failed`;

// The list as a press left it, before the push that says so has been read back.
const amend = (at: string | undefined, change: (fixes: readonly QueuedFix[]) => readonly QueuedFix[]): void => {
    queryClient.setQueryData<readonly QueuedFix[]>(heldKey(at), (fixes) => change(fixes ?? []));
};

/** Queues the fix in sandbox `at` for when the agent's running turn ends; the sandbox replaces whatever stood for it. */
export const queueHeldFix = async (at: string | undefined, id: string): Promise<void> => {
    const queued = await sandboxRpc.agents.queueFix({ id }, { context: { at } });
    amend(at, (fixes) => [...fixes.filter((fix) => fix.agent !== id), queued]);
};

/**
 * Takes back one still waiting, or puts away how one ended: only `fix`, when named, so a press made since stays. One the
 * sandbox would not drop (asking already, or the connection gone) is still on its list, which is read again so the
 * review shows what stands: "Queued" back, or the turn it started.
 */
export const dropHeldFix = async (at: string | undefined, id: string, fix?: string): Promise<void> => {
    amend(at, (fixes) => fixes.filter((held) => held.agent !== id || held.state === `asking` || (fix !== undefined && held.id !== fix)));
    try {
        await sandboxRpc.agents.dropQueuedFix(fix === undefined ? { id } : { id, fix }, { context: { at } });
    } catch {
        await queryClient.invalidateQueries({ queryKey: heldKey(at) });
    }
};
