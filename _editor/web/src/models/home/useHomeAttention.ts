import type { SandboxSummary } from "@intentic/api-contract";
import { useQueries } from "@tanstack/vue-query";
import { computed, type Ref, watch } from "vue";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { sandboxScopeOf } from "../../client/sandbox/scope/useSandboxScope";
import { sleepOfSandbox } from "../../client/sandbox/wake/sandboxAnswer";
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
    // While its reader is looked at, for a reader whose readings are drawn somewhere besides this page (onScreen.ts
    // `mirrored`); else while this page is on screen.
    readonly shown?: Readonly<Ref<boolean>>;
}

export interface AttentionSource {
    readonly sandboxes: Readonly<Ref<readonly SandboxSummary[]>>;
    // Whether a live connection proves the sandbox awake (its scope's `reachable`: the active one's, while connected).
    readonly reachable: (id: string) => boolean;
    readonly onScreen: Readonly<Ref<boolean>>;
    // `fresh` asks the daemon again even when another reader of the same entry has just asked.
    readonly read: (id: string, fresh: boolean) => Promise<{ readonly needsYou: number; readonly working?: number }>;
    // Asks the platform for the account's list again; its own cache answers when it was asked a moment ago.
    readonly relist?: () => void;
}

// Each sandbox's read through its scope (client/sandbox/scope), as one cache entry: Home's rail, the sandbox rail's door to
// Home and each tile's badge (useAttentionMine.ts) all read the entry `agents.attentionMine` keys for that sandbox, so a
// read one of them made a moment ago answers the others instead of a second call.
const attentionSource = (): AttentionSource => {
    const { sandboxes, list } = useSandbox();
    return {
        sandboxes,
        reachable: (id) => sandboxScopeOf(id).reachable.value,
        onScreen,
        read: (id, fresh) => attentionRead(sandboxScopeOf(id), fresh),
        // allow(silent-catch): the list is best effort here; the read's own failure is what the tile already says
        relist: () => void Promise.resolve().then(() => list()).catch(() => undefined),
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
export function useHomeAttention({ everyMs = 15_000, skip = () => undefined, shown }: AttentionPace = {}, source: AttentionSource = attentionSource()) {
    const ids = computed(() => switchableSandboxes(source.sandboxes.value).map((box) => box.id).filter((id) => id !== skip()));
    const query = (id: string, fresh: boolean) => attentionQuery(id, fresh, source.read);
    const looked = shown ?? source.onScreen;
    followAttention({ ids: () => (looked.value ? ids.value : []), everyMs, live: source.reachable, query });
    const reads = useQueries(
        { queries: computed(() => ids.value.map((id) => ({ ...query(id, false), enabled: false }))) },
        queryClient,
    );
    const readings = computed(() => {
        const found = new Map<string, AttentionReading>();
        for (const [index, id] of ids.value.entries()) {
            const reading = readingOf(reads.value[index], source.reachable(id));
            if (reading !== undefined) {
                found.set(id, reading);
            }
        }
        return found;
    });
    // ONE THAT STOPPED ANSWERING HAS USUALLY FALLEN ASLEEP, which only the platform's list can say, and nothing asks for that
    // list again while the reader sits still: until 2026-12-21 a sandbox that went to sleep under a rail left on screen was
    // drawn on it as a broken one, and stayed so. So each failed read of a box the list calls awake asks for the list, as
    // the across-sandboxes store does (acrossSandboxes.ts `withFreshPlacement`).
    const silences = computed(() => {
        const rows = new Map(source.sandboxes.value.map((box) => [box.id, box]));
        return ids.value
            .filter((id) => {
                const row = rows.get(id);
                return row !== undefined && sleepOfSandbox(row) === undefined && readings.value.get(id)?.unreachable === true;
            })
            .map((id) => `${id}@${reads.value[ids.value.indexOf(id)]?.errorUpdatedAt ?? 0}`)
            .join(` `);
    });
    watch(silences, (now) => (now === `` ? undefined : source.relist?.()), { immediate: true });
    return readings;
}
