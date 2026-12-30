import type { ApprovalFix, ApprovalFixPress, ApprovalMaker, ApprovalsList, ApprovalSummary, ApprovalUpsert, PostLimit } from "@intentic/sandbox-contract/schemas/approvals";
import { useMutation, useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";
import { host } from "./host";

// The sandbox's approvals queue (.intentic/config/approvals/): the agent creates items via its file tools, this is the
// owner's side. `save` upserts by id (approve/edit/retry are a re-post with one field changed); `remove` rejects. The
// manifest wires that directory to the name `approvals`, which the host's table of pushed reads turns into this read's
// key, so a mid-conversation proposal appears without a poll.

export const approvalsQuery = () => ({
    queryKey: host().sandbox.readKey(`approvals.list`),
    queryFn: (): Promise<ApprovalsList> => host().sandbox.rpc.approvals.list(),
});

export function useApprovals() {
    const api = host();
    const queryClient = useQueryClient();
    const spec = approvalsQuery();
    const { query, error, loaded } = api.sandbox.query(spec);
    const invalidate = (): Promise<void> => queryClient.invalidateQueries({ queryKey: spec.queryKey });

    const save = useMutation({
        // (2026-11-28) An approve may carry a passkey's assertion (passkeyApprove.ts), which the daemon keeps off the file.
        mutationFn: (approval: ApprovalUpsert) => api.sandbox.rpc.approvals.upsert(approval),
        onSuccess: invalidate,
    });
    const remove = useMutation({
        mutationFn: (id: string) => api.sandbox.rpc.approvals.remove({ id }),
        onSuccess: invalidate,
    });
    // An agent on what stopped a failed one; the item itself stays as it is.
    const fix = useMutation({
        mutationFn: (press: ApprovalFixPress) => api.sandbox.rpc.approvals.fix(press),
        onSuccess: invalidate,
    });

    const approvals = computed<ApprovalSummary[]>(() => query.data.value?.approvals ?? []);
    const invalid = computed<string[]>(() => query.data.value?.invalid ?? []);
    // What the daemon holds each post to; none from one before 2026-12-28, which refused no post for its length.
    const limits = computed<Readonly<Record<string, PostLimit>>>(() => query.data.value?.postLimits ?? {});
    // The agents on what failed; none at all from a daemon before 2026-12-30, which has no way to put one on it.
    const fixes = computed<Readonly<Record<string, ApprovalFix>> | undefined>(() => query.data.value?.fixes);

    // The chat behind each; none from a daemon before 2026-12-30.
    const madeIn = computed<Readonly<Record<string, ApprovalMaker>>>(() => query.data.value?.madeIn ?? {});

    return {
        approvals,
        invalid,
        limits,
        fixes,
        madeIn,
        error,
        loaded,
        save,
        remove,
        fix,
        // The queue's re-read, for work that outlives the page: the cache it refreshes does too.
        reread: invalidate,
    };
}
