<!-- What this chat's last turn said it left undone, a line of the dock over its composer: each item, carried on or set aside. -->
<script setup lang="ts">
import type { LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { Button, type IconName, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { focusComposer } from "../../../../models/conversations/tabs/useChat-tabs";
import { useAgents } from "../../../../models/fleet/useAgents";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { useSandboxScope } from "../../../../client/sandbox/scope/useSandboxScope";
import ChatDockRow from "../dock/ChatDockRow.vue";

// A CLOSING'S "STILL OPEN" PART, KEPT WHERE THE NEXT MESSAGE IS WRITTEN. The sandbox reads it off the turn's own reply
// and sorts it (the daemon's conversations/left-open/), so it stays here after the reply has scrolled away, and the
// card stays out of Finished, until each item is carried on or set aside. Carrying one on puts it in the composer
// rather than sending it: the reader's own words go with it, and the send keeps every rule a send has.

const t = useT();
const { conversation, streaming, draft } = usePaneView();
const { agentById, setAsideLeftOpen } = useAgents();
const { reachable } = useSandbox();
const scope = useSandboxScope();

const agent = computed(() => agentById(conversation.value.conversationId));
const leftOpen = computed(() => (streaming.value ? undefined : agent.value?.leftOpen));

const GLYPH = { work: `wrench`, owner: `approvals`, rollout: `upload` } as const satisfies Record<NonNullable<LeftOpenItem[`kind`]>, IconName>;
const glyphOf = (item: LeftOpenItem): IconName => (item.kind === undefined ? `circle` : GLYPH[item.kind]);

const carryOn = (items: readonly LeftOpenItem[]): void => {
    const listed = items.length === 1 ? (items[0]?.text ?? ``) : items.map((item) => `- ${item.text}`).join(`\n`);
    draft.value = draft.value.trim() === `` ? t(`chat.chatLeftOpen.carryOnWith`, { items: listed }) : `${draft.value}\n\n${listed}`;
    focusComposer();
};

const setAside = (items?: readonly LeftOpenItem[]): void => {
    const held = leftOpen.value;
    if (held !== undefined) {
        void setAsideLeftOpen(conversation.value.conversationId, held, items?.map((item) => item.id), scope.at());
    }
};
</script>

<template>
    <ChatDockRow v-if="leftOpen !== undefined" icon="list-check" tone="ask" :title="t(`chat.chatLeftOpen.title`)" role="status">
        <template #meta>{{ leftOpen.items.length }}</template>
        <template #actions>
            <Button size="small" thumb tier="boring" :disabled="!reachable" @click="setAside()">{{ t(`chat.chatLeftOpen.setAsideAll`) }}</Button>
            <Button size="small" thumb tier="accent" @click="carryOn(leftOpen.items)">{{ t(`chat.chatLeftOpen.carryOnAll`) }}</Button>
        </template>
        <div v-for="item in leftOpen.items" :key="item.id" class="flex min-w-0 items-start gap-(--chat-card-gap) border-t border-line py-1.5 first:border-t-0 first:pt-0 last:pb-0">
            <span class="flex h-4 w-(--chat-card-mark) shrink-0 items-center justify-center" aria-hidden="true">
                <Icon :name="glyphOf(item)" class="text-xs text-subtle" />
            </span>
            <span class="min-w-0 flex-1 text-content">{{ item.text }}</span>
            <!-- One item is the line's own presses; several get one pair each. -->
            <div v-if="leftOpen.items.length > 1" class="flex shrink-0 items-center gap-3 self-center">
                <button type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` })" :disabled="!reachable" @click="setAside([item])">
                    {{ t(`chat.chatLeftOpen.setAside`) }}
                </button>
                <button type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` })" @click="carryOn([item])">
                    {{ t(`chat.chatLeftOpen.carryOn`) }}
                </button>
            </div>
        </div>
    </ChatDockRow>
</template>
