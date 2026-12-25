<script setup lang="ts">
import { SANDBOX_RECOVERY_DAYS as RECOVERY_DAYS } from "@intentic/api-contract";
import {
    Button,
    Notice,
    type NoticeModel,
    Page,
    PageHeader,
    Row,
    RowGroup,
    RowNote,
    SandboxLogo,
    SkeletonRows,
    toneInk,
    useDevice,
} from "@intentic/ui";
import { formatDateTime, formatDayMonthTime } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount } from "vue";
import { useRouter } from "vue-router";
import { useSandbox } from "../../client/sandbox/useSandbox";
import ProgressMeter from "../../components/progress/ProgressMeter.vue";
import { useBusySince, useProgress } from "../../components/progress/useProgress";
import { daysLeft, trashLanes, trashState } from "../../models/home/trashWindow";
import { useSandboxTrash } from "../../models/home/sandboxTrash";
import { toInside, page } from "../../lib/routes/links";
import TrashLaneExplainer from "./TrashLaneExplainer.vue";

// THE ACCOUNT'S DELETED SANDBOXES, a page of the account's beside Settings (lib/routes/home.ts `DELETED_PATH`), reached
// from the account menu beside Settings (AccountPanel.vue), the palette and a removal's receipt; no longer from the foot
// of the lists of sandboxes (the switcher, Home's rail), where it outweighed the boxes until 2026-10-27. Not a
// section of any one sandbox's screen: it sat at the foot of a sandbox's Devices board until 2026-10-27, where boxes
// that never ran anywhere near that sandbox read as if they had. Recovery must also work with no sandbox left at all.
//
// One list per lane, since the lane decides what a restore brings back: said once over its list, not under every row.
// A row is the box as the switcher drew it (its logo and name), when it was deleted, which is what tells two boxes of
// one name apart, and how long it can still come back.

const t = useT();
const sandbox = useSandbox();
const trash = useSandboxTrash();

const state = computed(() =>
    trashState({ rows: trash.recoverable.value.length, read: trash.deleted.value !== undefined, readError: trash.readError.value !== undefined }),
);
const lanes = computed(() => trashLanes(trash.recoverable.value));
const laneLabel = (lane: string): string => (lane === `cloud` ? t(`sandbox.placement.cloudLabel`) : t(`sandbox.recentlyDeleted.ownLane`));

// A failed restore and a failed read are both said above the lists; a failed re-read leaves the rows it had.
const notice = computed<NoticeModel | undefined>(() => {
    if (trash.failed.value !== undefined) {
        return { tone: `danger`, title: t(`sandbox.recentlyDeleted.couldntRestore`), detail: trash.failed.value };
    }
    if (trash.readError.value !== undefined) {
        return { tone: `danger`, title: t(`sandbox.recentlyDeleted.couldntRead`), detail: trash.readError.value };
    }
    return undefined;
});

// How long a restore has run, under its row: bringing a hosted machine back is the platform's work and is not instant.
const restoreWait = useProgress(useBusySince(() => trash.restoring.value !== undefined));

// Restoring makes it the active sandbox: the reader asked for that box back, and an own-machine one has a connection
// to set up again, which is the next thing its screen asks for. A phone draws no sandboxes beside this page, so the row
// went and nothing said where to: there it opens the box's own board, unless the reader has left the page meanwhile.
const { mobile } = useDevice();
const router = useRouter();
let here = true;
onBeforeUnmount(() => {
    here = false;
});
const restore = async (trashId: string): Promise<void> => {
    const restored = await trash.restore(trashId);
    if (restored === undefined) {
        return;
    }
    sandbox.select(restored.id);
    if (mobile.value && here) {
        void router.push(toInside(restored.id, page.agents()));
    }
};

const deletedAt = (row: { readonly deletedAt: string }): string =>
    t(`sandbox.recentlyDeleted.deletedAt`, { when: formatDayMonthTime(Date.parse(row.deletedAt)) });
const left = (row: { readonly purgeAfter: string }): string =>
    t(`sandbox.recentlyDeleted.daysLeftToRestore`, { count: daysLeft(row.purgeAfter) }, daysLeft(row.purgeAfter));
// The last day in the warning's ink: the one row that will not be here tomorrow.
const leftInk = (row: { readonly purgeAfter: string }, rest: string): string => (daysLeft(row.purgeAfter) === 1 ? toneInk(`warning`) : rest);
</script>

<template>
    <Page>
        <PageHeader
            :title="t(`sandbox.words.recentlyDeleted`)"
            :description="t(`sandbox.recentlyDeleted.window`, { count: RECOVERY_DAYS }, RECOVERY_DAYS)"
        />

        <div class="flex flex-col gap-6">
            <Notice v-if="notice" :of="notice" />

            <!-- One lane, its heading a bar: which machines had anything deleted is not known yet. -->
            <RowGroup v-if="state === `reading`" role="status" aria-busy="true" :aria-label="t(`sandbox.recentlyDeleted.reading`)">
                <template #label><span class="skeleton block h-2.5 w-24" aria-hidden="true" /></template>
                <SkeletonRows :rows="2" description meta />
            </RowGroup>

            <RowGroup v-else-if="state === `empty`">
                <RowNote variant="empty">{{ t(`sandbox.recentlyDeleted.nothingToRestore`) }}</RowNote>
            </RowGroup>

            <RowGroup v-for="group in lanes" :key="group.lane" :label="laneLabel(group.lane)">
                <!-- What restoring one of these brings back is the same for every row in the lane: the lane's (i). -->
                <template #info>
                    <TrashLaneExplainer :label="t(`settings.explainers.about`, { name: laneLabel(group.lane) })" :lane="group.lane" />
                </template>
                <Row v-for="row in group.rows" :key="row.id" :title="row.name" :description="mobile ? undefined : deletedAt(row)">
                    <template #lead="{ mark }"><SandboxLogo :size="mark" :image="row.image" :name="row.name" /></template>
                    <!-- On a phone the days left join the date, so Restore stands beside the name rather than on a line under it. -->
                    <template v-if="mobile" #description>
                        {{ deletedAt(row) }} · <span class="whitespace-nowrap" :class="leftInk(row, ``)">{{ left(row) }}</span>
                    </template>
                    <template v-else #meta>
                        <span
                            class="text-2xs"
                            :class="leftInk(row, `text-subtle`)"
                            :title="t(`sandbox.recentlyDeleted.goneAt`, { when: formatDateTime(Date.parse(row.purgeAfter)) })"
                            >{{ left(row) }}</span
                        >
                    </template>
                    <!-- Quiet: the same press down every row, so the list does not become a column of boxes. -->
                    <template #control>
                        <Button
                            size="small"
                            tier="quiet"
                            :label="t(`ui.action.restore`)"
                            :loading="trash.restoring.value === row.id"
                            :disabled="trash.restoring.value !== undefined"
                            @click="void restore(row.id)"
                        />
                    </template>
                    <template v-if="restoreWait && trash.restoring.value === row.id" #below>
                        <ProgressMeter
                            :progress="restoreWait"
                            :what="row.hosted ? t(`sandbox.recentlyDeleted.restoringHostedNote`) : t(`sandbox.recentlyDeleted.restoringOwnNote`)"
                        />
                    </template>
                </Row>
            </RowGroup>
        </div>
    </Page>
</template>
