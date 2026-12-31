<!-- One chat pane's dock over its composer: every line it may have, of which one stands and the rest are icons on it (dockSeats.ts). -->
<script setup lang="ts">
import ChatLeftRunning from "../jobs/ChatLeftRunning.vue";
import ChatLeftOpen from "../leftOpen/ChatLeftOpen.vue";
import ChatWaitingBar from "../pane/ChatWaitingBar.vue";
import ChatDock from "../../dock/ChatDock.vue";
import { provideNeedsYou } from "../needsYou/needsYou";
import ChatPaneLines from "./ChatPaneLines.vue";

// Which line stands is not decided here, nor by the order these are written in: each has a seat, and the seats have an
// order (dockSeats.ts). What to do with what the chat did (ChatPaneLines); what the turn left running; what the last turn
// asked and offered as it closed (ChatLeftOpen); and what the agent waits on the reader for (ChatWaitingBar), in a subagent's
// chat too, since a permission there is the reader's. Those two are one list, and one of them stands (needsYou.ts). What only
// the pane knows (the turn that stopped, the composer's edit, its queue, what keeps it from sending) it hands in, in the slot.
// The scratch pad's one-line bar (`quick`) has room for few of them.

// Home's room lists what is at work itself (`lists`), so the line saying what the turn left running would say it twice.
// `joined`: the message box stands right under it (ChatDock).
const props = defineProps<{ quick: boolean; canDrive: boolean; lists?: boolean; joined?: boolean }>();
// The plan's two answers, done by the composer (composerSend), whose box holds the notes either one may carry; and a line
// here having sent a message of its own, for the pane to follow the turn it starts.
const emit = defineEmits<{ approve: []; keepPlanning: []; sent: [] }>();
const needs = provideNeedsYou(
    () => !props.quick && props.canDrive,
    () => emit(`sent`),
);
</script>

<template>
    <ChatDock :joined="joined">
        <ChatPaneLines />
        <slot />
        <ChatLeftRunning v-if="!quick && !lists" />
        <ChatLeftOpen :needs="needs" />
        <ChatWaitingBar v-if="!quick" :can-drive="canDrive" @approve="emit(`approve`)" @keep-planning="emit(`keepPlanning`)" />
    </ChatDock>
</template>
