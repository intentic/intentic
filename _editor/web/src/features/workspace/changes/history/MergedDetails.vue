<!-- What an opened timeline row holds: each merge with its files, the chats it came from, and the press that takes it back out. -->
<script setup lang="ts">
import type { DiffPayload } from "@intentic/extension-api";
import { Button, ConfirmDialog, Notice } from "@intentic/ui";
import { formatClock } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import { useAudience } from "../../../../app/useAudience";
import { useTier } from "../../../../client/sandbox/useTier";
import { here, page } from "../../../../lib/routes/links";
import { type MergedRow, mergedLine } from "../../../../models/changes/merged/mergedTimeline";
import { homeRevertKey, homeRevertRun, type RevertRefusal } from "../../../../models/home/homeCommits";
import type { OpenMode } from "../../../../models/workspace/tabs/workspaceTabs";
import { useOperation } from "../../../../workbench/operations/operations";
import MergedCommitFiles from "./MergedCommitFiles.vue";

const t = useT();
const { maker } = useAudience();
const { canShip } = useTier();

const { row } = defineProps<{ row: MergedRow }>();
const emit = defineEmits<{ "open-diff": [payload: DiffPayload, mode: OpenMode] }>();

// A row of several merges shows the head of each one's files.
const FILES_OF_ONE = 8;
const FILES_OF_MANY = 3;

// Undoing is a new commit per merge, newest first, as a home chat's "Undo" makes them (models/home/homeCommits.ts), and
// runs in the operations ledger: the row may be shut, or the panel left, while git still works.
const undo = computed(() => ({
    land: row.commits[0]?.sha ?? row.key,
    commits: row.commits.toReversed().map(({ repo, sha }) => ({ repo, sha })),
}));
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
const count = computed(() => row.commits.length);
</script>

<template>
    <div class="flex min-w-0 flex-col gap-2.5 pt-1 pb-3">
        <section v-for="commit in row.commits" :key="commit.sha" class="min-w-0">
            <h4 v-if="count > 1" class="flex items-baseline gap-2 pb-0.5 text-2xs text-content">
                <span class="min-w-0 flex-1 break-words">{{ mergedLine(commit) }}</span>
                <span class="shrink-0 text-subtle tabular-nums">{{ formatClock(commit.at) }}</span>
            </h4>
            <MergedCommitFiles :commit="commit" :shown="count > 1 ? FILES_OF_MANY : FILES_OF_ONE" @open-diff="(payload, mode) => emit(`open-diff`, payload, mode)" />
        </section>

        <Notice v-for="line in refused" :key="line" tone="warning">{{ line }}</Notice>

        <div class="flex flex-wrap items-center gap-1.5">
            <Button
                v-for="session in chats"
                :key="session.id"
                size="small"
                thumb
                tier="boring"
                class="max-w-full"
                :label="chats.length === 1 ? t(`workspace.historyPanel.openChat`) : session.title"
                :as="RouterLink"
                :to="here(page.agent(session.id))"
            />
            <Button v-if="canShip && !row.reverted" size="small" thumb tier="quiet" tone="danger" :label="undoWord" :loading="work.busy.value" @click="confirming = true" />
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
