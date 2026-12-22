<!-- THE INDEX beside the lanes: every app, what runs, what needs somebody, then each place apps run, with how many are
     there and a point for the most urgent of them (runIndex.ts). A way around the page, never a step before it. Typing
     finds an app across every place. Too narrow for a column, it is a picker and the same field over the lanes. -->
<script setup lang="ts">
import { type NavGroup, NavRail, Picker, type PickerOptions, Row, SearchBar, toneDot, useCompact } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { PointTone, RunScope } from "./runIndex";
import type { IndexEntry } from "./useRunIndex";

const t = useT();

const { whole, places, scope } = defineProps<{
    /** Everything, what runs, what needs somebody. */
    whole: readonly IndexEntry[];
    places: readonly IndexEntry[];
    /** The entry the page shows now, by its key. */
    scope: string;
}>();
const query = defineModel<string>("query", { required: true });
const emit = defineEmits<{ scope: [scope: RunScope] }>();

const compact = useCompact();
const searching = computed(() => query.value.trim() !== ``);

const groups = computed<NavGroup<IndexEntry>[]>(() => [
    { key: `whole`, items: [...whole] },
    { key: `places`, label: t(`run.view.runsOn`), items: [...places] },
]);
// Pressing a place leaves the search: what it shows is that place, not the words in the field.
const go = (entry: IndexEntry): void => {
    query.value = ``;
    emit(`scope`, entry.scope);
};

const pointWords = (tone: PointTone): string => (tone === `success` ? t(`run.view.running`) : t(`run.view.needsAttention`));

// The same index as one control. A picker draws no point, so a place that needs somebody says so in words.
const picked = computed({
    get: () => scope,
    set: (key: string) => {
        const entry = [...whole, ...places].find((candidate) => candidate.key === key);
        if (entry !== undefined) {
            go(entry);
        }
    },
});
const optionOf = (entry: IndexEntry) => ({
    value: entry.key,
    label: entry.label,
    icon: entry.icon,
    description:
        entry.blocked ??
        (entry.tone === undefined || entry.scope.kind !== `place` ? String(entry.count) : `${entry.count}, ${pointWords(entry.tone)}`),
});
const options = computed<PickerOptions<string>>(() => [
    { options: whole.map(optionOf) },
    { label: t(`run.view.runsOn`), options: places.map(optionOf) },
]);
</script>

<template>
    <div v-if="compact" class="flex min-w-0 items-center gap-2">
        <Picker v-model="picked" :options="options" :aria-label="t(`run.view.show`)" :header="t(`run.view.show`)" class="min-w-0 flex-1 text-xs" />
        <SearchBar
            v-model="query"
            variant="field"
            clearable
            class="min-w-0 flex-1"
            :placeholder="t(`run.apps.find`)"
            :aria-label="t(`run.apps.find`)"
        />
    </div>

    <NavRail v-else :aria-label="t(`run.view.show`)" :groups="groups">
        <template #pinned>
            <SearchBar v-model="query" variant="field" clearable shortcut="/" :placeholder="t(`run.apps.find`)" :aria-label="t(`run.apps.find`)" />
        </template>
        <template #row="{ item: entry }">
            <Row
                :key="entry.key"
                v-tooltip.right="entry.blocked"
                as="button"
                density="dense"
                class="rounded-md"
                :class="entry.blocked === undefined ? `` : `opacity-60`"
                :icon="entry.icon"
                :title="entry.label"
                :selected="!searching && entry.key === scope"
                :data-run-scope="entry.key"
                @click="go(entry)"
            >
                <template #meta>
                    <span class="flex items-center gap-1.5">
                        <span
                            v-if="entry.tone !== undefined"
                            :class="toneDot(entry.tone, `size-1.5 rounded-full`)"
                            role="img"
                            :aria-label="pointWords(entry.tone)"
                        />
                        <template v-if="entry.count > 0">{{ entry.count }}</template>
                    </span>
                </template>
            </Row>
        </template>
    </NavRail>
</template>
