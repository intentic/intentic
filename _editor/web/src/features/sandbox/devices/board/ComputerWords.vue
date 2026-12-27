<!-- The one line a computer has on the board when it has any (computerLine.ts): what is moving on it, else what it wants, and
     what a filter found on it. -->
<script setup lang="ts">
import { Icon, toneInk } from "@intentic/ui";
import type { ComputerLine } from "./computerLine";

const { line } = defineProps<{ line: ComputerLine }>();
</script>

<template>
    <span v-if="line.doing" :class="toneInk(`info`, `flex min-w-0 items-center gap-1.5`)">
        <Icon name="spinner" spin class="shrink-0" aria-hidden="true" /><span class="min-w-0 truncate">{{ line.doing }}</span>
    </span>
    <span v-else-if="line.news" class="flex min-w-0 items-center gap-1.5">
        <span class="min-w-0 truncate"
            ><template v-if="line.news.about">{{ line.news.about }} · </template><span :class="toneInk(`warning`)">{{ line.news.text }}</span></span
        >
        <span v-if="line.news.more > 0" class="shrink-0 tabular-nums text-subtle">+{{ line.news.more }}</span>
    </span>
    <span v-if="line.matches !== ``" class="block truncate">{{ line.matches }}</span>
</template>
