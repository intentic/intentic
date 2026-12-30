<!-- The way to the conversation that carried an item out, or to the one the slot names: what a person reads when the card is not
enough. -->
<script setup lang="ts">
import { appLink, ui } from "@intentic/extension-ui";
import { computed } from "vue";
import { host } from "./host";
import { t } from "./i18n.js";

const { item } = defineProps<{ /** An item, one of its earlier tries, or the agent that was on it. */ item: { readonly conversationId?: string | undefined } }>();

const link = computed(() => {
    const id = item.conversationId;
    // Absent for an item an extension carries out, and on one from a daemon before it was recorded.
    return id === undefined ? undefined : appLink(host().href(host().links.agent(id)), () => host().chat.openAgent(id));
});
</script>

<template>
    <a v-if="link" v-bind="link" :class="ui.textButton()"><slot>{{ t(`approvalsView.seeRun`) }}</slot></a>
</template>
