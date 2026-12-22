<!-- The face of the sandbox words came from, the one it wears as a contact and in the directory (sandboxFace.ts): on an arrival's mark, where another agent's words wear a glyph. -->
<script setup lang="ts">
import type { TranscriptAgentWords } from "@intentic/sandbox-contract/events/transcript";
import { Avatar } from "@intentic/ui";
import { computed } from "vue";
import { sandboxAvatar } from "../../../../../models/messages/sandboxFace";
import { senderContact } from "../../../../../models/messages/senderContact";
import { useContacts } from "../../../../../models/messages/useMessages";

const { words } = defineProps<{ words: TranscriptAgentWords }>();

const { contacts } = useContacts();
const face = computed(() => sandboxAvatar(senderContact(contacts.value, words)?.fingerprint, words.from));
</script>

<template>
    <Avatar :size="16" :name="words.title ?? words.from" v-bind="face" data-notice-sandbox-face />
</template>
