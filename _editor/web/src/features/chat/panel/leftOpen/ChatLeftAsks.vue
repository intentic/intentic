<!-- What this chat's last turn asked of the reader, over the composer: each question with its answers beside it, sent together as one message. -->
<script lang="ts">
import { reactive } from "vue";

// Which conversations' questions the reader folded away, by the run that asked them, for this window's life.
const folded = reactive(new Set<string>());
</script>

<script setup lang="ts">
import type { LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { Button, growTextarea, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, useTemplateRef } from "vue";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { useAgents } from "../../../../models/fleet/useAgents";
import ChatDockRow from "../dock/ChatDockRow.vue";
import { answersMessage, forgetLeftAnswers, isAnswered, leftAnswer, type LeftAnswer, type LeftPick, picksOf, pickWord, setLeftAnswer } from "./leftAnswers";
import { useLeftOpen } from "./leftOpen";
import { useOfferedSend } from "./offeredSend";

// ANSWERED WHERE IT IS READ. A question the turn only wrote into its reply is no ask card: nothing holds the turn open for
// it, and answering meant scrolling back and typing "1. yes 2. you decide" against a list. One question is the line
// itself, a press sending its answer at once, with the composer right under it for anything longer. Several stand open, a
// field of their own words beside each one's presses, and go out as one message (leftAnswers.ts).

const emit = defineEmits<{ answered: [] }>();

const t = useT();
const { conversation } = usePaneView();
const { setAsideLeftOpen } = useAgents();
const { reachable } = useSandbox();
const { held, forYou: items } = useLeftOpen();
const { way, say: deliver, icon, hint } = useOfferedSend(() => items.value.length > 0);
const id = computed(() => conversation.value.conversationId);

const only = computed(() => (items.value.length === 1 ? items.value[0] : undefined));
// The likeliest answer last, at the end of the line, as every line's bright press is.
const pressesOf = (item: LeftOpenItem): readonly LeftPick[] => picksOf(item).toReversed();

const given = computed(() => items.value.map((item) => ({ item, answer: leftAnswer(id.value, item) })));
const answered = computed(() => given.value.filter(({ answer }) => isAnswered(answer)));

const foldKey = computed(() => `${id.value}:${held.value?.run ?? ``}`);
const open = computed(() => !folded.has(foldKey.value));
const toggle = (): void => {
    if (!folded.delete(foldKey.value)) {
        folded.add(foldKey.value);
    }
};

const setAside = (from: readonly LeftOpenItem[]): void => {
    if (held.value !== undefined) {
        const ids = from.map((item) => item.id);
        void setAsideLeftOpen(id.value, held.value, ids);
        forgetLeftAnswers(id.value, from);
    }
};

const say = (answers: readonly { readonly item: LeftOpenItem; readonly answer: LeftAnswer }[]): void => {
    const message = answersMessage(answers);
    // Off the record before the message goes: from the send on a turn streams here, and nothing is held (useLeftOpen).
    // Words only written into the message box have answered nothing yet, so the question stands until they are sent.
    if (way.value !== `draft`) {
        setAside(answers.filter(({ answer }) => isAnswered(answer)).map(({ item }) => item));
    }
    deliver(message);
    emit(`answered`);
};
const press = (item: LeftOpenItem, pick: LeftPick): void => say([{ item, answer: { pick, words: `` } }]);
const sendAll = (): void => {
    if (reachable.value && answered.value.length > 0) {
        say(given.value);
    }
};

// A pick pressed again is taken back.
const choose = (item: LeftOpenItem, { pick, words }: LeftAnswer, pressed: LeftPick): void =>
    setLeftAnswer(id.value, item, { pick: pick === pressed ? undefined : pressed, words });

const WORDS_MAX = 96;
// Words kept from before (the list unfolded again, a reload) stand in full from the start.
const vGrown = { mounted: (field: HTMLTextAreaElement): void => growTextarea(field, WORDS_MAX) };
const list = useTemplateRef<HTMLElement>(`list`);
const write = (item: LeftOpenItem, { pick }: LeftAnswer, event: Event): void => {
    const field = event.target as HTMLTextAreaElement;
    setLeftAnswer(id.value, item, { pick, words: field.value });
    growTextarea(field, WORDS_MAX);
};
// Enter answers this one and goes to the next still waiting; with none left it sends, as the composer's Enter does.
const enter = (event: KeyboardEvent): void => {
    if (event.shiftKey || event.isComposing) {
        return;
    }
    event.preventDefault();
    const next = given.value.findIndex(({ answer }) => !isAnswered(answer));
    if (next === -1) {
        sendAll();
    } else {
        list.value?.querySelectorAll(`textarea`)[next]?.focus();
    }
};
</script>

<template>
    <ChatDockRow v-if="only !== undefined" icon="comments" tone="ask" :title="only.text" prose role="status" data-left-asks>
        <template #actions>
            <Button size="small" thumb tier="quiet" :disabled="!reachable" @click="setAside([only])">{{ t(`chat.chatLeftOpen.setAside`) }}</Button>
            <Button
                v-for="(pick, index) in pressesOf(only)"
                :key="pick"
                size="small"
                thumb
                :tier="index === pressesOf(only).length - 1 ? `accent` : `boring`"
                :disabled="!reachable"
                v-tooltip.top="hint"
                @click="press(only, pick)"
            >
                <Icon v-if="icon && index === pressesOf(only).length - 1" :name="icon" class="mr-1 text-2xs" />{{ pickWord(pick) }}
            </Button>
        </template>
    </ChatDockRow>
    <ChatDockRow
        v-else-if="items.length > 1"
        icon="comments"
        tone="ask"
        :title="t(`agents.agentStatus.needsYou`)"
        :opens="open ? undefined : t(`chat.chatLeftOpen.show`)"
        role="status"
        data-left-asks
        @open="toggle"
    >
        <template #meta>{{ items.length }}</template>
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
        <!-- Long lists scroll in themselves, so the reply that asked stays in view above them. -->
        <ul v-if="open" ref="list" class="-mx-1 flex max-h-[min(40vh,22rem)] flex-col gap-3 overflow-y-auto px-1 py-0.5">
            <li v-for="{ item, answer } in given" :key="item.id" class="flex min-w-0 flex-col gap-1.5" data-left-asks-item>
                <p class="text-xs text-content">{{ item.text }}</p>
                <div class="flex min-w-0 flex-wrap items-start gap-1.5" role="group" :aria-label="item.text">
                    <button
                        v-for="pick in picksOf(item)"
                        :key="pick"
                        type="button"
                        :class="ui.chip({ on: answer.pick === pick })"
                        :aria-pressed="answer.pick === pick"
                        @click="choose(item, answer, pick)"
                    >
                        {{ pickWord(pick) }}
                    </button>
                    <textarea
                        v-grown
                        class="ui-field-box ui-field-sm min-w-44 flex-1 resize-none"
                        rows="1"
                        :value="answer.words"
                        :placeholder="t(`chat.chatLeftOpen.ownWords`)"
                        :aria-label="t(`chat.chatLeftOpen.ownWords`)"
                        @input="write(item, answer, $event)"
                        @keydown.enter="enter"
                    ></textarea>
                </div>
            </li>
        </ul>
        <template v-if="open" #foot>
            <Button v-if="answered.length === 0" size="small" thumb tier="quiet" :disabled="!reachable" @click="setAside(items)">{{ t(`chat.chatLeftOpen.setAsideAll`) }}</Button>
            <Button size="small" thumb tier="accent" :disabled="!reachable || answered.length === 0" v-tooltip.top="hint" @click="sendAll()">
                <Icon v-if="icon" :name="icon" class="mr-1 text-2xs" />{{
                    t(`chat.chatLeftOpen.send`, { count: Math.max(answered.length, 1) }, Math.max(answered.length, 1))
                }}
            </Button>
        </template>
    </ChatDockRow>
</template>
