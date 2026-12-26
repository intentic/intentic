<!-- The restore points behind the History panel's foot: every state of the files the sandbox kept, by the moment it was
     kept at. One opens onto the files that differ from the point before it, and puts every file back as it was. -->
<script setup lang="ts">
import type { Snapshot, SnapshotTrigger } from "@intentic/sandbox-contract/schemas/history";
import type { DiffPayload } from "@intentic/extension-api";
import { Button, Icon, Notice, PullToRefresh, ui, useDevice } from "@intentic/ui";
import { dayOf } from "@intentic/ui/clock";
import { formatClock, formatDayHeading } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { inWorkspace, type ListedFile } from "../../../../models/changes/merged/mergedFiles";
import { useHistory } from "../../../../models/changes/useHistory";
import { diffRawUrls } from "../../../../models/workspace/changes/diffRaw";
import { diffTabId, type OpenMode } from "../../../../models/workspace/tabs/workspaceTabs";
import { useWorkspaceTabs } from "../../../../models/workspace/tabs/useWorkspaceTabs";
import { useVocabulary } from "../../../../workbench/views/vocabulary";
import HistoryFiles from "./HistoryFiles.vue";
import { walkLines } from "./historyKeys";

// Daemon checkpoints of /work (not git): taken as turns end, as the files change and before each restore. Restoring
// rewrites /work to that point, leaving secrets and git branches untouched, after saving a safety checkpoint first. It
// takes back everybody's work since, which is why it is not what the timeline offers on a row: that undoes one session's.

const t = useT();
const words = useVocabulary();
const { mobile } = useDevice();

const { snapshots, error, isLoading, refetch, diff, fileDiff, restore, busy, actionError } = useHistory();
defineExpose({ refresh: (): void => void refetch(), loading: computed(() => isLoading.value || busy.value) });
const emit = defineEmits<{
    back: [];
    // Click opens a preview tab (replaced by the next file looked at); double-click keeps it, see OpenMode.
    "open-diff": [payload: DiffPayload, mode: OpenMode];
}>();
// The body lands in the tabs store directly: it arrives after the open, and the viewer reads it there.
const { activeId, fillDiff } = useWorkspaceTabs();

const selectedId = ref<string | undefined>(undefined);
const changes = ref<readonly ListedFile[]>([]);
const diffLoading = ref(false);
const confirmRestoreId = ref<string | undefined>(undefined);

// What a point without words of its own is called. Who changed the files is not known: most often it was a session
// landing its work, which until 2026-12-24 read "Your changes". `interval` never appears here.
const TRIGGER_TITLE = computed<Record<SnapshotTrigger, string>>(() => ({
    turn: t(`workspace.historyPanel.filesChanged`),
    user: t(`workspace.historyPanel.filesChanged`),
    interval: t(`workspace.historyPanel.filesChanged`),
    "pre-restore": t(`workspace.historyPanel.beforeGoingBack`),
    restore: t(`workspace.historyPanel.filesRestored`),
}));

const days = computed(() => [...Map.groupBy(snapshots.value, (snapshot) => dayOf(snapshot.at))].map(([day, points]) => ({ day, points })));

const current = computed(() => changes.value.find(({ repo, path }) => diffTabId(selectedId.value ?? ``, repo, path) === activeId.value)?.key);

const select = (snapshot: Snapshot): void => {
    confirmRestoreId.value = undefined;
    if (selectedId.value === snapshot.id) {
        selectedId.value = undefined;
        return;
    }
    selectedId.value = snapshot.id;
    changes.value = [];
    diffLoading.value = true;
    void diff(snapshot.id)
        .then((body) => {
            if (selectedId.value === snapshot.id) {
                changes.value = body.changes.map(({ scope, path, status }) => ({ key: `${scope}/${path}`, repo: scope, path, status }));
            }
        })
        .finally(() => (diffLoading.value = false));
};

// Opens the tab immediately; content fills in when the read lands (DiffPayload's `pending`). A checkpoint diff is two
// blob reads on the daemon, so the wait belongs to the tab it's for.
const openDiff = ({ repo, path, status }: ListedFile, mode: OpenMode): void => {
    const snapshotId = selectedId.value;
    if (snapshotId === undefined) {
        return;
    }
    const tab = {
        key: snapshotId,
        scope: repo,
        label: inWorkspace(repo, path),
        status,
        path,
        // An image ships no text either; bytes come from /diff/raw against this same checkpoint.
        ...diffRawUrls({ source: `checkpoint`, snapshot: snapshotId, scope: repo }, path, status),
    };
    emit(`open-diff`, { ...tab, pending: true }, mode);
    void fileDiff(snapshotId, repo, path).then((body) => fillDiff({ ...tab, ...body }));
};

const confirmRestore = (id: string): void => {
    confirmRestoreId.value = undefined;
    void restore(id);
};
</script>

<template>
    <div class="flex min-h-0 flex-1 flex-col">
        <div class="flex shrink-0 items-center gap-1 px-1.5 pt-1.5">
            <button
                type="button"
                :class="ui.iconButton({ size: mobile ? `xl` : `md` })"
                :aria-label="t(`ui.action.back`)"
                v-tooltip.right="t(`ui.action.back`)"
                @click="emit(`back`)"
            >
                <Icon :name="mobile ? `arrow-left` : `chevron-left`" class="text-xs max-md:text-lg" />
            </button>
            <h2 class="min-w-0 flex-1 truncate text-xs font-medium text-content max-md:text-sm">{{ t(`workspace.historyPanel.restorePoints`) }}</h2>
            <Icon v-if="busy" name="spinner" class="mr-1.5 text-xs text-muted" spin :aria-label="t(`workspace.words.working`)" />
        </div>

        <p v-if="error" class="shrink-0 truncate px-3 py-1 text-2xs text-danger" v-tooltip.right.overflow="error">{{ error }}</p>
        <Notice v-if="actionError" :of="actionError" class="mx-2 shrink-0" />

        <component :is="mobile ? PullToRefresh : `div`" v-bind="mobile ? { onRefresh: refetch } : {}" class="min-h-0 flex-1 overflow-auto pb-2" @keydown="walkLines">
            <p v-if="snapshots.length === 0" class="px-3 py-2 text-2xs text-subtle">{{ t(`workspace.historyPanel.noRestorePoints`) }}</p>
            <section v-for="{ day, points } in days" :key="day">
                <h3 class="px-3 pt-3 pb-1 text-2xs font-medium text-muted">{{ formatDayHeading(day) }}</h3>
                <!-- A point is a moment, so the moment leads: what is wanted is the files as they were at ten to three. -->
                <div v-for="snapshot in points" :key="snapshot.id" class="cv-row">
                    <button
                        type="button"
                        data-line
                        class="ui-row-select flex w-full items-baseline gap-2 py-1.5 pr-3 pl-3 text-left max-md:min-h-11"
                        :class="{ 'ui-row-select-on': selectedId === snapshot.id }"
                        :aria-expanded="selectedId === snapshot.id"
                        @click="select(snapshot)"
                    >
                        <span data-select-title class="w-10 shrink-0 text-xs text-content tabular-nums">{{ formatClock(snapshot.at) }}</span>
                        <span class="min-w-0 flex-1 truncate text-2xs text-muted" v-tooltip.right.overflow="snapshot.label">{{
                            snapshot.label ?? TRIGGER_TITLE[snapshot.trigger]
                        }}</span>
                    </button>

                    <div v-if="selectedId === snapshot.id" class="pb-2.5 pl-13.5">
                        <p v-if="diffLoading" class="py-1 pl-1.5 text-2xs text-subtle">{{ t(`workspace.words.loadingChanges`) }}</p>
                        <p v-else-if="changes.length === 0" class="py-1 pl-1.5 text-2xs text-subtle">{{ t(`workspace.historyPanel.noFileChangesRecorded`) }}</p>
                        <HistoryFiles v-else class="pr-1" :files="changes" :current="current" @open="openDiff" />

                        <div class="mt-1.5 pr-3 pl-1.5">
                            <template v-if="confirmRestoreId === snapshot.id">
                                <!-- Not decoration: an open chat is reasoning about these files and must be told they moved. -->
                                <p class="text-2xs text-warning">{{ words.restoreConfirm }}</p>
                                <div class="mt-2 flex items-center gap-2">
                                    <Button tier="accent" size="small" thumb tone="danger" @click="confirmRestore(snapshot.id)">{{ words.restore }}</Button>
                                    <Button size="small" thumb tier="quiet" :label="t(`ui.action.cancel`)" @click="confirmRestoreId = undefined" />
                                </div>
                            </template>
                            <Button
                                v-else
                                size="small"
                                thumb
                                tier="boring"
                                :disabled="busy"
                                @click="confirmRestoreId = snapshot.id"
                                v-tooltip.right="{ title: t(`workspace.historyPanel.filesOnly`), note: t(`workspace.historyPanel.currentSavedFirst`) }"
                            >
                                {{ words.restore }}
                            </Button>
                        </div>
                    </div>
                </div>
            </section>
        </component>
    </div>
</template>

<style scoped>
/* Cheap windowing without a virtual scroller: content-visibility skips paint for off-screen rows. */
.cv-row {
    content-visibility: auto;
    contain-intrinsic-size: auto 34px;
}
/* A phone's row is a thumb tall (its button's max-md:min-h-11): held shorter, each grew as it was first drawn and moved the rest. */
@media (width < 48rem) {
    .cv-row {
        contain-intrinsic-size: auto 2.75rem;
    }
}
</style>
