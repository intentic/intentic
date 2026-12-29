<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { computerAgents } from "../../../../client/sandbox/useDaemonRoutes";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import type { SentWords } from "../../../../models/conversations/session/waiting/wordsInFlight";
import ChatHeldBubble from "./ChatHeldBubble.vue";

/* Words sent that nothing else on screen shows yet (wordsInFlight.ts), over the one line that says they are on their way. */

const { words } = defineProps<{ words: SentWords }>();

// Past this the line says the sandbox is slow to answer, rather than only that the words are going.
const SLOW_MS = 5_000;

const t = useT();
const { streaming, steerable } = usePaneView();
const now = useNow();

const message = computed(() => ({ text: words.text, attachments: [...words.attachments], queuedAt: words.sentAt }));
// For an agent on this computer itself that takes nothing into a running turn, words sent meanwhile are not on their way
// anywhere: they wait, and go out as the next turn (local/agents/). Said as that from the first frame, never as a sandbox
// being slow to take them.
const waits = computed(() => computerAgents.value && streaming.value && !steerable.value);
const line = computed(() => {
    if (waits.value) {
        return t(`chat.computer.waitsForTurn`);
    }
    return now.value - words.sentAt >= SLOW_MS ? t(`chat.chatSending.stillSending`) : t(`chat.chatSending.sending`);
});
</script>

<template>
    <ChatHeldBubble :message="message" />
    <span class="flex items-center gap-1.5 text-2xs text-subtle" role="status" data-testid="chat-sending">
        <Icon :name="waits ? `clock` : `spinner`" :spin="!waits" class="text-2xs" />
        <span>{{ line }}</span>
    </span>
</template>
