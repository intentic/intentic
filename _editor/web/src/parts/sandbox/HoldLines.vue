<!-- WHAT A RESTART THAT WAITS FOR A QUIET MOMENT WAITS FOR, one line each: the people and the work it will not interrupt.
     The update that takes itself, a rebuild asked to wait and a checkout rebuild's restart wait for the same things. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import type { HoldLine } from "../../models/sandbox/quiet/holdLines";

defineProps<{ lines: readonly HoldLine[] }>();

const t = useT();
</script>

<template>
    <ul class="flex flex-col gap-1" :aria-label="t(`sandbox.autoUpdate.waitingFor`)">
        <li v-for="line in lines" :key="line.kind" class="flex items-center gap-1.5 text-2xs text-muted">
            <Icon :name="line.icon" class="shrink-0 text-subtle" aria-hidden="true" />
            <span class="min-w-0">{{ line.text }}</span>
        </li>
    </ul>
</template>
