<!-- One session's work of a day on the timeline's rail, in a line: what changed, and when. Pressed, it opens onto its files. -->
<script setup lang="ts">
import type { DiffPayload } from "@intentic/extension-api";
import { Icon, type IconName, type Tone, toneWash } from "@intentic/ui";
import { formatClock, formatTimestamp } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAudience } from "../../../../app/useAudience";
import type { MergedRow, RowKind } from "../../../../models/changes/merged/mergedTimeline";
import type { OpenMode } from "../../../../models/workspace/tabs/workspaceTabs";
import MergedDetails from "./MergedDetails.vue";
import TimelineRail from "./TimelineRail.vue";

const t = useT();
const { maker } = useAudience();

const { row, open, first = false, last = false } = defineProps<{
    row: MergedRow;
    open: boolean;
    /** The rail starts at this row, or ends at it. */
    first?: boolean;
    last?: boolean;
}>();
const emit = defineEmits<{ toggle: []; "open-diff": [payload: DiffPayload, mode: OpenMode] }>();

const KIND: Readonly<Record<RowKind, { readonly icon: IconName; readonly tone: Tone }>> = {
    new: { icon: `plus`, tone: `success` },
    fix: { icon: `wrench`, tone: `info` },
    breaking: { icon: `exclamation-triangle`, tone: `warning` },
    change: { icon: `pencil`, tone: `neutral` },
};
const kindWord = computed(() => t(`workspace.historyPanel.kind.${row.kind}`));
const headline = computed(() => row.weight === `headline`);
</script>

<template>
    <li class="mt-row relative" :data-weight="row.weight" :data-kind="row.kind">
        <TimelineRail :first="first" :last="last" :node="headline ? `disc` : `dot`" />
        <button
            type="button"
            data-line
            class="ui-row-select relative flex w-full items-start gap-2 pr-3 pl-3 text-left max-md:min-h-11"
            :class="headline ? `py-1.5` : `py-1`"
            :aria-expanded="open"
            @click="emit(`toggle`)"
        >
            <!-- As tall as the words' first line, so the node is level with it whatever its own size. -->
            <span class="flex h-4 w-5 shrink-0 items-center justify-center">
                <span v-if="headline" class="flex size-5 shrink-0 items-center justify-center rounded-full" :class="toneWash(KIND[row.kind].tone)" v-tooltip.right="kindWord">
                    <Icon :name="KIND[row.kind].icon" class="text-3xs" :aria-label="kindWord" />
                </span>
                <span v-else class="size-1.5 rounded-full bg-subtle" aria-hidden="true"></span>
            </span>
            <span class="flex min-w-0 flex-1 items-baseline gap-2">
                <span
                    class="min-w-0 flex-1 text-xs"
                    :class="[
                        open ? `font-medium` : headline ? `line-clamp-2` : `truncate`,
                        row.reverted ? `text-subtle line-through` : open || row.weight !== `small` ? `text-content` : `text-muted`,
                    ]"
                    v-tooltip.right.overflow="row.lead"
                    >{{ row.lead }}</span
                >
                <span v-if="row.reverted" class="shrink-0 text-2xs text-warning">{{
                    maker ? t(`chat.noticeHomeCommit.plain.undone`) : t(`chat.noticeHomeCommit.reverted`)
                }}</span>
                <span v-if="row.elsewhere" class="max-w-20 shrink-0 truncate text-2xs text-subtle">{{ row.elsewhere === `root` ? t(`shared.workspace`) : row.elsewhere }}</span>
                <time class="shrink-0 text-2xs text-subtle tabular-nums" :datetime="new Date(row.at).toISOString()" v-tooltip.left="formatTimestamp(row.at)">{{
                    formatClock(row.at)
                }}</time>
            </span>
        </button>
        <MergedDetails v-if="open" class="relative" :row="row" @open-diff="(payload, mode) => emit(`open-diff`, payload, mode)" />
    </li>
</template>

<style scoped>
/* Cheap windowing without a virtual scroller: content-visibility skips paint for off-screen rows. */
.mt-row {
    content-visibility: auto;
    contain-intrinsic-size: auto 32px;
}
</style>
