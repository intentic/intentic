<!-- The one line under a connection's name, the same on every kind's row: the word for its state while that is not fine
     (the dot on its mark says the rest), then what its mark cannot say. The facts give way with an ellipsis. -->
<script setup lang="ts">
import { type StatusVariant, toneInk } from "@intentic/ui";
import { capitalized } from "../secrets/secretFacts";

defineProps<{
    /** Left out while it works as it should: a row that is fine has nothing to say about it. */
    state?: { readonly label: string; readonly tone: StatusVariant } | undefined;
    facts?: string | undefined;
    /** Hidden, not gone, while a save settles whether the state is still true: the line keeps its place. */
    settling?: boolean;
}>();
</script>

<template>
    <span class="flex min-w-0 items-center gap-x-1">
        <span v-if="state" class="shrink-0" :class="[state.tone === `neutral` ? `text-content` : toneInk(state.tone), settling ? `invisible` : ``]">{{ capitalized(state.label) }}</span>
        <span v-if="state && facts" class="shrink-0" :class="settling ? `invisible` : ``" aria-hidden="true">·</span>
        <span v-if="facts" class="min-w-0 truncate" v-tooltip.top.overflow="facts">{{ facts }}</span>
    </span>
</template>
