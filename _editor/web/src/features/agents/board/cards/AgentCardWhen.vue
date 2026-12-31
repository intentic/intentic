<script setup lang="ts">
import { formatElapsed } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import AgentCardDate from "../../../../parts/fleet/AgentCardDate.vue";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import type { CardClock } from "./cardClock";

// The header corner's "when", one reading per card in one place: how long the turn has run, or how long since the model
// last answered (since it was filed, on an archived card). A running card says it runs by the ticking elapsed and its
// blade (AgentCard), so the corner spends no spinner on it, and what it is doing right now is the peek's to say, in words
// or as a glyph: it names a step the reader rarely needs, and took the title's room on every running card. The elapsed is
// its largest unit alone, as short as the settled ages beside it; the peek has it to the second (CardPeek).
// It leads the corner, left of the badges, which keep together.

const { agent, clock, activityText } = defineProps<{
    agent: FleetAgent;
    clock: CardClock;
    activityText: string | undefined;
}>();

const t = useT();
const { corner, now, answered } = clock;
// Computed, so a tick that leaves the words as they were redraws nothing.
const ran = computed(() => (agent.startedAt === undefined ? undefined : formatElapsed((now.value - agent.startedAt) / 1000, { units: 1 })));
</script>

<template>
    <!-- What it is doing is said to a screen reader alone; the elapsed runs from the turn's start. -->
    <span
        v-if="corner === `working`"
        class="shrink-0 text-2xs font-medium text-link"
        data-card-when="working"
    >
        <span class="sr-only">{{ activityText ?? t(`ui.status.working`) }}</span>
        <span v-if="ran !== undefined" class="tabular-nums">{{ ran }}</span>
    </span>
    <!-- Filed away: the box says so, its age counts from when it left the board. -->
    <span
        v-else-if="corner === `archived` && agent.archivedAt !== undefined"
        class="inline-flex shrink-0 items-baseline gap-1 text-2xs text-subtle"
        data-card-when="archived"
    >
        <Icon name="archive" class="shrink-0 text-2xs" />
        <span class="tabular-nums"><AgentCardDate :at="agent.archivedAt" /></span>
    </span>
    <span v-else-if="corner === `answered`" class="shrink-0 text-2xs tabular-nums text-subtle" data-card-when="answered">
        <AgentCardDate :at="answered" />
    </span>
</template>
