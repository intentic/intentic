<!-- Numbered step card for the setup wizard: a badge (number, or a check once `done`), a title. -->
<script setup lang="ts">
import type { IconName } from "../../icons/iconSets.js";
import Icon from "../primitives/Icon.vue";
import { useT } from "../../i18n/index.js";
import { toneInk, toneTint } from "../../lib/tone.js";

const t = useT();

const { step, icon, title, done = false } = defineProps<{ step?: number; icon?: IconName; title: string; done?: boolean }>();
</script>

<template>
    <!-- The design system's own plate (`.ui-card`: radius, rule and fill from the tokens), never a hand-rolled copy of it. -->
    <section class="ui-card flex flex-col gap-3 p-4 md:p-5">
        <div class="flex items-center gap-2.5">
            <span
                v-if="done || step !== undefined || icon !== undefined"
                class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-2xs font-medium"
                :class="done ? toneTint(`success`, `strong`, toneInk(`success`)) : toneTint(`neutral`, `soft`, `text-muted`)"
            >
                <Icon name="check" v-if="done" :aria-label="t(`ui.stepSection.done`, { title })" />
                <template v-else-if="step !== undefined">{{ step }}</template>
                <Icon v-else-if="icon" :name="icon" />
            </span>
            <!-- Medium, not semibold. It takes the row's leftover width, which pushes the actions to the right edge. -->
            <h2 class="min-w-0 flex-1 break-words font-medium leading-tight">{{ title }}</h2>
            <div v-if="$slots['actions']" class="flex shrink-0 items-center gap-2">
                <slot name="actions" />
            </div>
        </div>
        <slot />
    </section>
</template>
