import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { sandboxScopeOf } from "../../client/sandbox/scope/sandboxScopeOf";
import type { ProcedureOutput } from "../../client/sandbox/sandboxRpc";
import { perSandbox } from "../../client/sandbox/scope/perSandbox";
import { AMBIENT_READ, UNPERSISTED } from "../../lib/queryPersistence";
import { followAttention } from "./attentionPoll";
import { onScreen } from "../../workbench/window/onScreen";

// HOW MUCH ONE SANDBOX HOLDS FOR ITS READER, as its Home tile's badge counts it. The same cache entry useHomeAttention.ts
// reads for that sandbox, so a tile and the rail around it ask the daemon once between them.

// Between two reads while a tile is on screen: Home's own pace (useHomeAttention.ts).
const ATTENTION_EVERY_MS = 15_000;

// How long one reader's answer serves another without asking again: just under a poll, so two readers on the same pace
// share each read and a slower one (the sandbox rail's door to Home) rides the faster one's.
const ATTENTION_SHARED_MS = ATTENTION_EVERY_MS - 1_000;

// Memory only, as these counts always were: a tile never paints a count from before the page loaded.
export const attentionKey = (id: string): unknown[] => sandboxScopeOf(id).key(`agents.attentionMine`, undefined, UNPERSISTED);

type Attention = ProcedureOutput<`agents.attentionMine`>;

// The last call made to each sandbox, answered or not. Every reader's fetch goes through it (attentionRead), so within
// ATTENTION_SHARED_MS of one call every other reader takes its outcome, a failure included: an asleep sandbox is asked
// once a poll, however many readers it has, where a failure alone would leave the cache entry stale and let each reader
// call again.
interface LastCall {
    at: number;
    answer: Promise<Attention> | undefined;
}
const lastCall = perSandbox((): LastCall => ({ at: 0, answer: undefined }));

/**
 * One read of sandbox `id`'s attention, or the outcome of the call another reader made less than ATTENTION_SHARED_MS
 * ago; `fresh` asks again regardless (a connection that just came up).
 */
export const attentionRead = (id: string, fresh = false): Promise<Attention> => {
    const last = lastCall.of(id);
    const now = Date.now();
    if (!fresh && last.answer !== undefined && now - last.at < ATTENTION_SHARED_MS) {
        return last.answer;
    }
    last.at = now;
    last.answer = sandboxScopeOf(id).rpc.agents.attentionMine();
    return last.answer;
};

// What every read of the entry carries: an ambient glance at another sandbox, never retried or reported when it sleeps
// (queryPersistence.ts AMBIENT_READ), whichever reader made it.
const ATTENTION_QUERY = { meta: AMBIENT_READ, retry: false } as const;

// `read` is a parameter for a reader that brings its own (useHomeAttention.ts's source), which answers no more than this.
type ReadCount = (id: string, fresh: boolean) => Promise<{ readonly needsYou: number; readonly working?: number }>;
export const attentionQuery = (id: string, fresh: boolean, read: ReadCount = attentionRead) => ({
    ...ATTENTION_QUERY,
    queryKey: attentionKey(id),
    queryFn: () => read(id, fresh),
    staleTime: fresh ? 0 : ATTENTION_SHARED_MS,
});

export const useAttentionMine = (id: string) => {
    const scope = sandboxScopeOf(id);
    followAttention({
        ids: () => (onScreen.value && (scope.at() !== undefined || scope.reachable.value) ? [id] : []),
        everyMs: ATTENTION_EVERY_MS,
        live: () => scope.reachable.value,
        query: attentionQuery,
    });
    return useSandboxQuery(
        {
            ...scope.query(`agents.attentionMine`, undefined, { unpersisted: true }),
            ...ATTENTION_QUERY,
            queryFn: () => attentionRead(id),
            staleTime: ATTENTION_SHARED_MS,
            // Asked only while a window shows it, as Home's readings are.
            enabled: onScreen,
        },
        scope.at,
    );
};
