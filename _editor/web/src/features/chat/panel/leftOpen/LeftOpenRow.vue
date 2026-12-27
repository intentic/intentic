<!-- One thing the last reply asked or offered, a row of the list of them (LeftOpenList): its words, the answers one press gives in the column beside them, and under both a field for the reader's own. -->
<script setup lang="ts">
import type { LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { growTextarea } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, ref, useTemplateRef } from "vue";
import { isAnswered, leftAnswer, leftKind, type LeftPick, picksOf, setLeftAnswer } from "./leftAnswers";
import LeftOpenPicks from "./LeftOpenPicks.vue";

// A PRESS HERE ONLY CHOOSES, whatever the item is: the line's own press sends them all together. An offer's used to send
// by itself on the spot, so a reader could take one of a list or all of it and never the two of three they wanted.

const props = defineProps<{ conversationId: string; item: LeftOpenItem }>();
/** Enter in the field: this one is answered, on to the next. */
const emit = defineEmits<{ next: [] }>();

const t = useT();
const answer = computed(() => leftAnswer(props.conversationId, props.item));
// One that has its answer steps back, so the ones still to answer are what stands out.
const ink = computed(() => (answer.value.pick === `skip` ? `text-subtle line-through` : isAnswered(answer.value) ? `text-muted` : `text-content`));

// A pick pressed again is taken back.
const choose = (pick: LeftPick): void =>
    setLeftAnswer(props.conversationId, props.item, { pick: answer.value.pick === pick ? undefined : pick, words: answer.value.words });

// The field stands where words are the answer, on the tray itself, and else waits behind the pencil: a box under every row was three empty
// ones over the composer's own. The pencil pressed again puts it away, and what was typed with it, as a pick is taken back.
const wordsOnly = computed(() => leftKind(props.item) === `open`);
const writing = ref(answer.value.words !== ``);
const field = useTemplateRef<HTMLTextAreaElement>(`field`);
const toggleWriting = async (): Promise<void> => {
    writing.value = !writing.value;
    if (!writing.value) {
        setLeftAnswer(props.conversationId, props.item, { pick: answer.value.pick, words: `` });
        return;
    }
    await nextTick();
    field.value?.focus();
};

const words = computed(() => ({
    class: `ui-field-lit field-bare w-full min-w-0 resize-none rounded-md px-2.5 py-1.5 md:text-xs`,
    rows: 1,
    value: answer.value.words,
    placeholder: t(`chat.chatLeftOpen.ownWords`),
    "aria-label": t(`chat.chatLeftOpen.ownWords`),
}));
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
    <li class="grid min-w-0 gap-y-1.5 @sm:col-span-full @sm:grid-cols-subgrid @sm:items-start" data-left-open-item>
        <p class="min-w-0 text-xs transition-colors" :class="[ink, wordsOnly ? `@sm:col-span-full` : `@sm:py-1.5`]">{{ item.text }}</p>
        <LeftOpenPicks
            :picks="picksOf(item)"
            :picked="answer.pick"
            :label="item.text"
            :writing="wordsOnly ? undefined : writing"
            :class="wordsOnly && `@sm:col-span-full`"
            @pick="choose"
            @write="toggleWriting"
        >
            <template v-if="wordsOnly" #default><textarea v-grown v-bind="words" @input="typed" @keydown.enter="enter"></textarea></template>
        </LeftOpenPicks>
        <textarea v-if="writing && !wordsOnly" ref="field" v-grown v-bind="words" class="rounded-lg bg-content/5 @sm:col-span-full" @input="typed" @keydown.enter="enter"></textarea>
    </li>
</template>
