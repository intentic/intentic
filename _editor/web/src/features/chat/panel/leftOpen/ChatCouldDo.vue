<!-- What this chat's last turn left or offered and nobody waits for, one quiet line of the dock: a press has the agent do it. -->
<script lang="ts">
import { reactive } from "vue";

// Which conversations' lists the reader opened, by the run that left them, for this window's life: switching tabs and
// back keeps one open, and the next turn's list starts folded again.
const opened = reactive(new Set<string>());
</script>

<script setup lang="ts">
import type { LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { Button, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { useAgents } from "../../../../models/fleet/useAgents";
import ChatDockRow from "../dock/ChatDockRow.vue";
import { doThese } from "./couldDo";
import { useLeftOpen } from "./leftOpen";
import { useOfferedSend } from "./offeredSend";

// AN OFFER, SO IT KEEPS ITS VOICE DOWN: no warm wash, no bright press, and the card it stands for is in Finished. Several
// fold to their count; drawn whole a list stood 220px over the composer, under the reply that had just said it.

const emit = defineEmits<{ asked: [] }>();

const t = useT();
const { conversation } = usePaneView();
const { setAsideLeftOpen } = useAgents();
const { reachable } = useSandbox();
const { agent, held, couldDo: items } = useLeftOpen();

// The press says what it does now: does it, books it for the spent account's reopen, or writes it into the message box.
const { say, doLabel, icon, hint } = useOfferedSend(() => items.value.length > 0);

const only = computed(() => (items.value.length === 1 ? items.value[0] : undefined));

const foldKey = computed(() => `${conversation.value.conversationId}:${held.value?.run ?? ``}`);
const open = computed(() => opened.has(foldKey.value));
const toggle = (): void => {
    if (!opened.delete(foldKey.value)) {
        opened.add(foldKey.value);
    }
};

// What is asked for stays on the record: the next closing says whether it was done.
const ask = (from: readonly LeftOpenItem[]): void => {
    say(doThese(conversation.value, from, agent.value, Date.now()));
    emit(`asked`);
};

const setAside = (from: readonly LeftOpenItem[]): void => {
    if (held.value !== undefined) {
        const ids = from.map((item) => item.id);
        void setAsideLeftOpen(conversation.value.conversationId, held.value, ids);
    }
};
</script>

<template>
    <ChatDockRow v-if="only !== undefined" icon="list-check" :kind="t(`chat.chatLeftOpen.couldAlso`)" :title="only.text" prose role="status" data-could-do>
        <template #actions>
            <Button size="small" thumb tier="quiet" :disabled="!reachable" @click="setAside([only])">{{ t(`chat.chatLeftOpen.setAside`) }}</Button>
            <Button size="small" thumb tier="boring" :disabled="!reachable" v-tooltip.top="hint" @click="ask([only])">
                <Icon v-if="icon" :name="icon" class="mr-1 text-2xs" />{{ doLabel(t(`chat.chatLeftOpen.doThis`)) }}
            </Button>
        </template>
    </ChatDockRow>
    <ChatDockRow
        v-else-if="items.length > 1"
        icon="list-check"
        :title="t(`agents.words.couldDo`, { count: items.length }, items.length)"
        :opens="open ? undefined : t(`chat.chatLeftOpen.show`)"
        role="status"
        data-could-do
        @open="toggle"
    >
        <template #tail>
            <button
                type="button"
                :class="ui.iconButton({ size: `sm` })"
                :aria-expanded="open"
                :aria-label="open ? t(`chat.chatLeftOpen.hide`) : t(`chat.chatLeftOpen.show`)"
                v-tooltip.top="open ? t(`chat.chatLeftOpen.hide`) : t(`chat.chatLeftOpen.show`)"
                @click="toggle"
            >
                <Icon :name="open ? `chevron-down` : `chevron-up`" class="text-2xs" />
            </button>
        </template>
        <template #actions>
            <Button size="small" thumb tier="quiet" :disabled="!reachable" @click="setAside(items)">{{ t(`chat.chatLeftOpen.setAsideAll`) }}</Button>
            <Button size="small" thumb tier="boring" :disabled="!reachable" v-tooltip.top="hint" @click="ask(items)">
                <Icon v-if="icon" :name="icon" class="mr-1 text-2xs" />{{ doLabel(t(`chat.chatLeftOpen.doThese`)) }}
            </Button>
        </template>
        <ul v-if="open" class="flex flex-col">
            <li v-for="item in items" :key="item.id" class="group/item relative flex min-w-0 items-start gap-(--chat-card-gap) py-0.5" data-could-do-item>
                <span class="min-w-0 flex-1 py-px text-content">{{ item.text }}</span>
                <!-- At rest the rows are words only, the whole width theirs; a row's presses show over its end, on the line's own
                     fill, under the pointer or the keyboard. On touch they stand beside the words, always shown. -->
                <span
                    class="flex shrink-0 items-center gap-3 self-start py-px transition-opacity pointer-fine:absolute pointer-fine:top-0.5 pointer-fine:right-0 pointer-fine:bg-[linear-gradient(to_right,transparent,var(--chat-dock-fill)_1.5rem)] pointer-fine:pl-8 pointer-fine:opacity-0 group-hover/item:opacity-100 group-focus-within/item:opacity-100"
                >
                    <button
                        type="button"
                        :class="ui.textButton({ tone: `quiet`, size: `xs`, flush: true }, `pointer-coarse:-my-2.5 pointer-coarse:py-2.5`)"
                        :disabled="!reachable"
                        @click="setAside([item])"
                    >
                        {{ t(`chat.chatLeftOpen.setAside`) }}
                    </button>
                    <button
                        type="button"
                        :class="ui.textButton({ tone: `quiet`, size: `xs`, flush: true }, `pointer-coarse:-my-2.5 pointer-coarse:py-2.5`)"
                        :disabled="!reachable"
                        v-tooltip.top="hint"
                        @click="ask([item])"
                    >
                        {{ doLabel(t(`chat.chatLeftOpen.doThis`)) }}
                    </button>
                </span>
            </li>
        </ul>
    </ChatDockRow>
</template>
