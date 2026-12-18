<script setup lang="ts">
import type { FleetAgent } from "../../models/fleet/useAgents-fleet";
import { useLandingLine } from "./landingLine";

// A card's "Landing…" with the land's elapsed (landingLine.ts), in a component of its own so the clock's tick redraws
// these words and never the card around them (cardClock.ts).
const { agent } = defineProps<{ agent: Pick<FleetAgent, "status" | "landingSince"> }>();
const line = useLandingLine(() => agent);
</script>

<template>{{ line }}</template>
