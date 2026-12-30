<script setup lang="ts">
import { ui } from "@intentic/ui";
// The filter's own empty state, not the board's: agents exist, just none matched. It quotes the query as it was matched,
// spaces at the ends kept so a stray one shows inside the quotes, and offers a way out of each rule that narrowed it.
import { searchTermOf } from "@intentic/sandbox-contract/schemas/agent-search";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { useAgentFilter } from "./useAgentFilter";

const t = useT();
const { filter } = defineProps<{ filter: Pick<ReturnType<typeof useAgentFilter>, "query" | "matchCase"> }>();
const { query, matchCase } = filter;
const asked = computed(() => searchTermOf(query.value));
const link = ui.textButton({ inline: true }, `font-medium`);
</script>

<template>
    <p class="px-4 pb-6 text-center text-2xs text-subtle">
        <template v-if="matchCase">
            {{ t(`agents.agentsView.noAgentMentions`) }}{{ asked }}{{ t(`agents.agentsView.thoseExactCapitals`) }}
            <button type="button" :class="link" @click="matchCase = false">{{ t(`agents.agentsView.ignoreCase`) }}</button>
        </template>
        <template v-else>{{ t(`agents.agentsView.noAgentYoursMentions`, { trim: asked }) }}</template>
        <button v-if="asked !== asked.trim()" type="button" class="ml-1" :class="link" @click="query = query.trim()">
            {{ t(`agents.agentsView.ignoreOuterSpaces`) }}
        </button>
    </p>
</template>
