<!-- What only a reader of another sandbox's words needs, on the quiet line under them: its address, whom it acted for, the files it left, and the way to that contact on the Contacts page while it is one. -->
<script setup lang="ts">
import type { TranscriptAgentWords } from "@intentic/sandbox-contract/events/transcript";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useChatSurface } from "../../../../../models/conversations/tools/chatToolSurface";

const { words } = defineProps<{ words: TranscriptAgentWords }>();

const t = useT();
const surface = useChatSurface();
const senderOf = surface.useWordsSender?.();
const route = computed(() => senderOf?.(words)?.route);
// A modified click opens the page in a tab of its own; a plain one is routed. Already answered where a popped-out window
// routes every link to the app's own window first.
const openContact = (event: MouseEvent): void => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || route.value === undefined || surface.navigate === undefined) {
        return;
    }
    event.preventDefault();
    surface.navigate(route.value);
};
</script>

<template>
    <span v-if="words.sandbox?.address" class="chat-arrival-part min-w-0 truncate text-subtle">{{ words.sandbox.address }}</span>
    <span v-if="words.sandbox?.person" class="chat-arrival-part text-subtle">{{ t(`chat.noticeArrival.actsFor`, { person: words.sandbox.person }) }}</span>
    <span v-if="words.sandbox?.files" class="chat-arrival-part text-subtle">{{ t(`chat.noticeArrival.files`, { count: words.sandbox.files }, words.sandbox.files) }}</span>
    <a v-if="route" :href="route" class="chat-arrival-part chat-arrival-link inline-flex items-center gap-1" data-notice-open-contact @click="openContact">
        {{ t(`chat.noticeArrival.openContacts`) }}<Icon name="arrow-up-right" class="text-3xs" aria-hidden="true" />
    </a>
</template>
