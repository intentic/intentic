<script setup lang="ts">
import type { EnvironmentRecurring } from "@intentic/sandbox-contract/schemas/environment";
import { Section, ui } from "@intentic/ui";
import { computed, ref } from "vue";
import { useT } from "@intentic/ui/i18n";
import RuntimeInstallBatch from "./RuntimeInstallBatch.vue";
import RuntimeInstallRow from "./RuntimeInstallRow.vue";

// The daemon's cross-session record of what sessions install at runtime: auto-drafted into the proposal where a step
// follows from the package name, surfaced here otherwise, each row with the daemon's advice on it. Every row ends
// somewhere: add its step, hand the routing judgement to an agent, or dismiss it; rows one command installed together
// are answered together. It sits under the Contents sections, so it draws as they do: flat on the card, flush with
// their left edge, a rule between rows rather than a box around each.

const t = useT();

const { entries, canOperate, busy } = defineProps<{
    entries: readonly EnvironmentRecurring[];
    canOperate: boolean;
    busy: boolean;
}>();

const emit = defineEmits<{ decide: [tools: readonly string[], decision: `adopt` | `dismiss` | `restore`] }>();

// A dismissed entry folds out of the list and its count, not just greyed in place; the tombstone is permanent, so it
// stays reachable behind the header's fold with an Undo. A stale one (nobody has installed it in weeks, and the
// container lacks it) folds there too: it asks nothing now, and comes back by itself if a session installs it again.
const revealed = ref(false);
const byRecency = (left: EnvironmentRecurring, right: EnvironmentRecurring): number => right.lastAt - left.lastAt;
const awaiting = computed(() => entries.filter((entry) => entry.declined !== true && entry.stale !== true).toSorted(byRecency));
const unused = computed(() => entries.filter((entry) => entry.declined !== true && entry.stale === true).toSorted(byRecency));
const dismissed = computed(() => entries.filter((entry) => entry.declined === true).toSorted(byRecency));
const folded = computed(() => [...unused.value, ...dismissed.value]);
const foldLabel = computed(() =>
    [
        unused.value.length > 0 ? t(`sandbox.runtimeInstalls.unusedCount`, { count: unused.value.length }) : undefined,
        dismissed.value.length > 0 ? t(`sandbox.runtimeInstalls.dismissedCount`, { count: dismissed.value.length }) : undefined,
    ]
        .filter((part) => part !== undefined)
        .join(` · `),
);

// One list item per batch, in the order its first member comes; a batch is only ever cut from rows in the same place
// (asking, or folded), so dismissing part of one leaves the rest asking where they were.
const batches = (list: readonly EnvironmentRecurring[]): EnvironmentRecurring[][] => {
    const byGroup = new Map<string, EnvironmentRecurring[]>();
    for (const entry of list) {
        const key = entry.group ?? entry.tool;
        byGroup.set(key, [...(byGroup.get(key) ?? []), entry]);
    }
    return [...byGroup.values()];
};
// Revealed rows land after the ones still asking something; unfolding doesn't re-sort them.
const shown = computed(() => [...batches(awaiting.value), ...(revealed.value ? batches(folded.value) : [])]);
</script>

<template>
    <Section :label="t(`sandbox.runtimeInstalls.installedAtRuntime`)">
        <!-- Why the list matters, said once beside its name rather than as an indented line of its own. -->
        <template v-if="awaiting.length" #info>
            <span class="text-xs text-subtle">{{ t(`sandbox.runtimeInstalls.lostOnRebuild`) }}</span>
        </template>
        <!-- The fold lives in the header, not as a row: it's a fact about the list, not an entry in it. -->
        <template v-if="folded.length" #actions>
            <button
                type="button"
                :aria-pressed="revealed"
                v-tooltip.top="revealed ? t(`sandbox.runtimeInstalls.hideFolded`) : t(`sandbox.runtimeInstalls.showFolded`)"
                :class="ui.textButton({ size: `xs`, tone: `subtle` }, `font-medium`)"
                @click="revealed = !revealed"
            >
                <Icon :name="revealed ? `eye` : `eye-slash`" />{{ foldLabel }}
            </button>
        </template>

        <ul v-if="shown.length" class="flex flex-col divide-y divide-line-subtle">
            <li v-for="batch in shown" :key="batch[0]!.group ?? batch[0]!.tool">
                <RuntimeInstallBatch v-if="batch.length > 1" :entries="batch" :can-operate="canOperate" :busy="busy" @decide="(tools, decision) => emit(`decide`, tools, decision)" />
                <RuntimeInstallRow v-else :entry="batch[0]!" :can-operate="canOperate" :busy="busy" @decide="(decision) => emit(`decide`, [batch[0]!.tool], decision)" />
            </li>
        </ul>
    </Section>
</template>
