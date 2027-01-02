<!-- Marks a message the user wrote in the agent's voice (composer "as agent"); the agent itself never sees this flag. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";

// On a page whose reader is not the one who wrote it, `words` says who did.
const { words } = defineProps<{ words?: string | undefined }>();
const t = useT();
</script>

<template>
    <p class="chat-meta flex items-start gap-2 text-2xs text-subtle" v-tooltip.top="{ title: t(`chat.chatMessageView.agentsVoice`), note: t(`chat.chatMessageView.readAsItsOwn`) }">
        <span class="chat-mark"><Icon name="pencil" class="text-2xs" /></span>{{ words ?? t(`chat.chatMessageView.placedBy`) }}
    </p>
</template>
