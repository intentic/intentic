<script setup lang="ts">
import type { S2sThreadMessage } from "@intentic/sandbox-contract/schemas/s2s";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { quoteLine } from "../../../models/messages/rich/messageMarkdown";

// THE MESSAGE ANOTHER ONE ANSWERS, in one line over it: who said it and how it began. A press brings the reader to it.
// The same line stands over the composer while an answer is being written (ChatComposer).

const props = defineProps<{ message: S2sThreadMessage; contactName: string }>();

const t = useT();
const who = computed(() => (props.message.direction === `out` ? t(`sandbox.messages.chat.you`) : props.contactName));
</script>

<template>
    <span class="flex min-w-0 items-baseline gap-1.5 text-2xs text-muted" data-quote>
        <Icon name="reply" class="shrink-0 text-subtle" />
        <span class="shrink-0 font-medium">{{ who }}</span>
        <span class="min-w-0 truncate text-subtle">{{ quoteLine(message) }}</span>
    </span>
</template>
