<!-- An item the reader said yes to that has not gone out yet: one line saying when it does, with the way to stop it, and all of
it on a press. -->
<script setup lang="ts">
import type { ApprovalMaker, ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { DisclosureRow, StatusBadge } from "@intentic/extension-ui";
import { computed } from "vue";
import type { Movement } from "../board/queue";
import HoldControl from "../HoldControl.vue";
import { countdownWords } from "../postText";
import RunLink from "../RunLink.vue";
import ScheduleControl from "../ScheduleControl.vue";
import { headlineOf } from "../writes/bulkRun";
import { t } from "../i18n.js";
import ApprovalMark from "./ApprovalMark.vue";
import ItemRecord from "./ItemRecord.vue";
import RejectButton from "./RejectButton.vue";

const { item, movement, now } = defineProps<{
    item: ApprovalSummary;
    movement: Movement;
    /** What it waits behind, for `behind`: a blocked one is the reader's to clear. */
    behindBlocked: boolean;
    /** Where it goes and as whom. */
    place: string | undefined;
    platform: string;
    /** The chat that prepared it. */
    maker?: ApprovalMaker | undefined;
    logo?: string | undefined;
    now: number;
    canShip: boolean;
    disabled: boolean;
    open: boolean;
}>();
const emit = defineEmits<{ "update:open": [open: boolean]; hold: []; now: []; reschedule: [at: number | undefined]; reject: [] }>();

const name = computed(() => headlineOf(item));
const leaves = computed(() => {
    const left = (item.scheduledAt ?? 0) - now;
    return left <= 0 ? countdownWords(left) : t(`approvalsView.inWhen`, { when: countdownWords(left) });
});
</script>

<template>
    <DisclosureRow :title="name" :description="place" :open="open" controls="under" @update:open="(next: boolean) => emit(`update:open`, next)">
        <!-- Whole once open: a name cut there too would be read nowhere. -->
        <template v-if="open" #title><span class="block wrap-anywhere">{{ name }}</span></template>
        <template #lead="{ mark }"><ApprovalMark :item="item" :name="platform" :logo="logo" :size="mark" /></template>
        <template v-if="movement !== `scheduled`" #meta>
            <StatusBadge v-if="movement === `running`" variant="info" icon="spinner" spin :label="t(`approvalsView.running`)" size="xs" />
            <span v-else-if="movement === `soon`" class="text-xs text-warning">{{ leaves }}</span>
            <span v-else class="text-xs text-muted">{{ behindBlocked ? t(`approvalsView.heldBehindBlocked`) : t(`approvalsView.heldBehindRunning`) }}</span>
        </template>
        <template #control>
            <RunLink v-if="movement === `running`" :item="item" />
            <template v-else>
                <ScheduleControl v-if="movement === `scheduled`" :at="item.scheduledAt" :label="name" :fixed="!canShip" @change="(at) => emit(`reschedule`, at)" />
                <HoldControl v-if="canShip" :item="item" :label="name" :movement="movement" :disabled="disabled" @stop="emit(`hold`)" @now="emit(`now`)" />
            </template>
        </template>
        <template #below>
            <div class="flex flex-col items-start gap-3 pt-1 pb-1">
                <ItemRecord :item="item" class="w-full" />
                <RunLink v-if="maker" :item="maker">{{ t(`approvalsView.seeMaker`) }}</RunLink>
                <RejectButton v-if="canShip && movement !== `running`" :item="item" class="-ml-2" @reject="emit(`reject`)" />
            </div>
        </template>
    </DisclosureRow>
</template>
