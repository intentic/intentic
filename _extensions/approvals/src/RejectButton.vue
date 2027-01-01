<!-- The no to an item, which only opens the question (RejectDialog.vue): Reject for one never tried, Discard for one that was. -->
<script setup lang="ts">
import type { ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { Button } from "@intentic/extension-ui";
import { computed } from "vue";
import { headlineOf } from "./writes/continueAll";
import { t } from "./i18n.js";

const { item } = defineProps<{ item: ApprovalSummary }>();
const emit = defineEmits<{ reject: [] }>();

const tried = computed(() => item.status === `failed` || item.status === `blocked`);
const name = computed(() => headlineOf(item));
</script>

<template>
    <Button
        :label="tried ? t(`approvalsView.discard`) : t(`approvalsView.reject2`)"
        :aria-label="tried ? t(`approvalsView.discardItem`, { item: name }) : t(`approvalsView.reject`, { item: name })"
        size="small"
        thumb
        tier="quiet"
        tone="danger"
        @click="emit(`reject`)"
    />
</template>
