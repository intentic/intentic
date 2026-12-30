<!-- Words from outside, as their author broke them: folded when long, with the rest one press away, so nobody answers half
     a post without knowing it. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import { postParagraphs } from "../../models/alerts/postText";

const {
    text,
    url,
    lines = 6,
    brief = false,
    quiet = false,
} = defineProps<{
    text: string;
    /** Where the post itself is. */
    url?: string | undefined;
    /** How many lines show before "Show more". */
    lines?: 3 | 6;
    /** Two lines and no more, run on as one, to recall words already read. */
    brief?: boolean;
    /** A post quoted by the one being read: smaller and quieter than it. */
    quiet?: boolean;
}>();

const t = useT();
const CLAMP = { 3: `line-clamp-3`, 6: `line-clamp-6` } as const;
const paragraphs = computed(() => postParagraphs(text, url));

const words = useTemplateRef<HTMLElement>(`words`);
const open = ref(false);
const cut = ref(false);
// Measured, not guessed from the length: a line of emoji and a line of words fold differently.
const measure = (): void => {
    const box = words.value;
    if (box !== null && !open.value) {
        cut.value = box.scrollHeight > box.clientHeight + 1;
    }
};
let observer: ResizeObserver | undefined;
onMounted(() => {
    measure();
    // A component test's DOM has none: nothing there is laid out to measure either.
    if (!(`ResizeObserver` in globalThis)) {
        return;
    }
    observer = new ResizeObserver(measure);
    if (words.value !== null) {
        observer.observe(words.value);
    }
});
onBeforeUnmount(() => observer?.disconnect());
watch(
    () => [text, lines],
    () => {
        open.value = false;
    },
);
watch(paragraphs, measure, { flush: `post` });
</script>

<template>
    <div>
        <p
            ref="words"
            class="select-text wrap-break-word"
            :class="[quiet ? `text-xs text-muted` : `text-sm text-content`, brief ? `line-clamp-2` : [`whitespace-pre-line`, open ? `` : CLAMP[lines]]]"
        >
            <span v-for="(paragraph, at) in paragraphs" :key="at" :class="brief ? `` : `block not-first:mt-2`">
                <template v-if="brief && at > 0">{{ ` ` }}</template>
                <template v-for="(part, index) in paragraph" :key="index">
                    <a v-if="part.href" :href="part.href" target="_blank" rel="noopener noreferrer nofollow ugc" :class="ui.textButton({ inline: true })">{{
                        part.text
                    }}</a>
                    <template v-else>{{ part.text }}</template>
                </template>
            </span>
        </p>
        <button v-if="cut && !brief" type="button" :class="ui.textButton({ size: `xs`, tone: `quiet` })" @click="open = !open">
            {{ open ? t(`alerts.card.showLess`) : t(`alerts.card.showMore`) }}
        </button>
    </div>
</template>
