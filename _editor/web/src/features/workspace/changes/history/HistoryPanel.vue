<!-- The workspace's History: what was merged and when, with the restore points behind its foot. -->
<script setup lang="ts">
import type { DiffPayload } from "@intentic/extension-api";
import { Icon, SectionHeader, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useAudience } from "../../../../app/useAudience";
import type { OpenMode } from "../../../../models/workspace/tabs/workspaceTabs";
import BackupStanding from "../backup/BackupStanding.vue";
import MergedTimeline from "./MergedTimeline.vue";
import RestorePoints from "./RestorePoints.vue";

const t = useT();

// `heading: false` where a host already names this part and holds its refresh (the desktop column's tabs and head).
const { heading = true } = defineProps<{ heading?: boolean }>();
const emit = defineEmits<{ "open-diff": [payload: DiffPayload, mode: OpenMode] }>();
const openDiff = (payload: DiffPayload, mode: OpenMode): void => emit(`open-diff`, payload, mode);

// A hands-off sandbox backs its work up by itself, and says here how far it got.
const { maker } = useAudience();

// Two different questions, never drawn as one list: what was done (the timeline), and getting lost files back (restore
// points, the rarer one, so it is the foot's one line until asked for).
const restoring = ref(false);
const timeline = ref<InstanceType<typeof MergedTimeline>>();
const points = ref<InstanceType<typeof RestorePoints>>();
const shown = computed(() => (restoring.value ? points.value : timeline.value));

// What the host's refresh needs: the re-read, and whether this part is working (a read, or a restore under way).
const refresh = (): void => shown.value?.refresh();
const loading = computed(() => shown.value?.loading ?? false);
defineExpose({ refresh, loading });
</script>

<template>
    <div class="flex min-h-0 flex-1 flex-col">
        <SectionHeader v-if="heading" :label="t(`workspace.historyPanel.title`)" density="dense" class="shrink-0 border-b border-line py-1.5 pr-2 pl-3">
            <template #actions>
                <button
                    type="button"
                    :class="ui.iconButton()"
                    @click="refresh"
                    v-tooltip.right="t(`ui.action.refresh`)"
                    :aria-label="t(`workspace.historyPanel.refresh`)"
                >
                    <Icon name="refresh" class="text-xs" :spin="loading" />
                </button>
            </template>
        </SectionHeader>

        <RestorePoints v-if="restoring" ref="points" @back="restoring = false" @open-diff="openDiff" />
        <template v-else>
            <BackupStanding v-if="maker" />
            <div class="min-h-0 flex-1 overflow-auto">
                <MergedTimeline ref="timeline" @open-diff="openDiff" />
            </div>
            <button
                type="button"
                class="ui-row-select flex shrink-0 items-center gap-2 border-t border-line px-3 py-2 text-left text-2xs text-muted max-md:min-h-11"
                @click="restoring = true"
            >
                <span class="flex w-5 shrink-0 justify-center"><Icon name="history" class="text-2xs" /></span>
                <span class="min-w-0 flex-1 truncate">{{ t(`workspace.historyPanel.restorePoints`) }}</span>
                <Icon name="chevron-right" class="text-3xs text-subtle" />
            </button>
        </template>
    </div>
</template>
