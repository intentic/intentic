<!-- The orientation strip atop a document: a handful of unrelated counts, deliberately not a chart, since unrelated measures share no axis. -->
<script setup lang="ts">
import type { StatsFigureItem, StatTone } from "../../markdown/figures.js";
import type { IconName } from "../../icons/iconSets.js";
import Icon from "../primitives/Icon.vue";

const { items } = defineProps<{ items: readonly StatsFigureItem[] }>();

// A mark beside the figure, so what it means is not said by a colour alone; the figure keeps the ink of the others.
const MARKS: Readonly<Record<StatTone, { readonly icon: IconName; readonly ink: string }>> = {
    good: { icon: `check-circle`, ink: `text-success` },
    warning: { icon: `exclamation-circle`, ink: `text-warning` },
    bad: { icon: `exclamation-circle`, ink: `text-danger` },
};
</script>

<template>
    <dl class="my-4 flex flex-wrap gap-x-10 gap-y-4">
        <div v-for="item in items" :key="item.label" class="flex min-w-24 flex-col gap-0.5">
            <dt class="text-2xs text-muted">{{ item.label }}</dt>
            <dd class="flex items-center gap-1.5 text-xl font-semibold leading-none text-content">
                {{ item.value }}
                <Icon v-if="item.tone !== undefined" :name="MARKS[item.tone].icon" class="text-sm" :class="MARKS[item.tone].ink" />
            </dd>
            <dd v-if="item.note !== undefined" class="text-2xs text-subtle">{{ item.note }}</dd>
        </div>
    </dl>
</template>
