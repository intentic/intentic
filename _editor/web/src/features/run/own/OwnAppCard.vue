<!-- What an app of the reader's own repositories opens to, over its icon or in a phone's sheet: what it is, every place it is
     up, on its way or fallen over with what can be done there, then where else it can be started, a press for each. -->
<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, useId } from "vue";
import { RUN_ACTIONS } from "../runActions";
import { useRunItem } from "../useRunItem";
import { type OwnApp, spotIdle } from "./ownApps";
import OwnAppSpot from "./OwnAppSpot.vue";
import OwnRunChoice from "./OwnRunChoice.vue";

const t = useT();

const { app } = defineProps<{
    app: OwnApp;
    /** A sheet heads itself with the app's name. */
    titled: boolean;
}>();

const actions = inject(RUN_ACTIONS)!;
// The same in every place, so any of its spots says them.
const { name, row, about } = useRunItem({ place: () => app.spots[0].place, item: () => app.spots[0].item }, actions);
const repo = computed(() => app.spots[0].item.repo);
const going = computed(() => app.spots.filter((spot) => !spotIdle(spot)));
const choices = computed(() => app.spots.filter(spotIdle));
const heading = useId();
</script>

<template>
    <div class="flex flex-col gap-3">
        <div class="flex flex-col gap-1">
            <p v-if="titled || repo !== undefined || row?.isolated" class="flex min-w-0 items-baseline gap-2">
                <span v-if="titled" class="min-w-0 truncate text-sm font-medium text-content">{{ name }}</span>
                <span v-if="repo !== undefined" class="shrink-0 text-2xs text-subtle">{{ repo }}</span>
                <span v-if="row?.isolated" class="shrink-0 text-2xs text-subtle"><Icon name="shield" class="mr-1" />{{ t(`run.view.isolated`) }}</span>
            </p>
            <p v-if="about !== undefined" class="text-xs text-muted">{{ about }}</p>
        </div>
        <OwnAppSpot v-for="spot in going" :key="spot.place" :spot="spot" />
        <div v-if="choices.length > 0" class="flex flex-col gap-1.5" role="group" :aria-labelledby="choices.length > 1 ? heading : undefined">
            <p v-if="choices.length > 1" :id="heading" class="text-2xs text-subtle">{{ t(`run.view.runOnHeading`) }}</p>
            <div class="flex flex-wrap items-center gap-1">
                <OwnRunChoice v-for="(spot, at) in choices" :key="spot.place" :spot="spot" :lead="at === 0 && going.length === 0" :only="choices.length === 1" />
            </div>
        </div>
        <!-- At rest everywhere, what it would run is asked of the first place it can. -->
        <OwnAppSpot v-if="going.length === 0" :spot="app.spots[0]" />
    </div>
</template>
