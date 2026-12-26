<!-- What this chat's last reply left for the reader, one line of the dock: what it asked, what it offers besides, each answered where it is read, and one message for all of it. -->
<script setup lang="ts">
import type { LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, useTemplateRef } from "vue";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { useAgents } from "../../../../models/fleet/useAgents";
import { freshOffered } from "../../composer/fresh/composerFresh";
import { kindWord } from "../asks/askWords";
import ChatDockRow from "../dock/ChatDockRow.vue";
import { useDockFold } from "../dock/dockFold";
import { answersMessage, forgetLeftAnswers, type GivenAnswer, isAnswered, isOffer, isSkipped, leftAnswer, leftKind, type LeftPick, picksOf, pickWord, skipOf } from "./leftAnswers";
import { useLeftOpen } from "./leftOpen";
import LeftOpenRow from "./LeftOpenRow.vue";
import { useOfferedSend } from "./offeredSend";

// ANSWERED WHERE IT IS READ. A question the turn only wrote into its reply is no ask card: nothing holds the turn open for
// it, and answering meant scrolling back and typing "1. yes 2. you decide" against a list. One thing is the line itself, a
// press answering it at once, with the composer right under it for anything longer. Several are a list in which a press
// only chooses (LeftOpenRow), and go out together (leftAnswers.ts).
//
// ITS VOICE IS WHAT IT ASKS FOR. With a question in it the line is warm and open; with offers alone it is a quiet line
// folded to the first of them, since nobody has to answer, and a list drawn whole stood 220px over the composer, under the
// reply that had just said it. What the reply offers beside a question folds the same way under it: drawn whole, seven
// offers under one question read as eight things waiting on the reader (2026-12-25).

const emit = defineEmits<{ answered: [] }>();

const t = useT();
const { conversation } = usePaneView();
const { setAsideLeftOpen } = useAgents();
const { reachable } = useSandbox();
const { agent, held, forYou, couldDo } = useLeftOpen();
const id = computed(() => conversation.value.conversationId);

const items = computed(() => [...forYou.value, ...couldDo.value]);
const only = computed(() => (items.value.length === 1 ? items.value[0] : undefined));
const asks = computed(() => forYou.value.length > 0);
const sections = computed(() => [forYou.value, couldDo.value].filter((section) => section.length > 0));

const { way, say, sendLabel, doLabel, icon, hint } = useOfferedSend(() => items.value.length > 0);
const foldKey = computed(() => `left-open/${id.value}:${held.value?.run ?? ``}`);
const { open, fold, toggle } = useDockFold(() => foldKey.value, () => asks.value);

const given = computed(() => items.value.map((item): GivenAnswer => ({ item, answer: leftAnswer(id.value, item) })));
const answered = computed(() => given.value.filter(({ answer }) => isAnswered(answer)));
// Out from the start only where one of them is answered already (a reload, a tab switched back to).
const { open: offersOpen, toggle: toggleOffers } = useDockFold(() => `${foldKey.value}/offers`, () => answered.value.some(({ item }) => isOffer(item)));
const onlySkips = computed(() => answered.value.length > 0 && answered.value.every(isSkipped));

// Off the record with the answer it got, which the sandbox keeps: the next reply goes on mentioning what was turned down,
// and read without it that was asked again.
const setAside = (from: readonly GivenAnswer[]): void => {
    if (held.value !== undefined && from.length > 0) {
        void setAsideLeftOpen(id.value, held.value, new Map(from.map(({ item, answer }) => [item.id, answer])));
        forgetLeftAnswers(id.value, from.map(({ item }) => item));
    }
};
const skip = (from: readonly LeftOpenItem[]): void => setAside(from.map(skipOf));

// What a send takes off the record, before the message goes: from then on a turn streams here, and nothing is held
// (useLeftOpen). An offer taken up stays on it, since the next closing says whether it was done, and so does a question
// whose answer is only written into the message box, until that is sent.
const settles = (one: GivenAnswer): boolean => (isOffer(one.item) ? isSkipped(one) : way.value !== `draft`);

const send = (from: readonly GivenAnswer[]): void => {
    const message = answersMessage(from);
    const sent = from.filter(({ answer }) => isAnswered(answer));
    // Offers alone need little of what the last turn read, so where the chat has grown large the next one starts fresh, as
    // the composer's own switch would have it. An answer is to a question that session asked.
    const fresh = !asks.value && freshOffered(agent.value, Date.now());
    const written = way.value === `draft`;
    setAside(sent.filter(settles));
    if (message === undefined) {
        return;
    }
    if (!written) {
        forgetLeftAnswers(id.value, sent.map(({ item }) => item));
    }
    if (fresh) {
        conversation.value.startFresh.value = true;
    }
    say(message);
    emit(`answered`);
};
const picked = (from: readonly LeftOpenItem[], pick: LeftPick): void => send(from.map((item) => ({ item, answer: { pick, words: `` } })));
const sendAll = (): void => {
    if (reachable.value && answered.value.length > 0) {
        send(given.value);
    }
};

// The presses of a line that is one thing, the likeliest last, at the end of the line, as every line's bright press is.
// Turning it down is the line's quiet press, whatever it is.
const presses = computed(() => (only.value === undefined ? [] : picksOf(only.value).filter((pick) => pick !== `skip`).toReversed()));
const isLast = (pick: LeftPick): boolean => pick === presses.value.at(-1);
const pressLabel = (pick: LeftPick): string => (pick === `do` ? doLabel(pickWord(pick)) : pickWord(pick));

// What the list's one press does now: takes every offer while nothing is picked, else sends what is.
const takesAll = computed(() => !asks.value && answered.value.length === 0);
const sendWords = computed(() => {
    if (takesAll.value) {
        return doLabel(t(`chat.chatLeftOpen.doAll`));
    }
    const count = Math.max(answered.value.length, 1);
    return onlySkips.value ? t(`chat.chatLeftOpen.skipCount`, { count }) : sendLabel(t(`chat.chatLeftOpen.send`, { count }, count));
});

// Enter answers this one and goes to the next question still waiting; with none left it sends, as the composer's Enter
// does. An offer never holds it up.
const list = useTemplateRef<HTMLElement>(`list`);
const next = (): void => {
    const at = given.value.findIndex(({ item, answer }) => !isOffer(item) && !isAnswered(answer));
    if (at === -1) {
        sendAll();
        return;
    }
    const row = list.value?.querySelectorAll(`[data-left-open-item]`)[at];
    row?.querySelector<HTMLElement>(`textarea, button`)?.focus();
};

const icons = computed(() => (asks.value ? ({ icon: `comments`, tone: `ask` } as const) : ({ icon: `list-check`, tone: `quiet` } as const)));
const oneKind = (item: LeftOpenItem): string => {
    const kind = leftKind(item);
    return kind === `offer` ? t(`chat.chatLeftOpen.couldAlso`) : kindWord(kind === `errand` ? `other` : `question`, t);
};
const several = computed(() => (asks.value ? t(`agents.agentStatus.needsYou`) : t(`chat.chatLeftOpen.couldAlso`)));
</script>

<template>
    <ChatDockRow v-if="only !== undefined" v-bind="icons" :kind="oneKind(only)" :title="only.text" prose role="status" data-left-open>
        <template #actions>
            <Button size="small" thumb tier="quiet" :disabled="!reachable" @click="skip([only])">{{ t(`chat.chatLeftOpen.skip`) }}</Button>
            <Button
                v-for="pick in presses"
                :key="pick"
                size="small"
                thumb
                :tier="asks && isLast(pick) ? `accent` : `boring`"
                :disabled="!reachable"
                v-tooltip.top="hint"
                @click="picked([only], pick)"
            >
                <Icon v-if="icon && isLast(pick)" :name="icon" class="mr-1 text-2xs" />{{ pressLabel(pick) }}
            </Button>
        </template>
    </ChatDockRow>
    <!-- Folded, the line says the first of them, as the board's card does, and how many more. -->
    <ChatDockRow
        v-else-if="items.length > 1"
        v-bind="icons"
        :kind="open ? undefined : several"
        :title="open ? several : (items[0]?.text ?? ``)"
        :fold="fold"
        role="status"
        data-left-open
        @toggle="toggle"
    >
        <template #meta>{{ open ? sections[0]?.length : `+${items.length - 1}` }}</template>
        <!-- Long lists scroll in themselves, so the reply that asked stays in view above them. -->
        <div ref="list" class="-mx-1 flex max-h-[min(40vh,22rem)] flex-col gap-2.5 overflow-y-auto px-1 py-0.5">
            <template v-for="(section, index) in sections" :key="index">
                <button
                    v-if="index > 0"
                    type="button"
                    class="-mb-1.5 flex min-w-0 items-baseline gap-1.5 rounded-sm py-0.5 text-left text-muted transition hover:text-content focus-visible:outline-2 focus-visible:outline-link"
                    :aria-expanded="offersOpen"
                    @click="toggleOffers"
                >
                    <span class="shrink-0 font-medium">{{ t(`chat.chatLeftOpen.couldAlso`) }}</span>
                    <span v-if="!offersOpen" class="min-w-0 truncate">{{ section[0]?.text }}</span>
                    <span v-if="offersOpen || section.length > 1" class="shrink-0 tabular-nums">{{ offersOpen ? section.length : `+${section.length - 1}` }}</span>
                    <Icon :name="offersOpen ? `chevron-down` : `chevron-up`" class="ml-auto text-2xs" />
                </button>
                <!-- Questions are blocks, set apart; offers are lines, close together. -->
                <ul v-if="index === 0 || offersOpen" class="flex flex-col" :class="asks && index === 0 ? `gap-2.5` : `gap-0.5`">
                    <LeftOpenRow v-for="item in section" :key="item.id" :conversation-id="id" :item="item" @next="next" />
                </ul>
            </template>
        </div>
        <template v-if="open || takesAll || answered.length > 0" #foot>
            <Button v-if="answered.length === 0" size="small" thumb tier="quiet" :disabled="!reachable" @click="skip(items)">{{ t(`chat.chatLeftOpen.skipAll`) }}</Button>
            <Button
                size="small"
                thumb
                :tier="takesAll ? `boring` : `accent`"
                :disabled="!reachable || (!takesAll && answered.length === 0)"
                v-tooltip.top="onlySkips ? undefined : hint"
                @click="takesAll ? picked(items, `do`) : sendAll()"
            >
                <Icon v-if="icon && !onlySkips" :name="icon" class="mr-1 text-2xs" />{{ sendWords }}
            </Button>
        </template>
    </ChatDockRow>
</template>
