<!-- One thing the last reply asked or offered, a row of the list of them (LeftOpenList): its words, the answers one press gives in the column beside them, and under both a field for the reader's own. -->
<script setup lang="ts">
import type { LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, ref, useTemplateRef, watch } from "vue";
import ChatAnswerField from "../../composer/answer/ChatAnswerField.vue";
import { questionFiles } from "../../drafts/questionDraft";
import { isAnswered, isOffer, leftAnswer, leftFilesAt, leftKind, type LeftPick, picksOf, setLeftAnswer } from "./leftAnswers";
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
const choose = (pick: LeftPick): void => setLeftAnswer(props.conversationId, props.item, { ...answer.value, pick: answer.value.pick === pick ? undefined : pick });

const words = computed({
    get: () => answer.value.words,
    set: (typed: string) => setLeftAnswer(props.conversationId, props.item, { ...answer.value, words: typed }),
});
const secret = computed({
    get: () => answer.value.secret,
    set: (typed: string | undefined) => setLeftAnswer(props.conversationId, props.item, { ...answer.value, secret: typed }),
});
// An upload that lands is part of the answer a reload brings back.
const filesAt = leftFilesAt(props.conversationId, props.item);
const files = questionFiles(filesAt, 0);
watch(files, () => setLeftAnswer(props.conversationId, props.item, answer.value), { deep: true });

// The field stands where words or a secret are the answer, on the tray itself, and else waits behind the pencil: a box under every row was three empty
// ones over the composer's own. The pencil pressed again puts it away, and what was typed with it, as a pick is taken back.
const wordsOnly = computed(() => leftKind(props.item) === `open` || leftKind(props.item) === `secret`);
// An offer that cannot be done without a password asks for it in the pencil's place.
const keyed = computed(() => isOffer(props.item) && props.item.secret === true);
const writing = ref(answer.value.words !== `` || answer.value.secret !== undefined || files.value.length > 0);
const field = useTemplateRef<InstanceType<typeof ChatAnswerField>>(`field`);
const toggleWriting = async (): Promise<void> => {
    writing.value = !writing.value;
    files.value = writing.value ? files.value : [];
    setLeftAnswer(props.conversationId, props.item, { pick: answer.value.pick, words: ``, secret: writing.value && keyed.value ? `` : undefined });
    await nextTick();
    field.value?.focus();
};
// Only where a secret is asked for, or was typed on the line before the list opened over it: any other is turned into one by the
// line's own key, and a field for words is nothing but the field.
const switches = props.item.secret === true || answer.value.secret !== undefined;
const bound = computed(() => ({ at: filesAt, placeholder: t(`chat.chatLeftOpen.ownWords`), tray: true, lines: 4, switches }));
</script>

<template>
    <li class="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-y-1.5 @lg:col-span-full @lg:grid-cols-subgrid @lg:items-start" data-left-open-item>
        <p class="min-w-0 text-xs transition-colors" :class="[ink, wordsOnly ? `@lg:col-span-full` : `@lg:py-1.5`]">{{ item.text }}</p>
        <LeftOpenPicks
            :picks="picksOf(item)"
            :picked="answer.pick"
            :label="item.text"
            :writing="wordsOnly ? undefined : writing"
            :glyph="keyed ? `key` : `pencil`"
            :class="wordsOnly && `@lg:col-span-full`"
            @pick="choose"
            @write="toggleWriting"
        >
            <template v-if="wordsOnly" #default>
                <ChatAnswerField v-bind="bound" v-model:words="words" v-model:secret="secret" class="flex-1" @enter="emit(`next`)" />
            </template>
        </LeftOpenPicks>
        <ChatAnswerField
            v-if="writing && !wordsOnly"
            ref="field"
            v-bind="bound"
            v-model:words="words"
            v-model:secret="secret"
            class="rounded-lg bg-content/5 p-0.5 @lg:col-span-full"
            @enter="emit(`next`)"
        />
    </li>
</template>
