<script setup lang="ts">
import type { SnapshotChange, SnapshotTrigger, Snapshot } from "@intentic/sandbox-contract/schemas/history";
import { computed, ref } from "vue";
import { useAudience } from "../../../../app/useAudience";
import BackupStanding from "../backup/BackupStanding.vue";
import { useVocabulary } from "../../../../workbench/views/vocabulary";
import { diffRawUrls } from "../../../../models/workspace/changes/diffRaw";
import { useHistory } from "../../../../models/changes/useHistory";
import { Button, ChangeStatusMark, ui, type IconName, Notice, SectionHeader, timeAgo } from "@intentic/ui";
import { useWorkspaceTabs } from "../../../../models/workspace/tabs/useWorkspaceTabs";
import type { DiffPayload } from "@intentic/extension-api";
import type { OpenMode } from "../../../../models/workspace/tabs/workspaceTabs";
import { useT } from "@intentic/ui/i18n";

// Restore-point timeline: daemon checkpoints of /work (not git), from agent turns, user changes, and restore markers.
// Selecting one lazy-loads what changed since the previous checkpoint; a file opens a diff tab. Restore rewrites /work
// to that point, leaving secrets and git branches untouched, after saving a safety checkpoint first.

const t = useT();

// `heading: false` where a host already names this part and holds its refresh (the desktop column's tabs and head).
const { heading = true } = defineProps<{ heading?: boolean }>();

const { snapshots, error, isLoading, refetch, diff, fileDiff, restore, busy, actionError } = useHistory();
// What the host's refresh needs: the re-read, and whether this part is working (a read, or a restore under way).
defineExpose({ refresh: (): void => void refetch(), loading: computed(() => isLoading.value || busy.value) });
const words = useVocabulary();
// A hands-off sandbox backs these up by itself, and says here how far it got.
const { maker } = useAudience();
// Click opens a preview tab (replaced by the next file looked at); double-click keeps it, see OpenMode.
const emit = defineEmits<{ "open-diff": [payload: DiffPayload, mode: OpenMode] }>();
// The body lands in the tabs store directly, not through the host: on a phone the host swaps this panel out for the
// viewer the moment the diff opens, and an emit from an unmounted panel reaches nobody.
const { fillDiff } = useWorkspaceTabs();

const selectedId = ref<string | undefined>(undefined);
const changes = ref<readonly SnapshotChange[]>([]);
const diffLoading = ref(false);
const confirmRestoreId = ref<string | undefined>(undefined);

// Fallback title/icon per trigger; a snapshot's own label wins as the row title. `interval` never appears here.
const TRIGGER_META = computed<Record<SnapshotTrigger, { title: string; icon: IconName }>>(() => ({
    turn: { title: words.value.agentTurn, icon: `sparkles` },
    user: { title: t(`workspace.historyPanel.changes`), icon: `user` },
    "pre-restore": { title: t(`workspace.historyPanel.beforeGoingBack`), icon: `shield` },
    restore: { title: t(`workspace.historyPanel.filesRestored`), icon: `undo` },
    interval: { title: t(`workspace.historyPanel.autoCapture`), icon: `clock` },
}));

const changeLabel = (change: SnapshotChange): string => (change.scope === `root` ? change.path : `${change.scope}/${change.path}`);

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
                changes.value = body.changes;
            }
        })
        .finally(() => (diffLoading.value = false));
};

// Opens the tab immediately; content fills in when the read lands (DiffPayload's `pending`). A checkpoint diff is two
// blob reads on the daemon, so the wait belongs to the tab it's for.
const openDiff = (change: SnapshotChange, mode: OpenMode): void => {
    const snapshotId = selectedId.value;
    if (snapshotId === undefined) {
        return;
    }
    const tab = {
        key: snapshotId,
        scope: change.scope,
        label: changeLabel(change),
        status: change.status,
        path: change.path,
        // An image ships no text either; bytes come from /diff/raw against this same checkpoint.
        ...diffRawUrls({ source: `checkpoint`, snapshot: snapshotId, scope: change.scope }, change.path, change.status),
    };
    emit(`open-diff`, { ...tab, pending: true }, mode);
    void fileDiff(snapshotId, change.scope, change.path).then((body) => fillDiff({ ...tab, ...body }));
};

const confirmRestore = (id: string): void => {
    confirmRestoreId.value = undefined;
    void restore(id);
};
</script>

<template>
    <div class="flex min-h-0 flex-1 flex-col">
        <SectionHeader v-if="heading" :label="words.restorePoints" density="dense" class="shrink-0 border-b border-line pl-3 pr-2 py-1.5">
            <template #actions>
                <Icon name="spinner" v-if="busy" class="text-xs text-muted" spin :aria-label="t(`workspace.words.working`)" />
                <button
                    type="button"
                    :class="ui.iconButton()"
                    @click="refetch()"
                    v-tooltip.right="t(`ui.action.refresh`)"
                    :aria-label="t(`workspace.historyPanel.refresh`, { toLowerCase: words.restorePoints.toLowerCase() })"
                >
                    <Icon name="refresh" class="text-xs" :spin="isLoading" />
                </button>
            </template>
        </SectionHeader>

        <p v-if="error" class="shrink-0 truncate px-3 py-1 text-2xs text-danger" v-tooltip.right.overflow="error">{{ error }}</p>
        <Notice v-if="actionError" :of="actionError" class="mx-2 shrink-0" />

        <BackupStanding v-if="maker" />

        <!-- Under a host's tab strip, 8px down like every part's first block; under its own heading, 4px. -->
        <div class="min-h-0 flex-1 overflow-auto" :class="heading ? `py-1` : `pt-2 pb-1`">
            <p v-if="snapshots.length === 0" class="px-3 py-2 text-2xs text-subtle">{{ words.restoreEmpty }}</p>
            <!-- No hairline per row. The open row is the kit's pick: its glyph and label inked, its files stepped in below. -->
            <div v-for="snapshot in snapshots" :key="snapshot.id" class="cv-row">
                <button
                    type="button"
                    class="ui-row-select flex w-full items-center gap-2 pl-3 pr-2 py-1.5 text-left max-md:min-h-11"
                    :class="{ 'ui-row-select-on': selectedId === snapshot.id }"
                    @click="select(snapshot)"
                >
                    <Icon class="text-2xs text-subtle" :name="selectedId === snapshot.id ? 'chevron-down' : 'chevron-right'" />
                    <Icon
                        data-select-glyph
                        class="shrink-0 text-2xs"
                        :class="selectedId === snapshot.id ? `` : `text-muted`"
                        :name="TRIGGER_META[snapshot.trigger].icon"
                    />
                    <span data-select-title class="min-w-0 flex-1 truncate text-xs text-content" v-tooltip.right.overflow="snapshot.label">{{
                        snapshot.label ?? TRIGGER_META[snapshot.trigger].title
                    }}</span>
                    <span class="shrink-0 text-2xs text-muted">{{ timeAgo(snapshot.at) }}</span>
                </button>

                <div v-if="selectedId === snapshot.id" class="pb-1.5 pl-4 pr-2">
                    <p v-if="diffLoading" class="py-1 text-2xs text-subtle">{{ t(`workspace.words.loadingChanges`) }}</p>
                    <p v-else-if="changes.length === 0" class="py-1 text-2xs text-subtle">{{ t(`workspace.historyPanel.noFileChangesRecorded`) }}</p>
                    <button
                        v-for="change in changes"
                        :key="`${change.scope}/${change.path}`"
                        type="button"
                        class="cv-file flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left transition-colors hover:bg-overlay max-md:min-h-11"
                        @click="openDiff(change, 'preview')"
                        @dblclick="openDiff(change, 'keep')"
                    >
                        <ChangeStatusMark :status="change.status" />
                        <!-- Bidi isolation keeps paths ordered; the tooltip shows their full value. -->
                        <span class="truncate text-2xs text-muted max-md:text-xs" dir="rtl" v-tooltip.right.overflow="changeLabel(change)"
                            ><bdi>{{ changeLabel(change) }}</bdi></span
                        >
                    </button>

                    <div class="mt-1.5 flex items-center gap-2">
                        <template v-if="confirmRestoreId === snapshot.id">
                            <!-- Not decoration: an open chat is reasoning about these files and must be told they moved. -->
                            <span class="flex-1 text-2xs text-warning">{{ words.restoreConfirm }}</span>
                            <Button tier="accent" size="small" tone="danger" @click="confirmRestore(snapshot.id)">{{ words.restore }}</Button>
                            <Button size="small" tier="quiet" :label="t(`ui.action.cancel`)" @click="confirmRestoreId = undefined" />
                        </template>
                        <Button
                            v-else
                            size="small"
                            tier="boring"
                            :disabled="busy"
                            @click="confirmRestoreId = snapshot.id"
                            v-tooltip.right="{ title: t(`workspace.historyPanel.filesOnly`), note: t(`workspace.historyPanel.currentSavedFirst`) }"
                        >
                            <Icon name="history" class="mr-1 text-2xs" />{{ words.restore }}
                        </Button>
                    </div>
                </div>
            </div>
        </div>
    </div>
</template>

<style scoped>
/* Cheap windowing without a virtual scroller: content-visibility skips paint for off-screen rows. */
.cv-row {
    content-visibility: auto;
    contain-intrinsic-size: auto 34px;
}
.cv-file {
    content-visibility: auto;
    contain-intrinsic-size: auto 22px;
}
</style>
