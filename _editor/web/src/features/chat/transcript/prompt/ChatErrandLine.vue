<script setup lang="ts">
import { Markdown } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { type Errand, errandBody, errandLine } from "../../../../models/conversations/run/errands";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import ChatAsideLane from "../asides/ChatAsideLane.vue";

/* AN ERRAND: a prompt the app sent on the user's behalf (errands.ts). One quiet line on the mark's own bar, worded as the
   trailer a FOLDED errand leaves on the prompt above it, so a turn nobody typed reads the same whichever way it landed,
   with the words it actually sent out under the mark. The slot holds what a live chat can open about it. */

const { errand, message } = defineProps<{ errand: Errand; message: ChatMessage }>();
const t = useT();
const says = computed(() => errandLine(errand, message));
</script>

<template>
    <ChatAsideLane :icon="errand.icon" :label="errand.label" :tip="t(`chat.chatMessageView.showPrompt`)">
        <span class="chat-mark-caption min-w-0 truncate text-2xs text-subtle">↳ {{ says.label }} · {{ says.detail }}</span>
        <slot />
        <template #material>
            <!-- The prompt whole, as the markdown it is. Uncapped: the lane's material around it is the scroll box, and the
                 only one (`.chat-sent-prose`). -->
            <Markdown :source="errandBody(message)" class="chat-inset chat-markdown chat-markdown-compact chat-sent-prose px-3 py-2" />
        </template>
    </ChatAsideLane>
</template>
