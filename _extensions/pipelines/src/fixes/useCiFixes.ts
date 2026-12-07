import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { useQueryClient } from "@tanstack/vue-query";
import { computed, type Ref } from "vue";
import { host } from "../host";

// Fix agents already started, read off the fleet: no store needed since a fix conversation's id is derived from the run
// it fixes, so matching a row to its agent is a lookup by id, not a record that can drift. A failing main line names its one
// fixer outright (`fixer`), an id no later run derives, so the roster is handed on whole and every reader looks up only
// the ids it owns (fixesByRun, mainFailuresOf). Queries only when there is a failed run or a failing main line to ask about.

// The shell writes every roster frame from its event stream into this same `agents.list` entry (useAgents-registry.ts),
// reconnect snapshot included, so a fix starting, moving or ending shows the moment the daemon says so, wherever it was
// started. Nothing here polls (2026-12-07; until then 15 s while a fix moved and 30 s at rest, the fallback for a frame
// missed across a reconnect, which the reconnect's own snapshot now covers).

export function useCiFixes(enabled: Ref<boolean>) {
    const api = host();
    const queryClient = useQueryClient();
    const queryKey = computed(() => api.sandbox.readKey(`agents.list`));

    const { query } = api.sandbox.query({
        queryKey,
        enabled,
        // The fleet's own entry, the shell's roster read included, so a fix started here shows on the board at once.
        queryFn: () => api.sandbox.rpc.agents.list(),
        select: (answer): AgentSummary[] => answer.agents,
    });

    return {
        agents: computed<readonly AgentSummary[]>(() => query.data.value ?? []),
        // Called the moment a fix starts, so the row doesn't still offer to start what it just started.
        invalidate: (): Promise<void> => queryClient.invalidateQueries({ queryKey: queryKey.value }),
    };
}
