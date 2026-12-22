<!-- How the feed is ordered (the curator's best first, or newest first) and what it is searched for. The search waits for
     a pause in typing before it asks, and `/` reaches it from anywhere on the page. -->
<script setup lang="ts">
import { SearchBar, SegmentedControl } from "@intentic/extension-ui";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { t } from "../i18n.js";
import type { FeedOrder } from "../wire";

const order = defineModel<FeedOrder>("order", { required: true });
const query = defineModel<string>("query", { required: true });

const options = computed(() => [
    { value: `top` as const, label: t(`toolbar.top`), title: t(`toolbar.topHint`) },
    { value: `latest` as const, label: t(`toolbar.latest`), title: t(`toolbar.latestHint`) },
]);

// What is typed shows at once; the feed is asked a moment after the typing stops.
const typed = ref(query.value);
let pause: ReturnType<typeof setTimeout> | undefined;
watch(typed, (value) => {
    clearTimeout(pause);
    pause = setTimeout(() => (query.value = value), 300);
});
watch(query, (value) => {
    if (value !== typed.value) {
        typed.value = value;
    }
});
onBeforeUnmount(() => clearTimeout(pause));
</script>

<template>
    <div class="flex flex-wrap items-center gap-2">
        <SegmentedControl v-model="order" :options="options" size="sm" :aria-label="t(`toolbar.order`)" />
        <SearchBar v-model="typed" variant="field" dense clearable shortcut="/" :placeholder="t(`toolbar.search`)" :aria-label="t(`toolbar.search`)" class="min-w-48 flex-1" />
    </div>
</template>
