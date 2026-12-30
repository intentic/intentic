<!-- WHERE A THING STANDS, as a dot and a word in the line's own ink rather than a chip: a list whose every line wears two or
     three pills reads as a wall of tags. Only a state worth acting on takes its colour into the word, and a spinner stands
     in the dot's place while something is moving it. -->
<script setup lang="ts">
import type { StatusVariant } from "./statusBadge.js";
import { ui } from "../../lib/ui.js";
import Icon from "../primitives/Icon.vue";

const {
    tone,
    word,
    busy = false,
    capital = false,
} = defineProps<{
    tone: StatusVariant;
    word: string;
    busy?: boolean | undefined;
    /** Opens its line, on a phone, where no title stands over it. */
    capital?: boolean | undefined;
}>();

const INK = {
    success: `text-muted`,
    warning: `text-warning`,
    danger: `text-danger`,
    info: `text-muted`,
    neutral: `text-subtle`,
    primary: `text-muted`,
} as const satisfies Record<StatusVariant, string>;
</script>

<template>
    <span class="inline-flex shrink-0 items-center gap-1.5" :class="INK[tone]">
        <Icon v-if="busy" name="spinner" spin class="text-2xs text-info" aria-hidden="true" />
        <span v-else :class="ui.dot({ tone })" aria-hidden="true" />
        <span class="inline-block" :class="{ 'first-letter:uppercase': capital }">{{ word }}</span>
    </span>
</template>
