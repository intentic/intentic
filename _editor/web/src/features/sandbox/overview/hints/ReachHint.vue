<!-- THE CONNECTIONS, DRAWN: one bar of them all by the state they are in, what needs a look first, and each state's count. -->
<script setup lang="ts">
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { toneDot } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { FIGURE } from "../../../../components/explainerAtoms";
import { type ConnectionState, connectionState } from "../../../../models/capabilities/connections";
import HintCard from "../../../../components/hint/HintCard.vue";

const { connections } = defineProps<{ connections: readonly CapabilitySummary[] }>();

const t = useT();
const states = computed(() => {
    const byLabel = new Map<string, { state: ConnectionState; count: number }>();
    for (const each of connections) {
        const state = connectionState(each.kind, each);
        const held = byLabel.get(state.label);
        byLabel.set(state.label, { state, count: (held?.count ?? 0) + 1 });
    }
    return [...byLabel.values()].toSorted((a, b) => a.state.rank - b.state.rank || b.count - a.count);
});
</script>

<template>
    <HintCard :title="t(`sandbox.sandboxOverview.reachCount`, { count: connections.length }, connections.length)">
        <figure v-if="states.length > 0" :class="FIGURE">
            <div class="flex h-2 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
                <span v-for="{ state, count } in states" :key="state.label" class="min-w-1" :class="toneDot(state.tone)" :style="{ flexGrow: count, flexBasis: 0 }" />
            </div>
            <ul class="flex flex-col gap-1 pt-1 text-2xs">
                <li v-for="{ state, count } in states" :key="state.label" class="flex items-center gap-2" :data-state="state.label">
                    <span class="size-2 shrink-0 rounded-full" :class="toneDot(state.tone)" aria-hidden="true" />
                    <span class="min-w-0 flex-1 first-letter:uppercase" :class="state.rank <= 1 ? `text-content` : `text-muted`">{{ state.label }}</span>
                    <span class="tabular-nums text-content">{{ count }}</span>
                </li>
            </ul>
        </figure>
    </HintCard>
</template>
