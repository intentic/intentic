<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import type { Span } from "../../device/intenticOs/usage/usage";
import type { Trouble } from "../../device/intenticOs/usage/usageTroubles";
import { detailOfTrouble, titleOfTrouble } from "./usageWords";

// WHETHER SOMETHING IS WRONG, before any figure: that nothing ran short, or what did, worst first.

const t = useT();
const { troubles, span, now } = defineProps<{ troubles: readonly Trouble[]; span: Span; now: number }>();
</script>

<template>
    <ul class="flex min-w-0 flex-col gap-1 text-sm">
        <li v-if="troubles.length === 0" class="flex items-center gap-2" data-verdict="fine">
            <Icon name="check-circle" class="shrink-0 text-success" />
            <span class="font-medium">{{ span === `hour` ? t(`desktop.os.usage.fine`) : t(`desktop.os.usage.wasFine`) }}</span>
        </li>
        <li v-for="trouble in troubles" :key="titleOfTrouble(t, trouble)" class="flex items-center gap-2" :data-verdict="trouble.kind">
            <Icon name="exclamation-circle" class="shrink-0 text-warning" />
            <span class="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <span class="font-medium">{{ titleOfTrouble(t, trouble) }}</span>
                <span class="text-xs text-muted tabular-nums">{{ detailOfTrouble(t, trouble, now) }}</span>
            </span>
        </li>
    </ul>
</template>
