<!-- A pane of the open sandbox's answers: the kit's FreshnessFrame, whose word that they are old goes to the notification lane (staleAnswers.ts). -->
<script setup lang="ts">
import { FreshnessFrame, type StaleAnswer } from "@intentic/ui";
import { onBeforeUnmount, shallowRef } from "vue";
import { lostAt } from "../../client/sandbox/freshness/queryFreshness";
import { reportStaleAnswer } from "./staleAnswers";

// `quiet`: mounted but out of sight (a hidden tab, a page something covers), so its answers' age is nobody's to read.
const { quiet = false } = defineProps<{ quiet?: boolean }>();

const stale = shallowRef<StaleAnswer>();
onBeforeUnmount(reportStaleAnswer(() => (quiet ? undefined : stale.value)));
</script>

<template>
    <FreshnessFrame :lost-at="lostAt" @stale="stale = $event"><slot /></FreshnessFrame>
</template>
