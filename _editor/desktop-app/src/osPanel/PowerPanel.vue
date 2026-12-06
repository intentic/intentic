<script setup lang="ts">
import type { IntenticOsBarStatus } from "@intentic/sandbox-contract/schemas/intentic-os";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { batteryOf } from "./osPanel";

// THE BATTERY, in the system bar's panel under its sign: how full it is, as a number and a bar, and what it is doing
// (charging, full, running down, running low). Nothing here is a setting; it is what a glance at a laptop's battery
// asks. Drawn from the bar's own reading, which the app pushes every few seconds while the panel is up.

const t = useT();
const { status } = defineProps<{ status: IntenticOsBarStatus | undefined }>();

const battery = computed(() => batteryOf(status?.power));
const charging = computed(() => battery.value?.state === `charging` || battery.value?.state === `full`);
const low = computed(() => battery.value?.state === `low`);
const stateWord = computed(() => {
    const state = battery.value?.state;
    return state === undefined || state === `unknown` ? undefined : t(`desktop.os.power.${state}`);
});
</script>

<template>
    <section class="flex flex-col gap-3">
        <header class="flex items-start gap-2.5 text-sm">
            <Icon :name="charging ? `bolt` : `battery`" class="shrink-0" :class="low ? `text-warning` : `text-link`" />
            <div class="min-w-0 flex-1">
                <h2 class="text-sm leading-tight font-semibold">{{ t(`desktop.os.power.title`) }}</h2>
                <p v-if="stateWord" class="mt-1 text-xs" :class="low ? `text-warning` : `text-muted`">{{ stateWord }}</p>
            </div>
            <span v-if="battery" class="shrink-0 text-lg leading-none font-semibold tabular-nums">{{
                t(`desktop.os.power.percent`, { percent: battery.percent })
            }}</span>
        </header>
        <div
            v-if="battery"
            class="h-1.5 overflow-hidden rounded-full bg-content/10"
            role="meter"
            aria-valuemin="0"
            aria-valuemax="100"
            :aria-valuenow="battery.percent"
            :aria-label="t(`desktop.os.power.level`)"
        >
            <div
                class="h-full rounded-full"
                :class="low ? `bg-warning` : charging ? `bg-success` : `bg-link`"
                :style="{ width: `${battery.percent}%` }"
            />
        </div>
        <p v-else class="text-2xs text-subtle">{{ t(`desktop.os.power.unread`) }}</p>
    </section>
</template>
