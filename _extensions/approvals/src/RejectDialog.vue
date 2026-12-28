<!-- Asks before an item's file is deleted, which has no undo, naming the item; a done one's asks about the record only, and says so. -->
<script setup lang="ts">
import type { ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { ConfirmDialog } from "@intentic/extension-ui";
import { computed } from "vue";
import ApprovalMark from "./rows/ApprovalMark.vue";
import { headlineOf } from "./writes/bulkRun";
import { t } from "./i18n.js";

const { item, loading } = defineProps<{
    /** The item asked about; none, and nothing is open. */
    item: ApprovalSummary | undefined;
    platformOf: (item: ApprovalSummary) => string;
    logoOf: (item: ApprovalSummary) => string | undefined;
    loading: boolean;
}>();
const emit = defineEmits<{ cancel: []; confirm: [item: ApprovalSummary] }>();

// The dialog asks in the words of the button that opened it.
const words = computed(() => {
    if (item?.status === `done`) {
        return { header: t(`approvalsView.removeRecord`), confirm: t(`approvalsView.remove`) };
    }
    return item?.status === `failed` || item?.status === `blocked`
        ? { header: t(`approvalsView.discardThis`), confirm: t(`approvalsView.discard`) }
        : { header: t(`approvalsView.reject3`), confirm: t(`approvalsView.reject2`) };
});
</script>

<template>
    <ConfirmDialog
        :open="item !== undefined"
        :header="words.header"
        :confirm-label="words.confirm"
        confirm-icon="trash"
        :items="item === undefined ? [] : [item]"
        :loading="loading"
        @cancel="emit(`cancel`)"
        @confirm="item && emit(`confirm`, item)"
    >
        <template v-if="item" #description>
            <template v-if="item.status !== `done`">{{ t(`approvalsView.fileDeletedAgentWould`) }}</template>
            <template v-else-if="item.kind === `post`">{{ t(`approvalsView.postStaysUpOn`, { rejecting: platformOf(item) }) }}</template>
            <template v-else>{{ t(`approvalsView.whatDoneStaysDone`) }}</template>
        </template>
        <template #item="{ item: named }">
            <ApprovalMark :item="named" :name="platformOf(named)" :logo="logoOf(named)" :size="20" />
            <span class="min-w-0 truncate">{{ headlineOf(named) }}</span>
        </template>
    </ConfirmDialog>
</template>
