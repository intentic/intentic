<!-- A listed record's hover card: what there is to know about this one (a token, a passkey, a shared access) past the one
     fact its row carries, an icon and a few words each. What a setting means is drawn instead (HintLanes.vue). -->
<script setup lang="ts">
import { Icon } from "@intentic/ui";
import HintCard from "./HintCard.vue";
import type { RecordFact } from "./hintFacts";

defineProps<{ title: string; facts: readonly RecordFact[] }>();
</script>

<template>
    <HintCard :title="title">
        <ul class="m-0 grid list-none grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-2 gap-y-1.5 p-0">
            <li v-for="(fact, index) in facts" :key="index" class="contents">
                <Icon :name="fact.icon" class="text-subtle" aria-hidden="true" />
                <!-- A block, since only one has a first letter: the phrases are written to stand inside a line as well. -->
                <span class="block min-w-0 break-words text-muted" :class="{ 'first-letter:uppercase': fact.verbatim !== true }">{{ fact.text }}</span>
            </li>
        </ul>
    </HintCard>
</template>
