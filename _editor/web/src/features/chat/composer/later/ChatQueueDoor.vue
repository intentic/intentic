<!-- The one press on a message that waits: a person's words back into the box, to change and send again; anyone else's away. -->
<script setup lang="ts">
import type { QueuedMessage } from "@intentic/sandbox-contract/schemas/agent";
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { editable } from "./queuedWords";

// A glyph, as every press on what goes on without the reader is (LeftRunningPresses); the hover says which of the two it is.
const { message } = defineProps<{ message: QueuedMessage }>();

const t = useT();
const edits = computed(() => editable(message));
</script>

<template>
    <button
        type="button"
        :class="ui.iconButton({ size: `sm` })"
        v-tooltip.top="edits ? { title: t(`chat.chatQueue.edit`), note: t(`chat.chatQueue.editNote`) } : t(`chat.chatQueue.remove`)"
        :aria-label="edits ? t(`chat.chatQueue.editLabel`) : t(`chat.chatQueue.removeLabel`)"
    >
        <Icon :name="edits ? `pencil` : `times`" class="text-2xs" />
    </button>
</template>
