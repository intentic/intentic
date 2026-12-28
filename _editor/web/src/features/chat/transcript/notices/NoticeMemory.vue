<script setup lang="ts">
import { Button, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import TurnBreakQuestion from "../../panel/TurnBreakQuestion.vue";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import ChatHeldStatus from "../held/ChatHeldStatus.vue";
import { isQueuedHold, memoryReading, useKeptTurn } from "../held/heldQueue";
import { memoryTip, sendAnywayTip } from "../../../../models/agent-status/memoryTip";
import MemoryRaise from "./MemoryRaise.vue";
import { useReopenPress } from "../held/heldPresses";

/* The row a turn the sandbox kept for memory leaves, drawn as one line whatever it says: the sandbox's figures are a hover card away. One whose words the queue holds draws nothing (isQueuedHold). */

const props = defineProps<{ message: ChatMessage }>();

const t = useT();
const { conversation } = usePaneView();
const { waiting: heldHere, send } = useKeptTurn(() => props.message);

const figures = computed(() => memoryTip(memoryReading(props.message.text)));
// On an account spent until a reopen still ahead, the kept turn is booked to run again then (a Continue booked for later),
// and Send anyway steps back to a quiet press, as on every held message (heldPresses.ts).
const reopen = useReopenPress(() => heldHere.value);
const atReopen = computed(() => reopen.bookContinue.value);
</script>

<template>
    <!-- Under the kept message, the same line a queued one gets: it was not sent, why, what happens next, and the press. -->
    <div v-if="heldHere" class="flex flex-col items-end gap-1 self-end">
        <ChatHeldStatus reason="memory" :detail="memoryReading(message.text)">
            <template #cause><MemoryRaise v-if="message.noticeAction === `sandboxMemory`" /></template>
            <TurnBreakQuestion ending="memory" :conversation-id="conversation.conversationId" inline />
            <Button tier="accent" v-if="atReopen !== undefined" size="small" thumb v-tooltip.top="reopen.hint.value" @click="atReopen()">
                <Icon name="clock" class="mr-1 text-2xs" />{{ reopen.label.value }}
            </Button>
            <Button size="small" thumb :tier="atReopen === undefined ? `accent` : `quiet`" v-tooltip.top="reopen.blockedHint.value ?? sendAnywayTip()" @click="send">{{
                t(`chat.chatHeld.sendAnyway`)
            }}</Button>
        </ChatHeldStatus>
        <p v-if="reopen.blockedLine.value" class="text-2xs text-muted" role="status">{{ reopen.blockedLine.value }}</p>
    </div>
    <!-- Settled: what happened, in the past tense, since the press it offered is gone with the hold. -->
    <div v-else-if="!isQueuedHold(message)" class="chat-meta flex w-full items-start gap-x-2 py-0.5 text-2xs text-subtle" v-tooltip.top="figures">
        <span class="chat-mark"><Icon name="info-circle" class="text-xs" /></span>
        <span class="min-w-0">{{ t(`chat.chatHeld.turnWasHeld`) }}</span>
    </div>
</template>
