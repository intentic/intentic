<!-- A tile card's whole face (AgentCard, boardGrid.ts `CardFit`): how many agents it started or its title's initials, in a ring of
     its checklist's items. Every wider card starts with a mark instead (CardLead). -->
<script setup lang="ts">
import { SegmentRing } from "@intentic/ui";
import { computed } from "vue";
import type { TileRim } from "../../../../../models/agent-status/agentStatus-lanes";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import type { ChildTally } from "../../../../../parts/fleet/childCount";
import IdentityTile from "../../../../../parts/capabilities/IdentityTile.vue";

const { stacked = false, title } = defineProps<{
    agent: FleetAgent;
    rim: TileRim;
    // How many agents it started, counted inside the disc (useChildCount).
    family: ChildTally | undefined;
    // The card of an automation's or an extension's runs (extensionRuns.stackTitleOf): its disc draws what opened it (the
    // watch's eye, the schedule's clock, the extension's glyph), the one mark left on its face that it is no person's
    // work. Its riders are its own earlier runs, which the tray counts when it opens, not agents it started.
    stacked?: boolean;
    title: string;
}>();
// The first letter or digit of the title's first two words: "Add Stripe checkout" is AS.
const initials = computed(() =>
    title
        .split(/\s+/u)
        .map((word) => word.match(/[\p{L}\p{N}]/u)?.[0] ?? ``)
        .filter((letter) => letter !== ``)
        .slice(0, 2)
        .join(``)
        .toUpperCase(),
);
</script>

<template>
    <!-- What it counts and measures is in the card's peek, which pointing here raises (`data-peek-at`, peek.ts). -->
    <span data-peek-at="facts" class="relative flex h-7 w-7 shrink-0 items-center justify-center rounded-full">
        <!-- A tick per checklist item, the one in hand part-lit (blue while it asks you), and the session's ending as a bead at 12 o'clock, closed once it is finished (`tileRim`); `size-full` so it scales with the rem-sized tile under a larger browser font instead of the glyph spilling onto it. -->
        <SegmentRing v-bind="rim.ring" :size="28" :stroke="1.5" class="absolute inset-0 size-full" :class="rim.tone" />
        <IdentityTile :session="agent" :children="stacked ? undefined : (family ?? null)" :initials="initials" class="h-5.5 w-5.5 text-sm" />
        <!-- What a tile card pins to its ring: the dot saying it asks for the reader. -->
        <slot />
    </span>
</template>
