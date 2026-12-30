<!-- A stack's figures on its title row (AgentCard), after the title's words, or not at all: a second row holding nothing but
     them doubled the card. Its diff first, then its geek metrics, each only where it fits whole beside what is before it,
     and the metrics only once the diff fits. The slot grows into what the title leaves, and the figures follow a
     zero-width, full-height first item, so one that does not fit wraps onto the slot's second line below the clip, which
     the slot's one-line height hides, and everything after it goes with it. Never cut, since a cut number reads as a
     different one; the card's peek names both either way (peekFigures.ts). The negative margin takes back the row's gap,
     so a slot drawn empty costs the title nothing. -->
<script setup lang="ts">
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import SessionMetrics from "../../../metrics/SessionMetrics.vue";
import CardDiff from "./CardDiff.vue";

defineProps<{ agent: FleetAgent; receipt: boolean }>();
</script>

<template>
    <span class="-ml-2.5 flex h-5.5 min-w-0 flex-1 basis-0 flex-wrap content-start items-center justify-end self-start overflow-hidden text-2xs text-subtle">
        <span class="h-full w-0 shrink-0" />
        <CardDiff :agent="agent" :receipt="receipt" class="ml-2.5 h-5.5 leading-5.5" />
        <!-- Only for a card of this box, as on the facts line: another box's reading never names it. -->
        <SessionMetrics v-if="agent.sandboxId === undefined" :card="agent.id" class="ml-2.5 h-5.5" />
    </span>
</template>
