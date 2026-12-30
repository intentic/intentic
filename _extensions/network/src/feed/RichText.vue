<!-- Words from the network, as text: line breaks kept, http(s) addresses as links that open in a new tab, nothing else
     interpreted. Folded to a few lines with "Show more" when longer, so one long post cannot fill the screen. -->
<script setup lang="ts">
import { ui } from "@intentic/extension-ui/roles";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { t } from "../i18n.js";
import { segmentsOf } from "./envelope";

const { text, lines = 6, size = `base` } = defineProps<{
    text: string;
    /** How many lines show before "Show more". */
    lines?: 3 | 4 | 6;
    /** `base` for a post's own words, `sm` for a quoted or shared one. */
    size?: `base` | `sm`;
}>();

const segments = computed(() => segmentsOf(text));
const box = ref<HTMLElement | null>(null);
const open = ref(false);
const overflows = ref(false);
const CLAMP = { 3: `line-clamp-3`, 4: `line-clamp-4`, 6: `line-clamp-6` } as const;

// Whether the folded text is cut, measured rather than guessed from its length (a line of emoji and a line of words
// fold differently).
const measure = (): void => {
    const element = box.value;
    overflows.value = element !== null && !open.value && element.scrollHeight > element.clientHeight + 1;
};
let observer: ResizeObserver | undefined;
onMounted(() => {
    measure();
    observer = new ResizeObserver(measure);
    if (box.value !== null) {
        observer.observe(box.value);
    }
});
onBeforeUnmount(() => observer?.disconnect());
watch(() => text, () => requestAnimationFrame(measure));
</script>

<template>
    <div>
        <p
            ref="box"
            class="whitespace-pre-line wrap-break-word text-content"
            :class="[size === `base` ? `text-sm leading-relaxed` : `text-xs leading-normal`, open ? `` : CLAMP[lines]]"
        >
            <template v-for="(segment, index) in segments" :key="index">
                <a
                    v-if="segment.kind === `link`"
                    :href="segment.href"
                    target="_blank"
                    rel="noopener noreferrer nofollow ugc"
                    :class="ui.textButton({ inline: true })"
                    @click.stop
                    >{{ segment.label }}</a
                >
                <template v-else>{{ segment.text }}</template>
            </template>
        </p>
        <button v-if="overflows || open" type="button" :class="ui.textButton({ size: `xs`, tone: `quiet` }, `mt-0.5`)" @click.stop="open = !open">
            {{ open ? t(`card.showLess`) : t(`card.showMore`) }}
        </button>
    </div>
</template>
