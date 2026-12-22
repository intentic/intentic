<!-- Asks before an item's file is deleted, which has no undo; a done one's asks about the record only, and says so. -->
<script setup lang="ts">
import type { ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { ConfirmDialog } from "@intentic/extension-ui";
import { computed } from "vue";
import { t } from "./i18n.js";

const { item, nameOf, loading } = defineProps<{
    /** The item asked about; none, and nothing is open. */
    item: ApprovalSummary | undefined;
    nameOf: (item: ApprovalSummary) => string;
    loading: boolean;
}>();
const emit = defineEmits<{ cancel: []; confirm: [item: ApprovalSummary] }>();

const done = computed(() => item?.status === `done`);
</script>

<template>
    <ConfirmDialog
        :open="item !== undefined"
        :header="done ? t(`approvalsView.removeRecord`) : t(`approvalsView.reject3`)"
        :confirm-label="done ? t(`approvalsView.remove`) : t(`approvalsView.reject2`)"
        confirm-icon="trash"
        :loading="loading"
        @cancel="emit(`cancel`)"
        @confirm="item && emit(`confirm`, item)"
    >
        <template v-if="item" #description>
            <template v-if="!done">{{ t(`approvalsView.fileDeletedAgentWould`) }}</template>
            <template v-else-if="item.kind === `post`">{{ t(`approvalsView.postStaysUpOn`, { rejecting: nameOf(item) }) }}</template>
            <template v-else>{{ t(`approvalsView.whatDoneStaysDone`) }}</template>
        </template>
    </ConfirmDialog>
</template>
