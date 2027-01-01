<script setup lang="ts">
import { MarkdownParts } from "@intentic/ui";
import type { RenderedMarkdown } from "@intentic/ui/markdown";

/* THE AGENT'S WORDS, on the chat and on a published page alike: markdown in the column's own type, its settled parts kept
   in the page while a live tail updates. What a live chat offers on them (the read-aloud press) is the slot's. */

defineProps<{ parts: RenderedMarkdown }>();
</script>

<template>
    <div class="group/reply relative w-full">
        <div data-message-text class="md-prose chat-markdown chat-surface-assistant w-full rounded-lg px-3.5 py-2.5">
            <MarkdownParts :parts="parts" />
        </div>
        <slot />
    </div>
</template>
