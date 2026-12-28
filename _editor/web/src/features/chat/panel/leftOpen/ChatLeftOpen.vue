<!-- What this chat's last reply left for the reader, one line of the dock: what it asked, one question at a time, and what it offers besides, all of it answered in one message. -->
<script setup lang="ts">
import type { LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { Button, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { kindWord } from "../asks/askWords";
import ChatDockLine from "../dock/ChatDockLine.vue";
import ChatDockList from "../dock/ChatDockList.vue";
import { type DockAlong, useDock } from "../dock/dockSeats";
import { isAnswered, isOffer, isSkipped, leftKind, type LeftPick, picksOf, pickWord } from "./leftAnswers";
import LeftOpenList from "./LeftOpenList.vue";
import { useLeftSending } from "./leftSending";

// ANSWERED WHERE IT IS READ. A question the turn only wrote into its reply is no ask card: nothing holds the turn open for
// it, and answering meant scrolling back and typing "1. yes 2. you decide" against a list.
//
// ONE QUESTION AT A TIME, IN FULL (2026-12-27). Five of them drawn as a list took 337px over the composer, more than half
// of a side pane. Now the line is the first one still to answer; a press answers it and brings up the next, and with none
// left the line says so and sends them together (leftAnswers.ts). One thing alone is answered there and then. The count
// opens the line out into all of them (LeftOpenList), to answer in another order, each in words of its own, or take one
// back. Any of them can be skipped: until 2026-12-28 only one alone could, so with three asked the way past the first was
// to answer it.
//
// WORDS IN THE MESSAGE BOX ARE THE REPLY TO ALL OF IT, SENT AT THE PRESS (dockAnswer.ts), with the answers given so far
// before them. Until 2026-12-28 they were kept as the answer to the one question on the line and nothing was sent, so what
// the box did went by how many were left.
//
// AN OFFER NEVER ASKS. With offers alone the line is quiet and says the first of them; beside a question they are in the
// list, and the line mentions them once the questions are answered.

const emit = defineEmits<{ answered: [] }>();

const t = useT();
const left = useLeftSending(() => emit(`answered`));
const { id, run, forYou, couldDo, items, asks, given, answered, takesAll, sendWords, icon, hint, doLabel } = left;

const only = computed(() => (items.value.length === 1 ? items.value[0] : undefined));
const waiting = computed(() => given.value.filter(({ item, answer }) => !isOffer(item) && !isAnswered(answer)).map(({ item }) => item));
/** The question or the offer the line reads now; none once every question has its answer. */
const current = computed((): LeftOpenItem | undefined => only.value ?? (asks.value ? waiting.value[0] : couldDo.value[0]));
// Which question this is of those asked; where the line does not go through several, how many more things there are.
const counted = computed(() => {
    const of = forYou.value.length;
    return of > 1 ? `${current.value === undefined ? of : forYou.value.indexOf(current.value) + 1}/${of}` : `+${items.value.length - 1}`;
});

// What it is, where its own words do not say so: a question reads as one.
const oneKind = (item: LeftOpenItem): string | undefined => {
    const kind = leftKind(item);
    return kind === `offer` ? t(`chat.chatLeftOpen.couldAlso`) : kind === `errand` ? kindWord(`other`, t) : undefined;
};
const line = computed(() => {
    const item = current.value;
    if (item === undefined) {
        // What was said, for a last look before it goes.
        const said = given.value.filter(({ item: one }) => !isOffer(one)).map(({ answer }) => [answer.pick === undefined ? `` : pickWord(answer.pick), answer.words.trim()].filter(Boolean).join(`, `));
        return { kind: t(`chat.chatLeftOpen.allAnswered`), title: said.join(` · `), prose: false };
    }
    return { kind: oneKind(item), title: item.text, prose: asks.value || only.value !== undefined };
});

// The answers of the thing on the line, the likeliest last, at the end of the line, as every line's bright press is.
// Turning a thing down that stands alone is the line's quiet press, whatever it is.
const presses = computed(() =>
    current.value === undefined || (only.value === undefined && !asks.value) ? [] : picksOf(current.value).filter((pick) => pick !== `skip`).toReversed(),
);
const isLast = (pick: LeftPick): boolean => pick === presses.value.at(-1);
const pressLabel = (pick: LeftPick): string => (only.value !== undefined && pick === `do` ? doLabel(pickWord(pick)) : pickWord(pick));
// One alone goes at the press; one of several is kept, and the next comes up.
const give = (pick: LeftPick): void => {
    const item = current.value;
    if (item !== undefined) {
        (only.value === undefined ? left.answer : left.reply)(item, pick);
    }
};
// Skipping one of several is its answer, which the message says beside the others'. One alone comes off the record at the
// press, and so do questions all skipped: there is nothing to tell the agent, so nothing to send.
const skip = (): void => {
    if (only.value !== undefined) {
        left.skip([only.value]);
        return;
    }
    give(`skip`);
    if (given.value.every((one) => isOffer(one.item) || isSkipped(one))) {
        left.skip(forYou.value);
    }
};
const listed = ref(false);
// What an empty box says: with a question left, that words of one's own do; with each answered, that a note can go along.
// Offers alone ask for nothing, so what is typed under them is the next message.
const reply = computed(() => {
    const noted = answered.value.length > 0 && waiting.value.length === 0;
    return noted ? t(`chat.dock.note`) : asks.value ? t(`chat.dock.ownWords`) : undefined;
});
const dock = useDock();
// The question before the reader as they send, where the message would not say which of several it is about.
const carry = (message: string): string =>
    left.carry(message, waiting.value.length > 1 && !listed.value && dock?.shown.value?.seat === `asked` ? current.value : undefined);
const along = computed((): DockAlong => ({ hint: answered.value.length > 0 ? t(`chat.dock.noteHint`) : undefined, carry }));
const { staged } = usePaneView();
</script>

<template>
    <ChatDockLine
        v-if="items.length > 0"
        :seat="asks ? `asked` : `offered`"
        :about="`${id}:${run}`"
        :icon="asks ? `comments` : `list-check`"
        :tone="asks ? `ask` : `quiet`"
        v-bind="line"
        :count="asks ? waiting.length : couldDo.length"
        :reply="reply"
        :along="along"
        role="status"
        data-left-open
    >
        <!-- What it could also do goes in the same message, so it is offered before that is sent. -->
        <template v-if="current === undefined && couldDo.length > 0" #detail>
            <button type="button" :class="ui.textButton({ tone: `quiet`, size: `xs`, flush: true }, `flex max-w-full`)" @click="listed = true">
                <span class="shrink-0">{{ t(`chat.chatLeftOpen.couldAlso`) }}</span>
                <span class="min-w-0 truncate">{{ couldDo[0]?.text }}</span>
                <span v-if="couldDo.length > 1" class="shrink-0 tabular-nums">+{{ couldDo.length - 1 }}</span>
                <Icon name="chevron-right" class="shrink-0 text-3xs" />
            </button>
        </template>
        <template v-if="only === undefined" #tail>
            <ChatDockList v-slot="{ close }" v-model="listed" :count="counted" :header="asks ? t(`agents.agentStatus.needsYou`) : t(`chat.chatLeftOpen.couldAlso`)">
                <LeftOpenList :left="left" @over="close()" />
            </ChatDockList>
        </template>
        <template #actions>
            <Button v-if="presses.length > 0" size="small" thumb tier="quiet" @click="skip">{{ t(`chat.chatLeftOpen.skip`) }}</Button>
            <Button v-else-if="takesAll" size="small" thumb tier="quiet" @click="left.skip(items)">{{ t(`chat.chatLeftOpen.skipAll`) }}</Button>
            <!-- Bright only where the press sends: one of several is an answer on its way to the next question. With words in the box
                 the bright press is the box's own, which Enter does. -->
            <Button
                v-for="pick in presses"
                :key="pick"
                size="small"
                thumb
                :tier="asks && only !== undefined && isLast(pick) && !staged ? `accent` : `boring`"
                v-tooltip.top="only === undefined ? undefined : hint"
                @click="give(pick)"
            >
                <Icon v-if="only !== undefined && icon && isLast(pick)" :name="icon" class="mr-1 text-2xs" />{{ pressLabel(pick) }}
            </Button>
            <!-- Every question answered, or offers alone: the one message for all of it. -->
            <Button
                v-if="only === undefined && presses.length === 0"
                size="small"
                thumb
                :tier="takesAll || staged ? `boring` : `accent`"
                :disabled="!takesAll && answered.length === 0"
                v-tooltip.top="hint"
                @click="left.sendAll()"
            >
                <Icon v-if="icon" :name="icon" class="mr-1 text-2xs" />{{ sendWords }}
            </Button>
        </template>
    </ChatDockLine>
</template>
