<!-- The models one new chat's message starts on (severalStarts.ts), a chip each: over the words in the composer, and in the picker, whose footer sets up the lit one. -->
<script setup lang="ts">
import { type TooltipValue, ui } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import { dropStart } from "../../../../models/conversations/session/picks/severalStarts";
import ProviderLogo from "../../../../parts/providers/ProviderLogo.vue";
import { type StartFace, startFaces } from "./startFaces";

const { conversation, at } = defineProps<{
    conversation: Conversation;
    /** The start whose settings are on screen, lit; none where a press opens them. */
    at?: Conversation;
}>();
const emit = defineEmits<{ open: [Conversation] }>();
const t = useT();

const now = useNow(true, 30_000);
const faces = computed(() => startFaces(conversation, now.value));
const hintOf = (face: StartFace): TooltipValue => {
    if (face.waits !== undefined) {
        return { title: t(`chat.composerIntent.hintScheduled`), rows: [{ label: t(`chat.composerIntent.sendsAt`), value: face.waits }] };
    }
    return face.blocked === undefined ? undefined : { title: face.blocked, tone: `warning` };
};
</script>

<template>
    <div class="flex flex-wrap items-center gap-1.5" role="group" :aria-label="t(`chat.several.starts`, { count: faces.length })" data-starts>
        <span v-for="face in faces" :key="face.start.conversationId" :class="ui.chip({ on: face.start === at, trail: true })" data-start>
            <button
                type="button"
                class="flex min-w-0 cursor-pointer items-center gap-1.5"
                :aria-pressed="at === undefined ? undefined : face.start === at"
                :aria-label="t(`chat.several.settings`, { model: face.model })"
                v-tooltip.top="hintOf(face)"
                @click="emit(`open`, face.start)"
            >
                <ProviderLogo :provider="face.provider" class="shrink-0 text-2xs" />
                <span class="max-w-40 truncate">{{ face.model }}</span>
                <span v-if="face.effort !== undefined" class="shrink-0 text-subtle">{{ face.effort }}</span>
                <Icon v-if="face.waits !== undefined" name="clock" class="shrink-0 text-2xs text-warning" aria-hidden="true" />
                <Icon v-else-if="face.blocked !== undefined" name="exclamation-triangle" class="shrink-0 text-2xs text-warning" aria-hidden="true" />
            </button>
            <button
                v-if="faces.length > 1"
                type="button"
                :class="ui.iconButton({ size: `xs`, round: true })"
                :aria-label="t(`chat.several.drop`, { model: face.model })"
                @click="dropStart(conversation, face.start)"
            >
                <Icon name="times" class="text-3xs" />
            </button>
        </span>
    </div>
</template>
