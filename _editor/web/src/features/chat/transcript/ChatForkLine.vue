<script setup lang="ts">
import { ui } from "@intentic/ui";
import { computed } from "vue";
import { useAgents } from "../../../models/fleet/useAgents";
import { usePaneView } from "../../../models/conversations/panel/useChat-view";
import { openAgentConversation } from "../../../models/conversations/panel/useChat-reveal";
import { useT } from "@intentic/ui/i18n";

// Banner at the top of a forked transcript linking back to the chat it inherited turns from, so the two stay
// comparable. Read from the fleet registry rather than the tab, since the registry has carried the fork's source since
// the first turn, unlike a reopened tab.

const t = useT();

const { conversation } = usePaneView();
const { agentById } = useAgents();

const forkedFrom = computed(() => agentById(conversation.value.conversationId)?.forkedFrom);
// Undefined once the source is discarded, which leaves nowhere to link to.
const source = computed(() => (forkedFrom.value === undefined ? undefined : agentById(forkedFrom.value.conversationId)));

const label = computed(() => source.value?.title ?? t(`chat.chatForkLine.sourceChat`));

// Which files the fork started on: the only record of whether inherited turns match today's workspace.
const files = computed(() => (forkedFrom.value?.files === `then` ? t(`chat.chatForkLine.filesThen`) : t(`chat.chatForkLine.filesNow`)));

const openSource = (): void => {
    if (source.value !== undefined) {
        openAgentConversation(source.value);
    }
};
</script>

<template>
    <div v-if="forkedFrom" class="flex items-center justify-center gap-1.5 px-3 pb-1 text-2xs text-subtle">
        <Icon name="fork" class="text-2xs" />
        <span>
            {{ t(`chat.chatForkLine.forked`) }}
            <button
                v-if="source"
                type="button"
                :class="ui.textButton({ tone: `quiet`, dotted: true, inline: true })"
                @click="openSource"
            >
                {{ label }}
            </button>
            <span v-else class="italic">{{ t(`chat.chatForkLine.chatNoLongerHere`) }}</span>
            <span> · {{ files }}</span>
        </span>
    </div>
</template>
