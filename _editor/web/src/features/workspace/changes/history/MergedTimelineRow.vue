<!-- One session's work of a day on the timeline's rail, in a line: what changed, and when. Pressed, it opens onto its files.
     Work that landed several times is one update after another: the time of an opened one is the choice of which to read,
     and the line then says that one. -->
<script setup lang="ts">
import type { DiffPayload } from "@intentic/extension-api";
import { Icon, type IconName, Picker, type Tone, toneWash, useDevice } from "@intentic/ui";
import { formatClock, formatTimestamp } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import { useAudience } from "../../../../app/useAudience";
import { useTier } from "../../../../client/sandbox/useTier";
import { type MergedRow, type RowKind, updatesOf } from "../../../../models/changes/merged/mergedTimeline";
import type { OpenMode } from "../../../../models/workspace/tabs/workspaceTabs";
import MergedDetails from "./MergedDetails.vue";
import TimelineRail from "./TimelineRail.vue";

const t = useT();
const { maker } = useAudience();
const { canShip } = useTier();
const { mobile } = useDevice();

const { row, open, first = false, last = false } = defineProps<{
    row: MergedRow;
    open: boolean;
    /** The rail starts at this row, or ends at it. */
    first?: boolean;
    last?: boolean;
}>();
const emit = defineEmits<{ toggle: []; menu: [event: Event]; "open-diff": [payload: DiffPayload, mode: OpenMode] }>();

const KIND: Readonly<Record<RowKind, { readonly icon: IconName; readonly tone: Tone }>> = {
    new: { icon: `plus`, tone: `success` },
    fix: { icon: `wrench`, tone: `info` },
    breaking: { icon: `exclamation-triangle`, tone: `warning` },
    change: { icon: `pencil`, tone: `neutral` },
};
const kindWord = computed(() => t(`workspace.historyPanel.kind.${row.kind}`));
const headline = computed(() => row.weight === `headline`);

// Every update, until one is asked for by its key; a row opened again starts from all of them.
const ALL = `all`;
const picked = ref(ALL);
watch(
    () => open,
    () => (picked.value = ALL),
);
const updates = computed(() => (open ? updatesOf(row.commits) : []));
const update = computed(() => updates.value.find(({ key }) => key === picked.value));
const choices = computed(() => [
    { value: ALL, label: t(`workspace.historyPanel.updates`, { count: updates.value.length }, updates.value.length) },
    ...updates.value.map(({ key, lead, at }) => ({ value: key, label: `${formatClock(at)} ${lead}` })),
]);
const lead = computed(() => update.value?.lead ?? row.lead);
const at = computed(() => update.value?.at ?? row.at);

// Its menu (MergedRowMenu.vue) takes it back out, so a line with nothing to take back leaves the press to the browser.
const undoable = computed(() => canShip.value && !row.reverted);
const onContextMenu = (event: Event): void => {
    if (!undoable.value) {
        return;
    }
    event.preventDefault();
    // Android asks for a context menu during the hold that opens it.
    if (!mobile.value) {
        emit(`menu`, event);
    }
};
</script>

<template>
    <li class="mt-row relative" :data-weight="row.weight" :data-kind="row.kind">
        <TimelineRail :first="first" :last="last" :node="headline ? `disc` : `dot`" />
        <div class="relative" v-longpress="mobile && undoable ? (event: PointerEvent) => emit(`menu`, event) : undefined" @contextmenu="onContextMenu">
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
                        class="min-w-0 flex-1 text-xs wrap-break-word"
                        :class="[
                            open ? `font-medium` : headline ? `line-clamp-2` : `truncate`,
                            row.reverted ? `text-subtle line-through` : open || row.weight !== `small` ? `text-content` : `text-muted`,
                        ]"
                        v-tooltip.right.overflow="lead"
                        >{{ lead }}</span
                    >
                    <span v-if="row.reverted" class="shrink-0 text-2xs text-warning">{{
                        maker ? t(`chat.noticeHomeCommit.plain.undone`) : t(`chat.noticeHomeCommit.reverted`)
                    }}</span>
                    <span v-if="row.elsewhere" class="max-w-20 shrink-0 truncate text-2xs text-subtle">{{ row.elsewhere === `root` ? t(`shared.workspace`) : row.elsewhere }}</span>
                    <!-- Under the choice of update where there is one, holding its place: a control cannot stand inside another. -->
                    <time
                        class="shrink-0 text-2xs text-subtle tabular-nums"
                        :class="{ 'invisible pr-3': updates.length > 1 }"
                        :datetime="new Date(at).toISOString()"
                        v-tooltip.left="formatTimestamp(at)"
                        >{{ formatClock(at) }}</time
                    >
                </span>
            </button>
            <Picker
                v-if="updates.length > 1"
                v-model="picked"
                variant="ghost"
                :options="choices"
                :trigger-label="formatClock(at)"
                label-class="tabular-nums"
                :aria-label="t(`workspace.historyPanel.updatesShown`)"
                class="absolute right-1.5 h-5 gap-1 py-0 text-2xs font-normal tabular-nums"
                :class="[headline ? `top-1` : `top-0.5`, update ? `text-content` : `text-subtle`]"
            />
        </div>
        <MergedDetails v-if="open" class="relative" :row="row" :update="update" @open-diff="(payload, mode) => emit(`open-diff`, payload, mode)" />
    </li>
</template>

<style scoped>
/* Cheap windowing without a virtual scroller: content-visibility skips paint for off-screen rows. */
.mt-row {
    content-visibility: auto;
    contain-intrinsic-size: auto 32px;
}
/* A phone's row is a thumb tall (its button's max-md:min-h-11): held shorter, each grew as it was first drawn and moved the rest. */
@media (width < 48rem) {
    .mt-row {
        contain-intrinsic-size: auto 2.75rem;
    }
}
</style>
