<script setup lang="ts">
import type { ResultsBeside, ResultTally } from "@intentic/sandbox-contract/schemas/results";
import { formatPercent } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

// How the conversations that used a skill or opened a note turned out for their person, as the fact beside it: how often
// the first answer was right, of how many, and the same figure over all conversations to read it by.

const t = useT();

const { results } = defineProps<{ results: ResultsBeside }>();

const share = ({ right, judged }: ResultTally): string => formatPercent((right / judged) * 100, 0);
</script>

<template>
    <span class="block text-content">{{ t(`sandbox.results.rightFirst`, { percent: share(results.own) }) }}</span>
    <span class="block text-xs text-muted">{{ t(`sandbox.results.ofConversations`, { count: results.own.judged, all: share(results.all) }, results.own.judged) }}</span>
</template>
