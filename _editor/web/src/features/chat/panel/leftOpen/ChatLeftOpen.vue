<!-- What this chat's last reply left for the reader, one line of the dock: what it asked, one question at a time, and what it offers besides, all of it answered in one message. -->
<script setup lang="ts">
import type { LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { Button, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { kindWord } from "../asks/askWords";
import ChatDockLine from "../dock/ChatDockLine.vue";
import ChatDockList from "../dock/ChatDockList.vue";
import { type DockAlong, type DockWords, useDock } from "../dock/dockSeats";
import { isAnswered, isOffer, isSkipped, leftKind, type LeftPick, picksOf, pickWord } from "./leftAnswers";
import LeftOpenList from "./LeftOpenList.vue";
import { useLeftSending } from "./leftSending";

// ANSWERED WHERE IT IS READ. A question the turn only wrote into its reply is no ask card: nothing holds the turn open for
// it, and answering meant scrolling back and typing "1. yes 2. you decide" against a list.
//
// ONE QUESTION AT A TIME, IN FULL (2026-12-27). Five of them drawn as a list took 337px over the composer, more than half
// of a side pane. Now the line is the first one still to answer; a press or the reader's own words from the message box
// answers it and brings up the next, and with none left the line says so and sends them together (leftAnswers.ts). One
// thing alone is answered there and then. The count opens the line out into all of them (LeftOpenList), to answer in
// another order or take one back. Any of them can be skipped: until 2026-12-28 only one alone could, so with three asked
// the way past the first was to answer it.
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
const give = (pick: LeftPick | undefined, words = ``): void => {
    const item = current.value;
    if (item !== undefined) {
        (only.value === undefined ? left.answer : left.reply)(item, pick, words);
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
// THE MESSAGE BOX ANSWERS THE QUESTION ON THE LINE, never an offer: nobody has to, and what is typed under one is the next
// message. So it is with all of them open, each with a field of its own there, or all answered. Whatever message goes next
// takes the answers given so far with it (`along`).
const words = computed((): DockWords | undefined =>
    listed.value || current.value === undefined || !asks.value || isOffer(current.value)
        ? undefined
        : { placeholder: t(`chat.dock.ownWords`), hint: t(`chat.composerIntent.hintAnswer`), take: (typed) => give(undefined, typed) },
);
const along = computed((): DockAlong | undefined =>
    answered.value.length > 0 ? { placeholder: t(`chat.dock.note`), hint: t(`chat.dock.noteHint`), carry: left.carry } : undefined,
);
const dock = useDock();
const { draft, staged } = usePaneView();
// A press on an answer takes the words typed to the same question with it: "Yes. Keep the export though."
const choose = (pick: LeftPick): void => {
    const typed = dock?.typing.value === `asked` ? draft.value.trim() : ``;
    if (typed !== ``) {
        draft.value = ``;
    }
    give(pick, typed);
};
// Words half typed to the question on the line go into its own field as the list opens over it.
watch(
    listed,
    (now) => {
        if (now && current.value !== undefined && dock?.typing.value === `asked`) {
            left.answer(current.value, undefined, draft.value.trim());
            draft.value = ``;
        }
    },
    { flush: `sync` },
);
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
        :words="words"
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
                @click="choose(pick)"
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
