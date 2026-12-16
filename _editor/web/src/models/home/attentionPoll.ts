import { usePoll } from "@intentic/ui/async";
import { computed, effectScope, type EffectScope, onScopeDispose, shallowReactive, watch } from "vue";
import type { attentionQuery } from "./useAttentionMine";
import { queryClient } from "../../lib/queryPersistence";

// The rail, dock and tiles share one clock. Readers declare only the boxes on screen and how often they need
// them. The clock belongs to the window from the first reader to the last, including when its first reader leaves.
interface AttentionInterest {
    readonly ids: () => readonly string[];
    readonly everyMs: number;
    readonly live: (id: string) => boolean;
    readonly query: typeof attentionQuery;
}

// allow(module-state): the subscriptions of this window, spanning every sandbox, with no readings of their own
const readers = shallowReactive(new Set<AttentionInterest>());
// allow(module-state): the one clock while this window has readers
let clock: EffectScope | undefined;

const startClock = (): void => {
    const plan = computed(() => {
        const boxes = new Map<string, AttentionInterest>();
        for (const reader of readers) {
            for (const id of reader.ids()) {
                if ((boxes.get(id)?.everyMs ?? Infinity) > reader.everyMs) {
                    boxes.set(id, reader);
                }
            }
        }
        return boxes;
    });
    const read = (id: string, fresh: boolean): void => {
        const reader = plan.value.get(id);
        if (reader !== undefined) {
            // The query keeps both the last count and a failed refresh. An asleep sandbox is expected.
            const query = reader.query(id, fresh);
            void queryClient.prefetchQuery({ ...query, staleTime: Math.min(query.staleTime, reader.everyMs - 1) });
        }
    };
    const poll = (): void => {
        for (const id of plan.value.keys()) {
            read(id, false);
        }
    };
    let previous = new Map<string, boolean>();
    watch(
        () => JSON.stringify([...plan.value].map(([id, reader]) => [id, reader.live(id)])),
        () => {
            const now = new Map<string, boolean>();
            for (const [id, reader] of plan.value) {
                const live = reader.live(id);
                now.set(id, live);
                if (!previous.has(id) || (live && !previous.get(id))) {
                    read(id, previous.has(id));
                }
            }
            previous = now;
        },
        { immediate: true },
    );
    watch(
        () => Math.min(...[...plan.value.values()].map((reader) => reader.everyMs)),
        (pace, _, cleanup) => {
            if (Number.isFinite(pace)) {
                // Changing pace retires the old poll's focus listener along with its clock.
                const period = effectScope();
                period.run(() => {
                    // allow(product-polling): remote sandboxes without an event stream, only while on screen
                    usePoll({ everyMs: pace, check: poll, immediate: false, visible: () => plan.value.size > 0 }).start();
                });
                cleanup(() => period.stop());
            }
        },
        { immediate: true },
    );
};

export const followAttention = (interest: AttentionInterest): void => {
    readers.add(interest);
    if (clock === undefined) {
        clock = effectScope(true);
        clock.run(startClock);
    }
    onScopeDispose(() => {
        readers.delete(interest);
        if (readers.size === 0) {
            clock?.stop();
            clock = undefined;
        }
    });
};
