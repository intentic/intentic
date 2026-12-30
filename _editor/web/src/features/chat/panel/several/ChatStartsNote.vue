<!-- What a new chat's message did not start on, of the several models it was sent to (severalStarts.ts): a line each, with why, and the way to the words it holds. -->
<script setup lang="ts">
import { Button, ui, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useRouter } from "vue-router";
import { mobileChatPath } from "../../../../lib/routes/phoneScreens";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import { conversations, setActive } from "../../../../models/conversations/tabs/useChat-tabs";
import { startFace } from "../../models/several/startFaces";
import { notStartedWhy } from "./startBeside";

const t = useT();
const { conversation } = usePaneView();
const { mobile } = useDevice();
const router = useRouter();

// While its chat is still open: closed, its words are where any closed chat's are.
const lines = computed(() =>
    conversation.value.startedBeside.value.flatMap((start) => {
        const why = conversations.value.includes(start) ? notStartedWhy(start) : undefined;
        return why === undefined ? [] : [{ start, why, face: startFace(start, 0) }];
    }),
);
const open = ({ conversationId }: Conversation): void => {
    setActive(conversationId);
    // A phone's chat is a page of its own.
    if (mobile.value) {
        void router.push(mobileChatPath(conversationId));
    }
};
const dismiss = (): void => {
    const gone = new Set<Conversation>(lines.value.map((line) => line.start));
    conversation.value.startedBeside.value = conversation.value.startedBeside.value.filter((start) => !gone.has(start));
};
</script>

<template>
    <div v-if="lines.length > 0" class="flex items-start gap-2 rounded-xl border border-line bg-card px-3 py-2 text-2xs text-muted shadow-sm" role="status" data-starts-note>
        <ul class="flex min-w-0 flex-1 flex-col gap-1">
            <li v-for="{ start, why, face } in lines" :key="start.conversationId" class="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span class="min-w-[12rem] flex-1">
                    <span class="text-warning">{{ t(`chat.several.notStarted`, { model: face.model }) }}</span>
                    {{ why }}
                </span>
                <Button size="small" thumb tier="quiet" class="shrink-0" @click="open(start)">{{ t(`ui.action.open`) }}</Button>
            </li>
        </ul>
        <button type="button" :class="ui.iconButton({ size: `sm`, tone: `subtle` })" :aria-label="t(`ui.action.dismiss`)" @click="dismiss">
            <Icon name="times" class="text-2xs" />
        </button>
    </div>
</template>
