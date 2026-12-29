<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import type { OutboxEntry } from "../../../../models/conversations/session/sendOutbox";
import ChatHeldBubble from "./ChatHeldBubble.vue";

/* Words the sandbox has not taken yet (sendOutbox.ts), over what a person can do about it: send them now rather than on the next try, or take them back into the composer. */

const { entry } = defineProps<{ entry: OutboxEntry }>();

const t = useT();
const { conversation } = usePaneView();

const message = computed(() => ({ text: entry.text, attachments: entry.attachments.map((file) => file.path), queuedAt: entry.sentAt }));
const sendNow = (): void => {
    void conversation.value.turn.outbox.flush({ afresh: true });
};
const cancel = (): void => conversation.value.turn.outbox.cancel(entry.messageId);
</script>

<template>
    <ChatHeldBubble :message="message" />
    <div
        v-tooltip.left="{ title: t(`chat.chatMessageView.waitingToSend`), note: t(`chat.chatMessageView.waitingToSendHint`) }"
        class="flex items-center gap-2 text-2xs text-subtle"
        data-testid="chat-unsent"
    >
        <Icon name="clock" class="text-2xs" />
        <span>{{ t(`chat.chatMessageView.waitingToSend`) }}</span>
        <button type="button" class="touch-target cursor-pointer text-content hover:underline" @click="sendNow">
            {{ t(`chat.chatMessageView.sendNow`) }}
        </button>
        <button type="button" class="touch-target cursor-pointer hover:text-content hover:underline" @click="cancel">
            {{ t(`chat.chatMessageView.cancelSend`) }}
        </button>
    </div>
</template>
