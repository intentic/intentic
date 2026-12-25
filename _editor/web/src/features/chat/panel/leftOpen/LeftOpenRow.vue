<!-- One thing the last reply asked or offered (ChatLeftOpen): its words, the answers one press gives beside them, and a field for the reader's own. -->
<script setup lang="ts">
import type { LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { growTextarea, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, ref, useTemplateRef } from "vue";
import { leftAnswer, leftKind, type LeftPick, picksOf, pickWord, setLeftAnswer } from "./leftAnswers";

// A PRESS HERE ONLY CHOOSES, whatever the item is: the line's own press sends them all together. An offer's used to send
// by itself on the spot, so a reader could take one of a list or all of it and never the two of three they wanted.

const props = defineProps<{ conversationId: string; item: LeftOpenItem }>();
/** Enter in the field: this one is answered, on to the next. */
const emit = defineEmits<{ next: [] }>();

const t = useT();
const answer = computed(() => leftAnswer(props.conversationId, props.item));

// A pick pressed again is taken back.
const choose = (pick: LeftPick): void =>
    setLeftAnswer(props.conversationId, props.item, { pick: answer.value.pick === pick ? undefined : pick, words: answer.value.words });

// AN OFFER IS ONE LINE, ITS ANSWERS AT THE END; A QUESTION STANDS OVER ITS ANSWERS, beside them only where the pane is wide,
// and always over them where words are the answer, whose field needs the line. Left to wrap by their own widths, one
// question had its answers beside it and the next had them under.
const LAYOUT = {
    offer: { words: `basis-52 py-1`, field: `basis-full` },
    asked: { words: `basis-full @md:basis-52 @md:py-1`, field: `min-w-44 flex-1 @md:basis-full` },
    open: { words: `basis-full`, field: `min-w-44 flex-1` },
} as const;
const layout = computed(() => {
    const kind = leftKind(props.item);
    return LAYOUT[kind === `offer` || kind === `open` ? kind : `asked`];
});

// The field stands where words are the answer, and else waits behind the pencil: a box under every row was three empty
// ones over the composer's own. The pencil pressed again puts it away, and what was typed with it, as a pick is taken back.
const wordsOnly = computed(() => leftKind(props.item) === `open`);
const written = ref(answer.value.words !== ``);
const writing = computed(() => wordsOnly.value || written.value);
const field = useTemplateRef<HTMLTextAreaElement>(`field`);
const toggleWriting = async (): Promise<void> => {
    written.value = !written.value;
    if (!written.value) {
        setLeftAnswer(props.conversationId, props.item, { pick: answer.value.pick, words: `` });
        return;
    }
    await nextTick();
    field.value?.focus();
};

const WORDS_MAX = 96;
// Words kept from before (the list unfolded again, a reload) stand in full from the start.
const vGrown = { mounted: (element: HTMLTextAreaElement): void => growTextarea(element, WORDS_MAX) };
const typed = (event: Event): void => {
    const element = event.target as HTMLTextAreaElement;
    setLeftAnswer(props.conversationId, props.item, { pick: answer.value.pick, words: element.value });
    growTextarea(element, WORDS_MAX);
};
const enter = (event: KeyboardEvent): void => {
    if (!event.shiftKey && !event.isComposing) {
        event.preventDefault();
        emit(`next`);
    }
};
</script>

<template>
    <li class="flex min-w-0 flex-wrap items-start gap-x-1.5 gap-y-1" data-left-open-item>
        <p class="min-w-0 grow text-xs" :class="[layout.words, answer.pick === `skip` ? `text-subtle line-through` : `text-content`]">{{ item.text }}</p>
        <div class="flex shrink-0 items-center gap-1.5" role="group" :aria-label="item.text">
            <button
                v-for="pick in picksOf(item)"
                :key="pick"
                type="button"
                :class="ui.chip({ on: answer.pick === pick })"
                :aria-pressed="answer.pick === pick"
                @click="choose(pick)"
            >
                {{ pickWord(pick) }}
            </button>
            <button
                v-if="!wordsOnly"
                type="button"
                :class="ui.iconButton({ size: `sm`, tone: `subtle`, on: writing })"
                :aria-expanded="writing"
                :aria-label="t(`chat.chatLeftOpen.ownWords`)"
                v-tooltip.top="t(`chat.chatLeftOpen.ownWordsTip`)"
                @click="toggleWriting"
            >
                <Icon name="pencil" class="text-2xs" />
            </button>
        </div>
        <textarea
            v-if="writing"
            ref="field"
            v-grown
            class="ui-field-box ui-field-sm resize-none"
            :class="layout.field"
            rows="1"
            :value="answer.words"
            :placeholder="t(`chat.chatLeftOpen.ownWords`)"
            :aria-label="t(`chat.chatLeftOpen.ownWords`)"
            @input="typed"
            @keydown.enter="enter"
        ></textarea>
    </li>
</template>
