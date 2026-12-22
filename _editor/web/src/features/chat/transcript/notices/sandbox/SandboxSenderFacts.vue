<!-- What only a reader of another sandbox's words needs, on the quiet line under them: its address, whom it acted for, the files it left, and the way to that contact on the Messages page while it is one. -->
<script setup lang="ts">
import type { TranscriptAgentWords } from "@intentic/sandbox-contract/events/transcript";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { senderContact } from "../../../../../models/messages/senderContact";
import { useContacts } from "../../../../../models/messages/useMessages";
import { messagesPath } from "../../../../../models/sandbox/sandboxNav";

const { words } = defineProps<{ words: TranscriptAgentWords }>();

const t = useT();
const { contacts } = useContacts();
const contact = computed(() => senderContact(contacts.value, words));
</script>

<template>
    <span v-if="words.sandbox?.address" class="chat-arrival-part min-w-0 truncate text-subtle">{{ words.sandbox.address }}</span>
    <span v-if="words.sandbox?.person" class="chat-arrival-part text-subtle">{{ t(`chat.noticeArrival.actsFor`, { person: words.sandbox.person }) }}</span>
    <span v-if="words.sandbox?.files" class="chat-arrival-part text-subtle">{{ t(`chat.noticeArrival.files`, { count: words.sandbox.files }, words.sandbox.files) }}</span>
    <RouterLink
        v-if="contact"
        :to="messagesPath(contact.id)"
        class="chat-arrival-part chat-arrival-link inline-flex items-center gap-1"
        data-notice-open-contact
    >
        {{ t(`chat.noticeArrival.openMessages`) }}<Icon name="arrow-up-right" class="text-3xs" aria-hidden="true" />
    </RouterLink>
</template>
