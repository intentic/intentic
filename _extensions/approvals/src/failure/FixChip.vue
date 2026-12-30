<!-- The agent put on what stopped an item: how it stands, and the way to its conversation. -->
<script setup lang="ts">
import type { ApprovalFix } from "@intentic/sandbox-contract/schemas/approvals";
import { appLink, fixStanceLook, fixStanceWords, Icon } from "@intentic/extension-ui";
import { computed } from "vue";
import { host } from "../host";

const { fix } = defineProps<{ fix: ApprovalFix }>();

const look = computed(() => fixStanceLook(fix.stance));
const words = computed(() => fixStanceWords(fix));
const link = computed(() => appLink(host().href(host().links.agent(fix.conversationId)), () => host().chat.openAgent(fix.conversationId)));
</script>

<template>
    <a v-bind="link" v-tooltip.top="words.hint || undefined" class="ui-chip shrink-0 font-medium" :class="[look.ink, look.chip]">
        <Icon :name="look.icon" :spin="look.spin" class="text-2xs" />
        {{ words.label }}
    </a>
</template>
