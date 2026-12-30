import type { AuditQuery, AuditRecord } from "@intentic/sandbox-contract/schemas/audit";
import { useQueryClient } from "@tanstack/vue-query";
import { computed, type MaybeRefOrGetter, ref, toValue, watch } from "vue";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { saveBlob } from "../../../lib/files/saveBlob";
import { rpcKey } from "../../../lib/queryKeys";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";

// The audit trail through the daemon's /audit routes, owner and maintainers only (the daemon refuses anyone else).
// The first page is a query keyed by the filters; older pages are fetched on asking and appended, since a trail two
// years long is never read whole.

export type AuditFilters = Pick<AuditQuery, "action" | "actor" | "from" | "to">;

// Fifty, not the daemon's hundred: a page is a couple of days of an ordinary sandbox, which is what a reader scans
// before they reach for the filter, and "Show older" is one press under the last day.
const PAGE = 50;

export function useAuditLog(filters: MaybeRefOrGetter<AuditFilters>) {
    const input = computed(() => {
        const { action, actor, from, to } = toValue(filters);
        const read: AuditQuery = { limit: PAGE };
        if (from !== undefined) {
            read.from = from;
        }
        if (to !== undefined) {
            read.to = to;
        }
        if (action !== undefined) {
            read.action = action;
        }
        if (actor !== undefined && actor !== ``) {
            read.actor = actor;
        }
        return read;
    });
    const { query, error, loaded } = useSandboxQuery(rpcQuery(`audit.list`, input, { unpersisted: true }));
    const older = ref<AuditRecord[]>([]);
    const olderNext = ref<number>();
    const loadingOlder = ref(false);
    // A new filter starts the list again from its newest page.
    watch(input, () => {
        older.value = [];
        olderNext.value = undefined;
    });
    const next = computed(() => (older.value.length > 0 ? olderNext.value : query.data.value?.next));
    const records = computed<AuditRecord[]>(() => [...(query.data.value?.records ?? []), ...older.value]);
    const loadOlder = async (): Promise<void> => {
        const before = next.value;
        if (before === undefined || loadingOlder.value) {
            return;
        }
        loadingOlder.value = true;
        const asked = input.value;
        try {
            const page = await sandboxRpc.audit.list({ ...asked, before });
            // The filter changed while this page was on its way: it belongs to a list no longer drawn.
            if (input.value !== asked) {
                return;
            }
            older.value = [...older.value, ...page.records];
            olderNext.value = page.next;
        } finally {
            loadingOlder.value = false;
        }
    };
    // Asks a list that could not be read again.
    const retry = computed(() => (loaded.value.state === `failed` ? loaded.value.retry : undefined));
    return { records, error, retry, isLoading: query.isLoading, hasOlder: computed(() => next.value !== undefined), loadingOlder, loadOlder };
}

// The chain check reads every record kept, so it runs when the page opens and again on asking, never on a timer.
export function useAuditVerify() {
    const queryClient = useQueryClient();
    const { query, error } = useSandboxQuery(rpcQuery(`audit.verify`, undefined, { unpersisted: true }));
    return {
        verdict: computed(() => query.data.value),
        error,
        isChecking: computed(() => query.isFetching.value),
        recheck: (): Promise<void> => queryClient.invalidateQueries({ queryKey: rpcKey(`audit.verify`) }),
    };
}

export function useAuditStatus() {
    const { query } = useSandboxQuery(rpcQuery(`audit.status`, undefined, { unpersisted: true }));
    return computed(() => query.data.value);
}

// Saves a period's records as the JSON Lines file the daemon wrote, exactly as stored, so the hashes still check out
// for whoever receives it.
export const downloadAudit = async (from: number, to: number): Promise<number> => {
    const exported = await sandboxRpc.audit.export({ from, to });
    saveBlob(new Blob([exported.jsonl], { type: `application/x-ndjson;charset=utf-8` }), exported.filename);
    return exported.count;
};
