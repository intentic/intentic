<!-- What an opened timeline row holds: the files its work changed, by module, the chat it came from, and the press that
     takes it back out. A row of several updates reads as one, or as the one of them its line was set to. -->
<script setup lang="ts">
import type { DiffPayload } from "@intentic/extension-api";
import { Await, ConfirmDialog, Notice, SkeletonRows, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import { useAudience } from "../../../../app/useAudience";
import { useTier } from "../../../../client/sandbox/useTier";
import { here, page } from "../../../../lib/routes/links";
import type { MergedFile } from "../../../../models/changes/merged/mergedFiles";
import type { MergedRow, Update } from "../../../../models/changes/merged/mergedTimeline";
import { mergedTab, mergedTabId, readMergedTab, useMergedFiles } from "../../../../models/changes/merged/useMergedFiles";
import { homeRevertKey, homeRevertRun, type RevertRefusal } from "../../../../models/home/homeCommits";
import type { OpenMode } from "../../../../models/workspace/tabs/workspaceTabs";
import { useWorkspaceTabs } from "../../../../models/workspace/tabs/useWorkspaceTabs";
import { useOperation } from "../../../../workbench/operations/operations";
import HistoryFiles from "./HistoryFiles.vue";

const t = useT();
const { maker } = useAudience();
const { canShip } = useTier();
const { activeId, fillDiff } = useWorkspaceTabs();

const { row, update } = defineProps<{
    row: MergedRow;
    /** The one update to show of the row's several; all of them without it. */
    update?: Update | undefined;
}>();
const emit = defineEmits<{ "open-diff": [payload: DiffPayload, mode: OpenMode] }>();

const files = useMergedFiles(() => update?.commits ?? row.commits);
const openDiff = (file: MergedFile, mode: OpenMode): void => {
    emit(`open-diff`, { ...mergedTab(file), pending: true }, mode);
    void readMergedTab(file).then(fillDiff);
};
const currentOf = (listed: readonly MergedFile[]): string | undefined => listed.find((file) => mergedTabId(file) === activeId.value)?.key;

// Undoing is a new commit per merge, newest first, as a home chat's "Undo" makes them (models/home/homeCommits.ts), and
// runs in the operations ledger: the row may be shut, or the panel left, while git still works.
const undo = computed(() => ({
    land: row.commits[0]?.sha ?? row.key,
    commits: row.commits.toReversed().map(({ repo, sha }) => ({ repo, sha })),
}));
const count = computed(() => row.commits.length);
const work = useOperation<RevertRefusal[]>(() => homeRevertKey(undo.value.land));
const confirming = ref(false);
const run = async (): Promise<void> => {
    await work.run(homeRevertRun(undo.value, undefined));
    confirming.value = false;
};
const refused = computed(() => [
    ...(work.failure.value === undefined ? [] : [work.failure.value.title]),
    ...(work.value.value ?? []).map(({ repo, reason }) =>
        reason === `` ? t(`chat.noticeHomeCommit.revertFailed`, { repo }) : t(`chat.noticeHomeCommit.revertFailedWhy`, { repo, reason }),
    ),
]);
const undoWord = computed(() => (maker.value ? t(`chat.noticeHomeCommit.plain.undo`) : t(`chat.noticeHomeCommit.revert`)));
// A session without a name is somebody's private one, or gone: there is no chat to open.
const chats = computed(() => row.sessions.filter((session) => session.title !== undefined));
</script>

<template>
    <div class="flex min-w-0 flex-col pb-2">
        <div class="pr-1 pl-8.5">
            <Await :of="files">
                <template #fallback><SkeletonRows :rows="3" /></template>
                <template #default="{ data }">
                    <HistoryFiles :key="update?.key" :files="data" :current="currentOf(data)" @open="openDiff" />
                </template>
            </Await>
        </div>

        <Notice v-for="line in refused" :key="line" tone="warning" class="mx-3 mt-1.5">{{ line }}</Notice>

        <div class="flex items-center gap-3 pt-1 pr-3 pl-10">
            <span class="flex min-w-0 flex-1 flex-col items-start">
                <RouterLink v-for="session in chats" :key="session.id" :to="here(page.agent(session.id))" :class="ui.textButton({ size: `xs` }, `max-w-full min-w-0`)">
                    <Icon name="comments" class="shrink-0" /><span class="truncate" v-tooltip.right.overflow="session.title">{{ session.title }}</span>
                </RouterLink>
                <span v-if="row.by" class="max-w-full truncate text-2xs text-muted">{{ row.by }}</span>
            </span>
            <!-- It takes back the whole row, so it is offered beside the whole row's files. -->
            <button v-if="canShip && !row.reverted && !update" type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` }, `shrink-0`)" :disabled="work.busy.value" @click="confirming = true">
                <Icon :name="work.busy.value ? `spinner` : `undo`" :spin="work.busy.value" />{{ undoWord }}
            </button>
        </div>

        <ConfirmDialog
            :open="confirming"
            :header="maker ? t(`chat.noticeHomeCommit.plain.confirmHeader`) : t(`chat.noticeHomeCommit.confirmHeader`, { count }, count)"
            :description="maker ? t(`chat.noticeHomeCommit.plain.confirmBody`) : t(`chat.noticeHomeCommit.confirmBody`, { count }, count)"
            :confirm-label="undoWord"
            confirm-icon="undo"
            :loading="work.busy.value"
            @cancel="confirming = false"
            @confirm="run"
        />
    </div>
</template>
