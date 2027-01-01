<!-- An item the reader said yes to that has not gone out yet: when it does, with the way to stop it, over all of it. -->
<script setup lang="ts">
import type { ApprovalMaker, ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { Icon } from "@intentic/extension-ui";
import { computed } from "vue";
import type { Movement } from "../board/queue";
import HoldControl from "../HoldControl.vue";
import ItemBody from "../ItemBody.vue";
import ItemFacts from "../ItemFacts.vue";
import { countdownWords } from "../postText";
import RejectButton from "../RejectButton.vue";
import RunLink from "../RunLink.vue";
import ScheduleControl from "../ScheduleControl.vue";
import { headlineOf } from "../writes/continueAll";
import { t } from "../i18n.js";
import CardLayout from "./CardLayout.vue";

const { item, movement, now } = defineProps<{
    item: ApprovalSummary;
    movement: Movement;
    /** What it waits behind, for `behind`: a blocked one is the reader's to clear. */
    behindBlocked: boolean;
    /** Where it goes and as whom, where the board's line does not say so. */
    place: string | undefined;
    /** The chat that prepared it. */
    maker?: ApprovalMaker | undefined;
    now: number;
    canShip: boolean;
    disabled: boolean;
}>();
const emit = defineEmits<{ hold: []; now: []; reschedule: [at: number | undefined]; reject: [] }>();

const name = computed(() => headlineOf(item));
const leaves = computed(() => {
    const left = (item.scheduledAt ?? 0) - now;
    return left <= 0 ? countdownWords(left) : t(`approvalsView.inWhen`, { when: countdownWords(left) });
});
</script>

<template>
    <CardLayout>
        <template #facts><ItemFacts :item="item" :place="place" :maker="maker" /></template>
        <ItemBody :item="item" />
        <template #when>
            <template v-if="movement === `running`">
                <span class="flex items-center gap-1.5"><Icon name="spinner" spin class="text-link" />{{ t(`approvalsView.running`) }}</span>
                <RunLink :item="item" />
            </template>
            <ScheduleControl v-else-if="movement === `scheduled`" :at="item.scheduledAt" :label="name" :fixed="!canShip" @change="(at) => emit(`reschedule`, at)" />
            <span v-else-if="movement === `soon`" class="tabular-nums text-warning">{{ t(`approvalsView.goesAhead`, { when: leaves }) }}</span>
            <span v-else>{{ behindBlocked ? t(`approvalsView.heldBehindBlocked`) : t(`approvalsView.heldBehindRunning`) }}</span>
        </template>
        <template v-if="canShip && movement !== `running`" #actions>
            <RejectButton v-if="movement !== `soon`" :item="item" @reject="emit(`reject`)" />
            <HoldControl :item="item" :label="name" :movement="movement" :disabled="disabled" @stop="emit(`hold`)" @now="emit(`now`)" />
        </template>
    </CardLayout>
</template>
