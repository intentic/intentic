<script setup lang="ts">
import type { FleetAgent } from "../../models/fleet/useAgents-fleet";
import { useChildCount } from "./childCount";

// The family count as a chip among a card's facts (CardFacts) or on a row (the board's, the chat rail's): a number in a line
// already drawn changes no height. A tile card, which has no line, wears it in its ring instead (CardRing).
const props = defineProps<{
    agent: FleetAgent;
    // The total alone, its ink saying that some work: on a board card's facts line "3/8" took the room of the login.
    brief?: boolean;
}>();
const count = useChildCount(() => props.agent);
</script>

<template>
    <span
        v-if="count !== undefined"
        v-tooltip.top="count.hint"
        role="img"
        :aria-label="count.hint"
        class="inline-flex shrink-0 items-center gap-0.5 tabular-nums"
        :class="count.running > 0 ? `text-link` : ``"
    >
        <Icon :name="count.runs ? `history` : `subagents`" class="shrink-0 text-2xs" />{{ count.running > 0 && !brief ? `${count.running}/${count.total}` : count.total }}
    </span>
</template>
