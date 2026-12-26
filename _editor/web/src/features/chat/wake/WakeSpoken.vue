<!-- THE WORDS, from the first one caught to the last one sent, in one place that never re-lays them: each word keeps its own
     element while the guess around it changes, so what is read already stays where it was read and only a new or corrected
     word comes in. Full ink is written down, or agreed on by two guesses in a row; a paler word is still a guess.

     Once they wait on the card they are also the field that corrects them: a text area of the same metrics lies over the
     drawn words with only its caret and selection showing, so a press puts the caret where the misheard word is and nothing
     moves. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, ref, watch } from "vue";
import { agreed, wordsOf } from "./wakeMoment";

const { written, guess, prompt, caret, editable, quiet, small } = defineProps<{
    written: string;
    guess: string;
    /** What stands where the words will, until there are any. */
    prompt: string | undefined;
    /** More words are expected here: the caret stands after the last. */
    caret: boolean;
    editable: boolean;
    /** Words that have gone, or went nowhere. */
    quiet: boolean;
    small: boolean;
}>();
const emit = defineEmits<{ edit: [text: string]; editing: [on: boolean]; send: [] }>();

const t = useT();

// How far the last two guesses agree. A guess that starts over (the next phrase) agrees with nothing.
const settledWords = ref(0);
// The reader is correcting them by hand: what they type is there at once, where a heard word comes in.
const byHand = ref(false);
const focused = ref(false);
watch(
    () => guess,
    (now, before) => {
        settledWords.value = agreed(before, now);
        byHand.value = false;
    },
);
const editing = (on: boolean): void => {
    byHand.value = byHand.value || on;
    focused.value = on;
    emit(`editing`, on);
};

interface Shown {
    readonly key: string;
    readonly text: string;
    readonly sure: boolean;
}
const shown = computed<Shown[]>(() => {
    const down = wordsOf(guess === `` || written === `` ? written : `${written.trimEnd()} `);
    const said = wordsOf(guess);
    return [...down, ...said].map((text, index) => ({
        key: byHand.value ? String(index) : `${index}:${text.trim()}`,
        text,
        sure: index < down.length + settledWords.value,
    }));
});

// What is being said now is what the reader checks: a long request scrolls to its end as it grows.
const scroller = ref<HTMLElement>();
const toEnd = (): void => {
    if (scroller.value !== undefined && guess !== ``) {
        scroller.value.scrollTop = scroller.value.scrollHeight;
    }
};
watch(shown, toEnd, { flush: `post` });
onMounted(toEnd);

const SIZE = computed(() => (small ? `text-xl` : `text-2xl max-sm:text-xl`));
const LINES = `[grid-area:1/1] min-w-0 whitespace-pre-wrap wrap-break-word font-medium leading-snug tracking-tight`;

const typed = (event: Event): void => {
    if (event.target instanceof HTMLTextAreaElement) {
        emit(`edit`, event.target.value);
    }
};
const key = (event: KeyboardEvent): void => {
    if (event.isComposing || event.shiftKey) {
        return;
    }
    if (event.key === `Enter`) {
        event.preventDefault();
        emit(`send`);
    }
};
</script>

<template>
    <div ref="scroller" class="ui-softscroll -mr-5 -ml-1.5 max-h-[45dvh] overflow-y-auto pr-2 pl-1.5">
        <div class="group/words grid" :class="SIZE">
            <p :class="[LINES, quiet ? `text-muted` : `text-content`]" :aria-hidden="editable || guess !== `` || undefined" data-wake="words">
                <span v-if="shown.length === 0 && prompt !== undefined" class="text-subtle">{{ prompt }}</span>
                <span
                    v-for="word in shown"
                    :key="word.key"
                    class="transition-[color,opacity] duration-(--motion-quick)"
                    :class="[!byHand && `starting:opacity-40`, !word.sure && `text-muted`]"
                    >{{ word.text }}</span
                ><!-- No width of its own, so it never pushes the last word onto a line of its own. --><span v-if="caret && !focused" class="relative inline-block h-[1em] w-0 align-[-0.12em]"
                    ><span class="absolute inset-y-0 left-1 w-0.5 rounded-full bg-primary-500 motion-safe:animate-pulse"></span></span
                >&#8203;
            </p>
            <textarea
                v-if="editable"
                rows="1"
                :value="written"
                :aria-label="t(`chat.wake.request`)"
                spellcheck="false"
                :class="[
                    LINES,
                    `-mx-1.5 resize-none overflow-hidden rounded-md border-0 bg-transparent px-1.5 text-transparent caret-primary-500 outline-none transition-colors hover:bg-content/4 focus:bg-content/4 selection:bg-primary-500/30`,
                ]"
                data-wake="edit"
                @input="typed"
                @keydown="key"
                @focus="editing(true)"
                @blur="editing(false)"
            ></textarea>
        </div>
    </div>
</template>
