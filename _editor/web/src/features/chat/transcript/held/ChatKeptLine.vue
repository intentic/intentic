<!-- What the reader sent and no turn has yet, as a line of the dock, where there is no transcript over the composer to draw it in (the quick bar, Home's room). -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import ChatDockLine from "../../dock/ChatDockLine.vue";
import ChatFoot from "./ChatFoot.vue";
import { isKept } from "./heldQueue";

const t = useT();
const { foot } = usePaneView();
const kept = computed(() => foot.value.filter(isKept));
</script>

<template>
    <ChatDockLine v-if="kept.length > 0" seat="kept" :about="kept.map(({ key }) => key)" icon="clock" tone="quiet" :title="t(`chat.chatQueue.waiting`)">
        <ChatFoot compact />
    </ChatDockLine>
</template>
