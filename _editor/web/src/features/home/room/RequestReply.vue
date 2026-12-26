<!-- What the assistant last said of a request, as its chat draws it: the same words, links and pictures. -->
<script setup lang="ts">
import { MarkdownParts } from "@intentic/ui";
import { useMarkdown } from "../../../lib/markdown/useMarkdown";
import { usePaneView } from "../../../models/conversations/panel/useChat-view";
import { prosePicture } from "../../../models/workspace/home/thumbnails";
import { useShieldedMarks } from "../../chat/panel/privacy/useShieldedWords";
import { pressProse } from "../../chat/transcript/prosePress";

const { words, live } = defineProps<{ words: string; live: boolean }>();

const { conversation } = usePaneView();
const body = useMarkdown(
    () => words,
    () => live,
    () => conversation.value.scope.value,
    prosePicture,
);
const shielded = useShieldedMarks(body, () => !live);
</script>

<template>
    <div class="md-prose chat-markdown" @click="pressProse($event, conversation.conversationId)" @mouseover="shielded.onHover">
        <MarkdownParts :parts="shielded.shown.value" />
    </div>
</template>
