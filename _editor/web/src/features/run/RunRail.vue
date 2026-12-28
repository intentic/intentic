<!-- THE INDEX beside the lanes: every app, what runs, what needs somebody, then each place apps run, with how many are
     there and a point for the most urgent of them (runIndex.ts). A way around the page, never a step before it. Typing
     finds an app across every place. Too narrow for a column, it is one line of tabs over the lanes, the counts on them of
     what runs and what needs somebody, beside the same field; a phone has room for one of the two, the field while an app
     is looked for. -->
<script setup lang="ts">
import { Button, Icon, type NavGroup, NavRail, Row, SearchBar, SegmentedControl, toneDot, ui, useCompact, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, ref } from "vue";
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

// The same index as tabs. Everything and a place say no count there: the lanes under them are the count.
const tabs = computed(() =>
    [...whole, ...places].map((entry) => ({
        value: entry.key,
        label: entry.label,
        ...(entry.scope.kind === `running` || entry.scope.kind === `needs` ? { badge: entry.count } : {}),
        // What runs is an inventory; what needs somebody wears the plate, in the point's own tone.
        ...(entry.tone === `danger` || entry.tone === `warning` ? { tone: entry.tone } : {}),
    })),
);
const picked = computed({
    get: () => scope,
    set: (key: string) => {
        const entry = [...whole, ...places].find((candidate) => candidate.key === key);
        if (entry !== undefined) {
            go(entry);
        }
    },
});

const { mobile } = useDevice();
const finding = ref(query.value !== ``);
const field = ref<HTMLElement>();
const find = async (): Promise<void> => {
    finding.value = true;
    await nextTick();
    field.value?.querySelector(`input`)?.focus();
};
const leave = (): void => {
    query.value = ``;
    finding.value = false;
};
</script>

<template>
    <div v-if="compact" ref="field" class="flex min-w-0 items-center gap-2">
        <template v-if="mobile && finding">
            <SearchBar v-model="query" variant="field" clearable class="min-w-0 flex-1" :placeholder="t(`run.apps.find`)" :aria-label="t(`run.apps.find`)" />
            <Button tier="quiet" size="small" :label="t(`ui.action.cancel`)" @click="leave" />
        </template>
        <template v-else>
            <SegmentedControl v-model="picked" :options="tabs" variant="underline" class="min-w-0 flex-1" :aria-label="t(`run.view.show`)" />
            <SearchBar v-if="!mobile" v-model="query" variant="field" clearable class="w-44 shrink-0" :placeholder="t(`run.apps.find`)" :aria-label="t(`run.apps.find`)" />
            <button v-else type="button" :class="ui.iconButton({ size: `lg` })" :aria-label="t(`run.apps.find`)" @click="find"><Icon name="search" /></button>
        </template>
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
