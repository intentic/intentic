<!-- WHERE A NEW TOPIC BEGINS (transcript.ts `topicsOf`), drawn over the message that opened it: everything above is faded
     (`.chat-past`), kept to read and no longer known to the agent. The line of a topic since left names it a new topic and
     fades with the rest. Its Context glyph reads out what the topic's session was given, as a fresh start's does
     (NoticeFreshStart); a reader of plain words is not shown it. -->
<script setup lang="ts">
import { Divider } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useAudience } from "../../../app/useAudience";
import type { ChatMessage } from "../../../models/conversations/transcript/transcript";
import ChatSystemPrompt from "./prompt/ChatSystemPrompt.vue";

const { mark, past } = defineProps<{
    conversationId: string;
    // The row that marks the topic, which holds the notes its session opened with.
    mark: ChatMessage;
    past: boolean;
}>();

const t = useT();
const { maker } = useAudience();
</script>

<template>
    <Divider class="pt-3" :tone="past ? `line` : `accent`" data-topic-line>
        <span class="flex shrink-0 items-center gap-0.5">
            {{ past ? t(`chat.sessionMemory.newTopic`) : t(`chat.chatTopicLine.pastAbove`) }}
            <ChatSystemPrompt v-if="mark.notes?.length && !maker" :conversation-id="conversationId" :notes="mark.notes" fresh />
        </span>
    </Divider>
</template>
