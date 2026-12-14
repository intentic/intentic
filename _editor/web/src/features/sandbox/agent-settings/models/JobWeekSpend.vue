<script setup lang="ts">
import type { ModelRole } from "@intentic/sandbox-contract/models/model-roles";
import { formatMoney } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject } from "vue";
import { jobSpendIn, todayUtc, windowFor } from "../../usage/usageChart";
import { useUsage } from "../../usage/useUsage";
import { JOB_SPEND_ROWS } from "./jobState";

// What a job spent over the last seven UTC days, read off the spend ledger the Usage tab reads (one query, whichever
// job asks), so the owner choosing a job's setup sees what it costs there. Nothing for a job that ran none.

const t = useT();

const { role } = defineProps<{ role: ModelRole }>();

const { rows } = inject(JOB_SPEND_ROWS, useUsage)();
const week = computed(() => jobSpendIn(rows.value, role, windowFor(`7d`, todayUtc())));
// A cost with an unpriced turn in it is a floor, marked as the Usage tab marks one.
const cost = computed(() => (week.value === undefined ? `` : `${week.value.costKnown ? `` : `≥ `}${formatMoney(week.value.costUsd)}`));
</script>

<template>
    <p v-if="week !== undefined" class="text-2xs tabular-nums text-muted">
        {{ t(`sandbox.agentModels.weekSpend`, { count: week.turns, cost }, week.turns) }}
    </p>
</template>
