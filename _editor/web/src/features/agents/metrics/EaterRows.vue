<script setup lang="ts">
import { Fold, FoldMark, SectionHeader, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import type { EaterList } from "./resourceEaters";

// ONE RANKED LIST OF WHAT USES A RESOURCE. Each row is its own bar: the fill runs behind its glyph and its name, scaled
// to the heaviest, so the eye reads who and how much in one place and the name keeps the row's whole width. A bar in a
// column of its own (until 2026-12-27) took that width from the names, which were cut at twenty letters beside a blank
// half of a panel. No track, since the longest bar is the heaviest row and not a limit reached; and one colour for all
// of them, since a bar says how much and nothing else: a row past its limit says so by its glyph and its figure. A row
// with something behind it is a press away from it.

const { list } = defineProps<{
    label: string;
    // Beside the heading, over the figures: what they add up to, or their unit.
    sum?: string | undefined;
    sumTip?: string | undefined;
    list: EaterList;
}>();
const emit = defineEmits<{ open: [key: string] }>();
const t = useT();

// Folded until asked for, and for as long as the panel stays open.
const all = ref(false);
const rows = computed(() => (all.value ? [...list.rows, ...list.more] : list.rows));
</script>

<template>
    <div role="group" :aria-label="label" class="flex min-w-0 flex-col">
        <div class="mb-1.5 flex items-baseline gap-2 px-2.5">
            <SectionHeader :label="label" density="dense" :heading="4" class="shrink-0" />
            <span v-if="sum !== undefined" class="ml-auto truncate text-2xs text-subtle tabular-nums" v-tooltip.top="sumTip">{{ sum }}</span>
        </div>
        <Fold v-slot="{ press }" v-model:open="all">
            <ul class="flex flex-col gap-0.5" data-fold-rows>
                <li v-for="row in rows" :key="row.key">
                    <component
                        :is="row.opens === undefined ? `div` : `button`"
                        :type="row.opens === undefined ? undefined : `button`"
                        data-figure
                        :data-eater="row.key"
                        class="group relative isolate flex h-7 w-full min-w-0 items-center gap-2 overflow-hidden rounded-md px-2.5 text-left text-xs"
                        :class="row.opens === undefined ? `` : `hover:bg-overlay`"
                        v-tooltip.top="row.tip"
                        @click="row.opens !== undefined && emit(`open`, row.opens)"
                    >
                        <span
                            class="absolute inset-y-0 left-0 -z-10 rounded-md bg-primary-600/20 transition-[width] duration-500"
                            :style="{ width: `${Math.max(row.share * 100, 0.75)}%` }"
                        />
                        <Icon :name="row.icon" :spin="row.spin" class="shrink-0 text-sm" :class="row.ink ?? `text-muted`" />
                        <span class="min-w-0 truncate" :class="row.opens === undefined ? `text-muted` : `text-content group-hover:underline`">{{
                            row.label
                        }}</span>
                        <Icon v-if="row.subagents" name="subagents" data-with-subagents class="shrink-0 text-2xs text-subtle" />
                        <span v-if="row.note !== undefined" class="min-w-0 flex-1 truncate text-2xs" :class="row.warn ? `text-warning` : `text-subtle`">{{
                            row.note
                        }}</span>
                        <Icon v-if="row.warn" name="exclamation-circle" class="ml-auto shrink-0 text-warning" />
                        <span class="shrink-0 tabular-nums" :class="row.warn ? `` : `ml-auto`">
                            <span class="font-medium" :class="row.warn ? `text-warning` : `text-content`">{{ row.value }}</span>
                            <span v-if="row.unit !== undefined" class="ml-1 text-2xs text-muted">{{ row.unit }}</span>
                        </span>
                    </component>
                </li>
            </ul>
            <button
                v-if="list.more.length > 0"
                v-bind="press"
                data-more
                :class="ui.textButton({ tone: `subtle`, size: `xs` }, `mt-0.5 flex h-7 items-center self-start px-2.5`)"
            >
                <FoldMark :open="all" />
                {{
                    all
                        ? t(`agents.liveMetrics.fewer`)
                        : t(`agents.liveMetrics.more`, { count: list.more.length, size: list.moreValue }, list.more.length)
                }}
            </button>
        </Fold>
    </div>
</template>
