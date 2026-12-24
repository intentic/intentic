<!-- One chat pane's dock over its composer, in its order: what the work needs next, what more it could do, the turn's way on (the slot), what it left running, and what it asks of the reader. -->
<script setup lang="ts">
import ChatLeftRunning from "../jobs/ChatLeftRunning.vue";
import ChatCouldDo from "../leftOpen/ChatCouldDo.vue";
import ChatLeftAsks from "../leftOpen/ChatLeftAsks.vue";
import ChatWaitingBar from "../pane/ChatWaitingBar.vue";
import ChatDock from "./ChatDock.vue";
import ChatPaneLines from "./ChatPaneLines.vue";

// THE ORDER IS THE POINT: what to do with what the chat did first (ChatPaneLines); then the turn that stopped and the way
// on or out of it, which the pane hands in since only it knows the turn (the slot); what the turn left running; and last,
// against the composer whose words a plan's answers carry, what is asked of the reader: what the last turn asked as it
// closed (ChatLeftAsks), and what the agent waits on them for (ChatWaitingBar), in a subagent's chat too, since a
// permission there is the reader's. The scratch pad's one-line bar (`quick`) has room for the first alone.

defineProps<{ quick: boolean; canDrive: boolean }>();
// The plan's two answers, done by the composer (composerSend), whose box holds the notes either one may carry; and a line
// here having sent a message of its own, for the pane to follow the turn it starts.
const emit = defineEmits<{ approve: []; keepPlanning: []; sent: [] }>();
</script>

<template>
    <ChatDock>
        <ChatPaneLines />
        <ChatCouldDo v-if="!quick && canDrive" @asked="emit(`sent`)" />
        <slot />
        <ChatLeftRunning v-if="!quick" />
        <ChatLeftAsks v-if="!quick && canDrive" @answered="emit(`sent`)" />
        <ChatWaitingBar v-if="!quick" :can-drive="canDrive" @approve="emit(`approve`)" @keep-planning="emit(`keepPlanning`)" />
    </ChatDock>
</template>
