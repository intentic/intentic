<!-- What a line or a mark on the card stands for, whole, in the board's peek: a tip card's parts (its headline, the words it
     quotes, its figures, its closing line) laid out as the peek lays out everything else. -->
<script setup lang="ts">
import type { Tip } from "@intentic/ui";
import { toneInk } from "@intentic/ui";
import { computed } from "vue";

const { tip, bare = false } = defineProps<{
    tip: Tip;
    lit: boolean;
    // Its headline is what the peek's standing line says already.
    bare?: boolean;
    // What it says in the app's own sentences, one a line, where a quote is somebody else's.
    text?: string | undefined;
}>();

const rows = computed(() => (tip.rows ?? []).filter((row) => row.label.trim() !== `` && String(row.value).trim() !== ``));
const quote = computed(() => tip.quote?.trim() ?? ``);
</script>

<template>
    <div class="-mx-1.5 flex flex-col gap-1 rounded-md px-1.5 py-1 transition-colors" :class="lit ? `bg-content/10` : ``" :data-lit="lit ? `` : undefined">
        <p v-if="!bare" class="font-medium" :class="tip.tone === undefined ? `text-content` : toneInk(tip.tone)">{{ tip.title }}</p>
        <p v-if="text !== undefined" class="line-clamp-6 break-words whitespace-pre-line text-content">{{ text }}</p>
        <!-- Somebody else's words, set off as a quote is; clamped, since the chat holds the rest. -->
        <p v-if="quote !== ``" class="line-clamp-6 border-l-2 border-line-strong pl-2 break-words whitespace-pre-line text-content">{{ quote }}</p>
        <dl v-if="rows.length > 0" class="flex flex-col gap-0.5">
            <div v-for="row in rows" :key="row.label" class="flex items-baseline justify-between gap-3">
                <dt class="min-w-0 break-words text-subtle">{{ row.label }}</dt>
                <dd class="min-w-0 max-w-3/5 text-right break-words tabular-nums" :class="row.tone === undefined ? `text-content` : toneInk(row.tone)">{{ row.value }}</dd>
            </div>
        </dl>
        <p v-if="tip.note" class="text-subtle">{{ tip.note }}</p>
    </div>
</template>
