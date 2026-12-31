<!-- What a new chat's message did not start on, of the several models it was sent to (severalStarts.ts): the first on the dock's line, with why and the way to the words it holds, the rest behind its count. -->
<script setup lang="ts">
import { Button, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useRouter } from "vue-router";
import { mobileChatPath } from "../../../../lib/routes/phoneScreens";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import { conversations, setActive } from "../../../../models/conversations/tabs/useChat-tabs";
import { startFace } from "../../models/several/startFaces";
import ChatDockDismiss from "../../dock/ChatDockDismiss.vue";
import ChatDockLine from "../../dock/ChatDockLine.vue";
import ChatDockList from "../../dock/ChatDockList.vue";
import { notStartedWhy } from "./startBeside";

const t = useT();
const { conversation } = usePaneView();
const { mobile } = useDevice();
const router = useRouter();

// While its chat is still open: closed, its words are where any closed chat's are.
const lines = computed(() =>
    conversation.value.startedBeside.value.flatMap((start) => {
        const why = conversations.value.includes(start) ? notStartedWhy(start) : undefined;
        return why === undefined ? [] : [{ start, why, said: t(`chat.several.notStarted`, { model: startFace(start, 0).model }) }];
    }),
);
const first = computed(() => lines.value[0]);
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
    <ChatDockLine
        v-if="first !== undefined"
        seat="starts"
        :about="lines.map(({ start }) => start.conversationId)"
        icon="exclamation-circle"
        tone="warning"
        :title="first.said"
        :count="lines.length"
        role="status"
        data-starts-note
    >
        <template #detail>{{ first.why }}</template>
        <template v-if="lines.length > 1" #tail>
            <ChatDockList :count="`+${lines.length - 1}`" :header="t(`chat.several.notStartedAll`)">
                <ul class="max-h-[50dvh] overflow-y-auto overscroll-contain pr-2 pb-2 pl-(--chat-card-inset)">
                    <li v-for="{ start, why, said } in lines" :key="start.conversationId" class="flex items-start gap-3 py-1.5">
                        <div class="min-w-0 flex-1">
                            <p class="text-xs text-content">{{ said }}</p>
                            <p class="text-muted">{{ why }}</p>
                        </div>
                        <Button size="small" thumb tier="quiet" class="-my-1 shrink-0" @click="open(start)">{{ t(`ui.action.open`) }}</Button>
                    </li>
                </ul>
            </ChatDockList>
        </template>
        <template #actions>
            <Button size="small" thumb tier="boring" @click="open(first.start)">{{ t(`ui.action.open`) }}</Button>
            <ChatDockDismiss :label="t(`ui.action.dismiss`)" @click="dismiss" />
        </template>
    </ChatDockLine>
</template>
