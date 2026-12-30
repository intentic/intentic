<!-- What a step does: its name, and under it the one fact that decides whether to take it now (what it brings, what it
     costs), with a link where that fact is told in full. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import type { RouteLocationRaw } from "vue-router";

export interface StepText {
    readonly title: string;
    readonly detail?: string | undefined;
    readonly link?: { readonly label: string; readonly to: RouteLocationRaw } | undefined;
}

const { title, detail, link } = defineProps<StepText>();
</script>

<template>
    <div class="flex min-w-0 flex-col gap-0.5">
        <p class="text-sm font-medium wrap-break-word text-content">{{ title }}</p>
        <p v-if="detail || link" class="text-xs wrap-break-word text-muted">
            {{ detail }}<template v-if="link">&ensp;<RouterLink :to="link.to" :class="ui.textButton({ inline: true }, `font-medium`)">{{ link.label }}</RouterLink></template>
        </p>
    </div>
</template>
