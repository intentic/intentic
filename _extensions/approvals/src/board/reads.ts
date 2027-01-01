import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { computed, type ComputedRef } from "vue";
import { host } from "../host";
import { approvalsQuery } from "../useApprovals";
import { hookRequestsQuery } from "../useHookRequests";
import type { QueueSnapshot } from "./asks";

// Held wakes, of which only the files nobody can read are this queue's to name: the board draws the rest itself.
const heldWakesQuery = () => ({ queryKey: host().sandbox.readKey(`automations.pendingList`), queryFn: () => host().sandbox.rpc.automations.pendingList() });

/**
 * The reads the board's cards and rows are drawn from, standing for as long as the scope they are made in: the daemon's
 * `approvals` push reads all three again, so an agent that is through with a failure brings its card back at once. Until
 * 2027-01-01 they were a poll woken by the queue's files and every ten minutes, and the page was what followed the push.
 * The keys are computed, to follow a switch of sandbox.
 */
export const queueReads = (): ComputedRef<QueueSnapshot> => {
    const { sandbox } = host();
    // Refused below maintainer, where there is no yes to give.
    const maintains = computed(() => tierAtLeast(sandbox.role(), `maintainer`));
    const { query: list } = sandbox.query({ ...approvalsQuery(), queryKey: computed(() => approvalsQuery().queryKey) });
    const { query: hooks } = sandbox.query({ ...hookRequestsQuery(), queryKey: computed(() => hookRequestsQuery().queryKey), enabled: maintains });
    const { query: wakes } = sandbox.query({ ...heldWakesQuery(), queryKey: computed(() => heldWakesQuery().queryKey), enabled: maintains });
    return computed(() => ({
        list: list.data.value,
        ...(maintains.value ? { hooks: hooks.data.value, unreadableWakes: wakes.data.value?.unreadable } : {}),
    }));
};
