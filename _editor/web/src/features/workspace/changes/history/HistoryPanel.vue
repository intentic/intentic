<!-- The workspace's History: what was merged and when, with the restore points behind its foot. -->
<script setup lang="ts">
import type { DiffPayload } from "@intentic/extension-api";
import { Icon, PullToRefresh, useBackDismiss, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useAudience } from "../../../../app/useAudience";
import type { OpenMode } from "../../../../models/workspace/tabs/workspaceTabs";
import BackupGlyph from "../backup/BackupGlyph.vue";
import BackupStanding from "../backup/BackupStanding.vue";
import MergedTimeline from "./MergedTimeline.vue";
import RestorePoints from "./RestorePoints.vue";
import { walkLines } from "./historyKeys";

const t = useT();

// The host names this part and, on a desktop, holds its refresh (the column's tabs and head); a phone pulls the list down.
const emit = defineEmits<{ "open-diff": [payload: DiffPayload, mode: OpenMode] }>();
const openDiff = (payload: DiffPayload, mode: OpenMode): void => emit(`open-diff`, payload, mode);

// A hands-off sandbox backs its work up by itself: a glyph in the foot says so, and a line over the list what stops it.
const { maker } = useAudience();
const { mobile } = useDevice();

// Two different questions, never drawn as one list: what was done (the timeline), and getting lost files back (restore
// points, the rarer one, so it is the foot's one line until asked for).
const restoring = ref(false);
// The phone's own back leaves the restore points for the timeline, not History for the screen before it.
useBackDismiss(computed({ get: () => mobile.value && restoring.value, set: (on) => (restoring.value = on) }));
const timeline = ref<InstanceType<typeof MergedTimeline>>();
const points = ref<InstanceType<typeof RestorePoints>>();
const shown = computed(() => (restoring.value ? points.value : timeline.value));

// What the host's refresh needs: the re-read, and whether this part is working (a read, or a restore under way).
const refresh = (): void => void shown.value?.refresh();
const loading = computed(() => shown.value?.loading ?? false);
defineExpose({ refresh, loading });
</script>

<template>
    <div class="flex min-h-0 flex-1 flex-col">
        <RestorePoints v-if="restoring" ref="points" @back="restoring = false" @open-diff="openDiff" />
        <template v-else>
            <BackupStanding v-if="maker" />
            <component
                :is="mobile ? PullToRefresh : `div`"
                v-bind="mobile ? { onRefresh: () => timeline?.refresh() } : {}"
                class="min-h-0 flex-1 overflow-auto"
                @keydown="walkLines"
            >
                <MergedTimeline ref="timeline" @open-diff="openDiff" />
            </component>
            <button
                type="button"
                class="ui-row-select flex shrink-0 items-center gap-2 border-t border-line px-3 py-2 text-left text-2xs text-muted max-md:min-h-11"
                @click="restoring = true"
            >
                <span class="flex w-5 shrink-0 justify-center"><Icon name="history" class="text-2xs" /></span>
                <span class="min-w-0 flex-1 truncate">{{ t(`workspace.historyPanel.restorePoints`) }}</span>
                <BackupGlyph v-if="maker" />
                <Icon name="chevron-right" class="text-3xs text-subtle" />
            </button>
        </template>
    </div>
</template>
