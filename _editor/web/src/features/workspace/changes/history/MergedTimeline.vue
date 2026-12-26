<!-- What was merged, by day: one line per session on a rail, the few that matter most marked by kind, versions where they
     were released, and the rest of a busy day behind one line (models/changes/merged/mergedTimeline.ts decides all three). -->
<script setup lang="ts">
import type { DiffPayload } from "@intentic/extension-api";
import { Await, Button, Icon, Notice, SkeletonRows } from "@intentic/ui";
import { formatDayHeading } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, reactive, ref } from "vue";
import type { TimelineDay } from "../../../../models/changes/merged/mergedTimeline";
import { useMergedWork } from "../../../../models/changes/merged/useMergedWork";
import type { OpenMode } from "../../../../models/workspace/tabs/workspaceTabs";
import MergedRowMenu from "./MergedRowMenu.vue";
import MergedTimelineRow from "./MergedTimelineRow.vue";
import TimelineRail from "./TimelineRail.vue";

const t = useT();
const { days, loaded, refetch, fetching, hasMore, reaching, showOlder } = useMergedWork();
defineExpose({ refresh: (): Promise<unknown> => refetch(), loading: computed(() => fetching.value) });
const emit = defineEmits<{ "open-diff": [payload: DiffPayload, mode: OpenMode] }>();

const rowMenu = ref<InstanceType<typeof MergedRowMenu>>();
const openRow = ref<string>();
const toggle = (key: string): void => {
    openRow.value = openRow.value === key ? undefined : key;
};
const unfolded = reactive(new Set<string>());
const toggleFold = (key: string): void => {
    if (!unfolded.delete(key)) {
        unfolded.add(key);
    }
};

// The rows as drawn: an opened fold's stand after its own line, on the same rail.
const drawn = (day: TimelineDay) =>
    day.entries.flatMap((entry) => (entry.type === `fold` && unfolded.has(entry.key) ? [entry, ...entry.rows] : [entry]));
</script>

<template>
    <Await :of="loaded" imprint="workspace.history">
        <template #fallback><SkeletonRows :rows="8" description /></template>
        <template #failed="{ error, retry }">
            <Notice :of="{ tone: `danger`, title: t(`ui.await.couldntLoad`), detail: error }" class="m-2" :retry />
        </template>
        <div class="pb-3">
            <p v-if="days.length === 0" class="px-3 py-2 text-xs text-muted">{{ t(`workspace.historyPanel.empty`) }}</p>
            <section v-for="day in days" :key="day.day">
                <h3 class="px-3 pt-4 pb-1.5 text-2xs font-medium text-muted">{{ formatDayHeading(day.day) }}</h3>
                <ol>
                    <template v-for="(entry, index) in drawn(day)" :key="entry.key">
                        <MergedTimelineRow
                            v-if="entry.type === `row`"
                            :row="entry"
                            :open="openRow === entry.key"
                            :first="index === 0"
                            :last="index === drawn(day).length - 1"
                            @toggle="toggle(entry.key)"
                            @menu="(event) => rowMenu?.open(event, entry)"
                            @open-diff="(payload, mode) => emit(`open-diff`, payload, mode)"
                        />
                        <li v-else-if="entry.type === `release`" class="relative flex items-center gap-2 py-1 pr-3 pl-3 text-2xs text-link">
                            <TimelineRail :first="index === 0" :last="index === drawn(day).length - 1" node="dot" middle />
                            <span class="relative flex w-5 shrink-0 justify-center"><span class="size-2 rotate-45 bg-link" aria-hidden="true"></span></span>
                            {{ t(`workspace.historyPanel.released`, { version: entry.tags.join(`, `) }) }}
                        </li>
                        <li v-else class="relative">
                            <TimelineRail :first="index === 0" :last="index === drawn(day).length - 1" node="dot" middle />
                            <button
                                type="button"
                                data-line
                                class="ui-row-select relative flex w-full items-center gap-2 py-1.5 pr-3 pl-3 text-left text-2xs text-muted max-md:min-h-11"
                                :aria-expanded="unfolded.has(entry.key)"
                                @click="toggleFold(entry.key)"
                            >
                                <span class="flex w-5 shrink-0 justify-center">
                                    <Icon :name="unfolded.has(entry.key) ? `chevron-down` : `chevron-right`" class="text-3xs text-subtle" />
                                </span>
                                {{ t(`workspace.historyPanel.more`, { count: entry.rows.length }, entry.rows.length) }}
                            </button>
                        </li>
                    </template>
                </ol>
            </section>
            <div v-if="hasMore" class="px-3 pt-4">
                <Button size="small" thumb tier="boring" :label="t(`workspace.historyPanel.older`)" :loading="reaching" @click="showOlder()" />
            </div>
            <MergedRowMenu ref="rowMenu" />
        </div>
    </Await>
</template>
