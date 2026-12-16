import type { SandboxSummary } from "@intentic/api-contract";
import { useQueries } from "@tanstack/vue-query";
import { computed, type Ref } from "vue";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { sandboxScopeOf } from "../../client/sandbox/scope/useSandboxScope";
import { queryClient } from "../../lib/queryPersistence";
import { onScreen } from "../../workbench/window/onScreen";
import { switchableSandboxes } from "../sandbox/live/roster";
import { mergeAttention, type AttentionReading } from "./homeFacts";
import { followAttention } from "./attentionPoll";
import { attentionQuery, attentionRead } from "./useAttentionMine";

export interface AttentionPace {
    // Between two reads of every box. Home's rail is the page being looked at, so it reads often; the sandbox rail's door
    // to Home (shell/rail/OtherSandboxes.vue) is ambient awareness, and reads at the across-sandboxes store's slow pace.
    readonly everyMs?: number;
    // A box not to ask: the one the shell is inside, whose own tiles already carry its counts.
    readonly skip?: () => string | undefined;
}

export interface AttentionSource {
    readonly sandboxes: Readonly<Ref<readonly SandboxSummary[]>>;
    // Whether a live connection proves the sandbox awake (its scope's `reachable`: the active one's, while connected).
    readonly reachable: (id: string) => boolean;
    readonly onScreen: Readonly<Ref<boolean>>;
    // `fresh` asks the daemon again even when another reader of the same entry has just asked.
    readonly read: (id: string, fresh: boolean) => Promise<{ readonly needsYou: number; readonly working?: number }>;
}

// Each sandbox's read through its scope (client/sandbox/scope), as one cache entry: Home's rail, the sandbox rail's door to
// Home and each tile's badge (useAttentionMine.ts) all read the entry `agents.attentionMine` keys for that sandbox, so a
// read one of them made a moment ago answers the others instead of a second call.
const attentionSource = (): AttentionSource => {
    const { sandboxes } = useSandbox();
    return {
        sandboxes,
        reachable: (id) => sandboxScopeOf(id).reachable.value,
        onScreen,
        read: (id, fresh) => attentionRead(sandboxScopeOf(id), fresh),
    };
};

interface QueryReading {
    readonly data: { readonly needsYou: number; readonly working?: number } | undefined;
    readonly errorUpdatedAt: number;
    readonly isError: boolean;
}

const readingOf = (result: QueryReading | undefined, live: boolean): AttentionReading | undefined => {
    if (result === undefined || (result.data === undefined && result.errorUpdatedAt === 0)) {
        return undefined;
    }
    const last = mergeAttention(undefined, result.data);
    const reading = result.isError ? mergeAttention(last, undefined) : last;
    // A live connection proves its sandbox awake even if an old request fails after the wake.
    return live && reading.unreachable ? { ...reading, unreachable: false } : reading;
};

// The query is the only copy of each count. Even a refresh by a tile (or another window) updates every surface.
export function useHomeAttention({ everyMs = 15_000, skip = () => undefined }: AttentionPace = {}, source: AttentionSource = attentionSource()) {
    const ids = computed(() => switchableSandboxes(source.sandboxes.value).map((box) => box.id).filter((id) => id !== skip()));
    const query = (id: string, fresh: boolean) => attentionQuery(id, fresh, source.read);
    followAttention({ ids: () => (source.onScreen.value ? ids.value : []), everyMs, live: source.reachable, query });
    const reads = useQueries(
        { queries: computed(() => ids.value.map((id) => ({ ...query(id, false), enabled: false }))) },
        queryClient,
    );
    return computed(() => {
        const shown = new Map<string, AttentionReading>();
        for (const [index, id] of ids.value.entries()) {
            const reading = readingOf(reads.value[index], source.reachable(id));
            if (reading !== undefined) {
                shown.set(id, reading);
            }
        }
        return shown;
    });
}
