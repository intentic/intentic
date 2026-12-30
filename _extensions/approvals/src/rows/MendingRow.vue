<!-- An item that failed and has an agent on the cause: a line among what is on its way, since it asks nothing of the reader until
that agent is through. -->
<script setup lang="ts">
import type { ApprovalFix, ApprovalMaker, ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { DisclosureRow, timeAgo } from "@intentic/extension-ui";
import { computed } from "vue";
import { toldOf, triesOf } from "../failure/failure";
import FailureDetails from "../failure/FailureDetails.vue";
import FixChip from "../failure/FixChip.vue";
import RunLink from "../RunLink.vue";
import { headlineOf } from "../writes/bulkRun";
import { t } from "../i18n.js";
import ApprovalMark from "./ApprovalMark.vue";
import RejectButton from "./RejectButton.vue";

const { item } = defineProps<{ item: ApprovalSummary; fix: ApprovalFix; maker?: ApprovalMaker | undefined; platform: string; logo?: string | undefined; canShip: boolean; open: boolean }>();
const emit = defineEmits<{ "update:open": [open: boolean]; reject: [] }>();

const name = computed(() => headlineOf(item));
// Its card's own facts in the row's quiet ink, not the card's red: nothing here is the reader's to do yet.
const standing = computed(() => {
    const stopped = item.finishedAt ?? item.startedAt;
    const tries = triesOf(item);
    return [
        stopped === undefined ? t(`approvalsView.failed`) : t(`approvalsView.failedWhen`, { when: timeAgo(stopped) }),
        ...(tries === undefined ? [] : [t(`failure.tried`, { count: tries }, tries)]),
    ].join(` · `);
});
</script>

<template>
    <DisclosureRow :title="name" :description="standing" :open="open" controls="under" @update:open="(next: boolean) => emit(`update:open`, next)">
        <!-- Whole once open: a name cut there too would be read nowhere. -->
        <template v-if="open" #title><span class="block wrap-anywhere">{{ name }}</span></template>
        <template #lead="{ mark }"><ApprovalMark :item="item" :name="platform" :logo="logo" :size="mark" /></template>
        <template #control><FixChip :fix="fix" /></template>
        <template #below>
            <div class="flex flex-col items-start gap-3 pt-1 pb-1">
                <p class="max-w-read text-sm text-content wrap-anywhere">{{ toldOf(item).words }}</p>
                <FailureDetails :item="item" class="w-full" />
                <RunLink v-if="maker" :item="maker">{{ t(`approvalsView.seeMaker`) }}</RunLink>
                <RejectButton v-if="canShip" :item="item" class="-ml-2" @reject="emit(`reject`)" />
            </div>
        </template>
    </DisclosureRow>
</template>
