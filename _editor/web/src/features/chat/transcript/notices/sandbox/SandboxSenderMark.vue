<!-- The face of the sandbox words came from, the one it wears as a contact and in the directory (sandboxFace.ts): on an arrival's mark, where another agent's words wear a glyph. -->
<script setup lang="ts">
import type { TranscriptAgentWords } from "@intentic/sandbox-contract/events/transcript";
import { Avatar } from "@intentic/ui";
import { computed } from "vue";
import { sandboxAvatar } from "../../../../../models/contacts/sandboxFace";
import { useChatSurface } from "../../../../../models/conversations/tools/chatToolSurface";

const { words } = defineProps<{ words: TranscriptAgentWords }>();

const senderOf = useChatSurface().useWordsSender?.();
const face = computed(() => sandboxAvatar(senderOf?.(words)?.fingerprint, words.from));
</script>

<template>
    <Avatar :size="16" :name="words.title ?? words.from" v-bind="face" data-notice-sandbox-face />
</template>
