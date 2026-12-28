<!-- The way to the conversation that carried an item out: what a person reads when the report is not enough. -->
<script setup lang="ts">
import type { ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { appLink, ui } from "@intentic/extension-ui";
import { computed } from "vue";
import { host } from "./host";
import { t } from "./i18n.js";

const { item } = defineProps<{ item: ApprovalSummary }>();

const link = computed(() => {
    const id = item.conversationId;
    // Absent for an item an extension carries out, and on one from a daemon before it was recorded.
    return id === undefined ? undefined : appLink(host().href(host().links.agent(id)), () => host().chat.openAgent(id));
});
</script>

<template>
    <a v-if="link" v-bind="link" :class="ui.textButton()">{{ t(`approvalsView.seeRun`) }}</a>
</template>
