<!-- One finished item: how it came out, over what was approved. -->
<script setup lang="ts">
import type { ApprovalMaker, ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { Button, formatTimestamp, Icon, ui } from "@intentic/extension-ui";
import { computed } from "vue";
import FoldedProse from "../FoldedProse.vue";
import ItemBody from "../ItemBody.vue";
import ItemFacts from "../ItemFacts.vue";
import RunLink from "../RunLink.vue";
import { headlineOf } from "../writes/continueAll";
import { t } from "../i18n.js";
import CardLayout from "./CardLayout.vue";

const { item } = defineProps<{
    item: ApprovalSummary;
    /** Where it went and as whom. */
    place: string | undefined;
    /** The chat that prepared it. */
    maker?: ApprovalMaker | undefined;
    canShip: boolean;
}>();
const emit = defineEmits<{ remove: [] }>();

// A result that is an address is somewhere to go; anything else is the run's report, which can be any length.
const address = computed(() => (item.result !== undefined && /^https?:\/\/\S+$/.test(item.result.trim()) ? item.result.trim() : undefined));
const report = computed(() => (address.value === undefined ? item.result : undefined));
</script>

<template>
    <CardLayout>
        <template #facts><ItemFacts :item="item" :place="place" :maker="maker" /></template>
        <FoldedProse v-if="report" :source="report" fine class="wrap-anywhere" />
        <div>
            <p v-if="report && (item.kind === `post` || item.details)" class="mb-1.5 text-2xs font-medium text-muted">{{ t(`approvalsView.whatYouApproved`) }}</p>
            <ItemBody :item="item" />
        </div>
        <template #when>
            <a v-if="address" :href="address" target="_blank" rel="noopener" :class="ui.textButton()" v-tooltip.top="address">
                {{ t(`approvalsView.open`) }}<Icon name="external-link" class="text-2xs" />
            </a>
            <RunLink :item="item" />
            <span v-if="item.finishedAt !== undefined" class="tabular-nums">{{ formatTimestamp(item.finishedAt) }}</span>
        </template>
        <template v-if="canShip" #actions>
            <Button :label="t(`approvalsView.remove`)" :aria-label="t(`approvalsView.removeList`, { item: headlineOf(item) })" size="small" thumb tier="quiet" tone="danger" @click="emit(`remove`)" />
        </template>
    </CardLayout>
</template>
