<!-- One finished item: what was done, how it came out in a line, when. A press opens the whole report over what was approved. -->
<script setup lang="ts">
import type { ApprovalMaker, ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { Button, DisclosureRow, formatTimestamp, Icon, Markdown, ui } from "@intentic/extension-ui";
import { computed } from "vue";
import { doneAt } from "../board/queue";
import RunLink from "../RunLink.vue";
import { headlineOf } from "../writes/bulkRun";
import { t } from "../i18n.js";
import ApprovalMark from "./ApprovalMark.vue";
import ItemRecord from "./ItemRecord.vue";

const { item, place, now, open } = defineProps<{
    item: ApprovalSummary;
    /** Where it went and as whom. */
    place: string | undefined;
    platform: string;
    /** The chat that prepared it. */
    maker?: ApprovalMaker | undefined;
    logo?: string | undefined;
    now: number;
    canShip: boolean;
    open: boolean;
}>();
const emit = defineEmits<{ "update:open": [open: boolean]; remove: [] }>();

const name = computed(() => headlineOf(item));
// A result that is an address is somewhere to go; anything else is the run's report, which can be any length.
const address = computed(() => (item.result !== undefined && /^https?:\/\/\S+$/.test(item.result.trim()) ? item.result.trim() : undefined));
const report = computed(() => (address.value === undefined ? item.result : undefined));
// Shut, the report's opening tells two rows of one name apart; open, it is read whole below and the line says the rest.
const line = computed(() => (open || report.value === undefined ? place : report.value));
</script>

<template>
    <DisclosureRow :title="name" :description="line" :open="open" controls="under" @update:open="(next: boolean) => emit(`update:open`, next)">
        <!-- Whole once open: a name cut there too would be read nowhere. -->
        <template v-if="open" #title><span class="block wrap-anywhere">{{ name }}</span></template>
        <template #lead="{ mark }"><ApprovalMark :item="item" :name="platform" :logo="logo" :size="mark" idle /></template>
        <template #meta>
            <span v-if="item.finishedAt !== undefined" class="text-xs text-muted" v-tooltip.top="formatTimestamp(item.finishedAt)">{{ doneAt(item.finishedAt, now) }}</span>
        </template>
        <template v-if="address" #control>
            <a :href="address" target="_blank" rel="noopener" :class="ui.textButton()" v-tooltip.top="address">
                {{ t(`approvalsView.open`) }}<Icon name="external-link" class="text-2xs" />
            </a>
        </template>
        <template #below>
            <div class="flex flex-col gap-4 pt-1 pb-1">
                <Markdown v-if="report" :source="report" class="max-w-read wrap-anywhere" style="--prose-size: 0.875rem; --prose-code: 0.8125rem" />
                <div>
                    <p v-if="item.kind === `post` || item.details" class="mb-1.5 text-xs font-medium text-muted">{{ t(`approvalsView.whatYouApproved`) }}</p>
                    <ItemRecord :item="item" />
                </div>
                <div class="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <RunLink :item="item" />
                    <RunLink v-if="maker" :item="maker">{{ t(`approvalsView.seeMaker`) }}</RunLink>
                    <Button
                        v-if="canShip"
                        :label="t(`approvalsView.removeFromList`)"
                        :aria-label="t(`approvalsView.removeList`, { item: name })"
                        size="small"
                        tier="quiet"
                        tone="danger"
                        class="-ml-2"
                        @click="emit(`remove`)"
                    />
                </div>
            </div>
        </template>
    </DisclosureRow>
</template>
