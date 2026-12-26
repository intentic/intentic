import type { BlockView, InputSeen } from "@intentic/sandbox-contract/schemas/blocks";
import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { useMutation, useQueryClient } from "@tanstack/vue-query";
import { computed, type Ref } from "vue";
import { blocksQuery } from "../firstReads";
import { host } from "../host";

// What no agent is started on by itself, as the daemon holds it (GET /blocks), and what each block stopped, read when its
// row opens. The daemon pushes `blocks` on every change and every stop, so neither is polled.

const NO_BLOCKS: readonly BlockView[] = [];
const NO_INPUTS: readonly InputSeen[] = [];
// The stopped ones a row lists: the newest say what the block is catching, and its count says the rest.
const STOPPED_SHOWN = 8;

export function useBlocks() {
    const api = host();
    const queryClient = useQueryClient();
    const read = blocksQuery();
    const { queryKey } = read;
    const { query } = api.sandbox.query({ ...read, select: (answer): readonly BlockView[] => answer.blocks });
    const onSuccess = () => queryClient.invalidateQueries({ queryKey });
    return {
        blocks: computed<readonly BlockView[]>(() => query.data.value ?? NO_BLOCKS),
        // Whether this reader may end or keep one: the daemon floors both.
        mayChange: computed(() => tierAtLeast(api.sandbox.role(), `maintainer`)),
        keep: useMutation({ mutationFn: (id: string) => api.sandbox.rpc.blocks.keep({ id }), onSuccess }),
        lift: useMutation({ mutationFn: (input: { readonly id: string; readonly handOver?: boolean }) => api.sandbox.rpc.blocks.lift(input), onSuccess }),
    };
}

/** What one block stopped, the newest first, one line for each thing however often it came. */
export function useStopped(block: () => BlockView, open: () => boolean) {
    const api = host();
    const wanted = computed(() => open() && block().stopped > 0 && tierAtLeast(api.sandbox.role(), `maintainer`));
    const { query } = api.sandbox.query({
        queryKey: computed(() => api.sandbox.readKey(`blocks.inputs`, { block: block().id, limit: 50 })),
        queryFn: () => api.sandbox.rpc.blocks.inputs({ block: block().id, limit: 50 }),
        select: (answer): readonly InputSeen[] => answer.inputs.filter((input, at, all) => all.findIndex((other) => (other.url ?? other.id) === (input.url ?? input.id)) === at).slice(0, STOPPED_SHOWN),
        enabled: wanted,
    });
    return { stopped: computed<readonly InputSeen[]>(() => query.data.value ?? NO_INPUTS) } satisfies { stopped: Ref<readonly InputSeen[]> };
}
