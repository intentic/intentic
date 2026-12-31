import type { BacklogItem, BacklogPace, BacklogSummary } from "@intentic/sandbox-contract/schemas/backlogs";
import { computed, type Ref, watch } from "vue";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { type ProcedureOutput, sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { optimisticUpdate, restoreRows } from "../../../lib/optimistic";
import { queryClient } from "../../../lib/queryPersistence";
import { keepWithinSandbox, pushedKeys, rpcKey } from "../../../lib/queryKeys";
import { backlogsAsking } from "./backlogsAsking";

// The lists worked through in batches (sandbox-contract schemas/backlogs.ts), as the board draws them and sets their pace.
// Pushed by the daemon's `backlogs` files, never polled.

type Listed = ProcedureOutput<`backlogs.list`>;

const refreshed = async (): Promise<void> => {
    await Promise.all(pushedKeys([`backlogs`]).map((queryKey) => queryClient.invalidateQueries({ queryKey })));
};

/** Sets a list's pace, and the one source it is kept to (null: every one). The card shows it as pressed until refused. */
export const setBacklogPace = (id: string, pace: BacklogPace, group?: string | null): Promise<unknown> => {
    const key = rpcKey(`backlogs.list`);
    const set = (backlog: BacklogSummary): BacklogSummary => {
        const { group: before, ...rest } = backlog;
        const kept = group === undefined ? before : (group ?? undefined);
        return { ...rest, pace, ...(kept === undefined ? {} : { group: kept }) };
    };
    return optimisticUpdate<Listed, unknown>(
        key,
        (listed) => ({ ...listed, backlogs: listed.backlogs.map((backlog) => (backlog.id === id ? set(backlog) : backlog)) }),
        () => sandboxRpc.backlogs.pace({ id, pace, ...(group === undefined ? {} : { group }) }),
        {
            settle: true,
            undo: (current, before) => ({ ...current, backlogs: restoreRows<BacklogSummary>((backlog) => backlog.id, [id])(current.backlogs, before.backlogs) }),
        },
    );
};

/** Answers what a list's agent asked: the next batch does these first, or they are left. */
export const answerBacklog = async (id: string, items: readonly string[], go: boolean): Promise<void> => {
    await sandboxRpc.backlogs.answer({ id, items: [...items], go });
    await refreshed();
};

export const useBacklogs = () => {
    const { query } = useSandboxQuery({ ...rpcQuery(`backlogs.list`), enabled: () => supportsRoute(`backlogs.list`) });
    return { backlogs: computed<readonly BacklogSummary[]>(() => query.data.value?.backlogs ?? []) };
};

/** The first `limit` items one list takes next, in that order; a longer read keeps the shorter one's until it is in. */
export const useBacklogNext = (id: () => string, limit: () => number) => {
    const read = rpcQuery(`backlogs.items`, () => ({ id: id(), state: `waiting` as const, limit: limit() }));
    const { query } = useSandboxQuery({ ...read, enabled: () => limit() > 0, placeholderData: keepWithinSandbox(read.queryKey) });
    return { next: computed<readonly BacklogItem[]>(() => query.data.value?.items ?? []) };
};

/** What one list asks its reader, the newest first. */
export const useBacklogAsks = (id: () => string, asked: () => boolean = () => true) => {
    const { query } = useSandboxQuery({ ...rpcQuery(`backlogs.items`, () => ({ id: id(), state: `ask` as const, limit: 200 })), enabled: asked });
    return { asks: computed<readonly BacklogItem[]>(() => query.data.value?.items ?? []) };
};

/** Called once from the shell, so the tile counts them with the board closed. */
export const trackBacklogAsks = (answers: Readonly<Ref<boolean>>): void => {
    const { backlogs } = useBacklogs();
    watch(
        () => (answers.value ? backlogs.value.filter(({ counts }) => counts.ask > 0).length : 0),
        (count) => (backlogsAsking.value = count),
        { immediate: true },
    );
};
