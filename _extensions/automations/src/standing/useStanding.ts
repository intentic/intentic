import { useMutation, useQueryClient } from "@tanstack/vue-query";
import { computed, reactive } from "vue";
import { host } from "../host";
import { type Standing, standingOf } from "./standing";

// The board's own list, read for what conversations armed on themselves (standing.ts). The shell keeps that entry fresh
// while anything reads it, so this asks nothing new; a stop is the board's own press, made from here.

const NO_STANDING: readonly Standing[] = [];
const STALE_MS = 30_000;

export function useStanding() {
    const api = host();
    const queryClient = useQueryClient();
    const queryKey = api.sandbox.readKey(`agents.list`);
    const { query } = api.sandbox.query({
        queryKey,
        queryFn: () => api.sandbox.rpc.agents.list(),
        select: (answer): readonly Standing[] => standingOf(answer.agents),
        staleTime: STALE_MS,
    });
    // A loop told to stop still runs the round it is in, so its row stays until that round ends: these are the ones
    // pressed, which say so in place of the press.
    const ending = reactive(new Set<string>());
    const stop = useMutation({
        mutationFn: async (standing: Standing): Promise<unknown> =>
            standing.kind === `watch`
                ? api.sandbox.rpc.agents.stopWatching({ id: standing.conversationId, watchId: standing.watchId })
                : api.sandbox.rpc.loops.stop({ conversationId: standing.conversationId }),
        onSuccess: async (_answer, standing) => {
            if (standing.kind === `loop`) {
                ending.add(standing.key);
            }
            await queryClient.invalidateQueries({ queryKey });
        },
    });
    return {
        standing: computed<readonly Standing[]>(() => query.data.value ?? NO_STANDING),
        stop,
        ending,
        open: (standing: Standing): void => api.chat.openAgent(standing.conversationId),
    };
}
