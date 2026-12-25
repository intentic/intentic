<!-- A timeline row's menu, one for the whole list: taking its work back out. It is behind a right click or a long press, and
     asks first by naming what goes, since a button in every opened row was one slip from undoing a day's work. -->
<script setup lang="ts">
import { ConfirmDialog, ContextMenu, Notice } from "@intentic/ui";
import { formatClock } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, ref, shallowRef } from "vue";
import { useAudience } from "../../../../app/useAudience";
import { type MergedRow, updatesOf } from "../../../../models/changes/merged/mergedTimeline";
import { homeRevertKey, homeRevertRun, type RevertRefusal } from "../../../../models/home/homeCommits";
import { useOperation } from "../../../../workbench/operations/operations";

const t = useT();
const { maker } = useAudience();

const row = shallowRef<MergedRow>();
const menu = ref<InstanceType<typeof ContextMenu>>();
const confirming = ref(false);

const updates = computed(() => updatesOf(row.value?.commits ?? []));
const undoWord = computed(() => (maker.value ? t(`chat.noticeHomeCommit.plain.undo`) : t(`chat.noticeHomeCommit.revert`)));
const items = computed<MenuItem[]>(() => [
    {
        label: undoWord.value,
        icon: `undo`,
        // The line may be set to one of its updates, or shut: all of them go.
        ...(updates.value.length > 1 ? { hint: t(`workspace.historyPanel.updates`, { count: updates.value.length }, updates.value.length) } : {}),
        command: () => (confirming.value = true),
    },
]);

// Undoing is a new commit per merge, newest first, as a home chat's "Undo" makes them (models/home/homeCommits.ts), and
// runs in the operations ledger: the panel may be left while git still works.
const undo = computed(() => ({
    land: row.value?.commits[0]?.sha ?? ``,
    commits: (row.value?.commits ?? []).toReversed().map(({ repo, sha }) => ({ repo, sha })),
}));
const count = computed(() => undo.value.commits.length);
const work = useOperation<RevertRefusal[]>(() => homeRevertKey(undo.value.land));
const refused = computed(() => [
    ...(work.failure.value === undefined ? [] : [work.failure.value.title]),
    ...(work.value.value ?? []).map(({ repo, reason }) =>
        reason === `` ? t(`chat.noticeHomeCommit.revertFailed`, { repo }) : t(`chat.noticeHomeCommit.revertFailedWhy`, { repo, reason }),
    ),
]);
// What would not go back is said in the question that asked for it, raised again if it was put away meanwhile.
const run = async (): Promise<void> => {
    const asked = row.value;
    const ended = await work.run(homeRevertRun(undo.value, undefined));
    if (ended?.failure !== undefined || (ended?.value ?? []).length > 0) {
        row.value = asked;
        confirming.value = true;
    } else if (row.value === asked) {
        confirming.value = false;
    }
};
const putAway = (): void => {
    confirming.value = false;
    if (!work.busy.value) {
        work.dismiss();
    }
};

defineExpose({
    open: (event: Event, asked: MergedRow): void => {
        row.value = asked;
        menu.value?.show(event);
    },
});
</script>

<template>
    <ContextMenu ref="menu" :model="items" :header="row?.lead" :min-width="9" />
    <ConfirmDialog
        :open="confirming"
        :header="maker ? t(`chat.noticeHomeCommit.plain.confirmHeader`) : t(`chat.noticeHomeCommit.confirmHeader`, { count }, count)"
        :description="maker ? t(`chat.noticeHomeCommit.plain.confirmBody`) : t(`chat.noticeHomeCommit.confirmBody`, { count }, count)"
        :items="updates"
        :confirm-label="undoWord"
        confirm-icon="undo"
        :loading="work.busy.value"
        @cancel="putAway"
        @confirm="run"
    >
        <template #item="{ item }">
            <time class="shrink-0 text-sm text-subtle tabular-nums" :datetime="new Date(item.at).toISOString()">{{ formatClock(item.at) }}</time>
            <span class="min-w-0 truncate text-sm" v-tooltip.top.overflow="item.lead">{{ item.lead }}</span>
        </template>
        <Notice v-for="line in refused" :key="line" tone="warning" class="mt-3">{{ line }}</Notice>
    </ConfirmDialog>
</template>
