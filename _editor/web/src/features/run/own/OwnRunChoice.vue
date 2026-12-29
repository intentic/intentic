<!-- One place an app at rest can be started on, as the press that starts it there: the computer's name among several, the
     whole of it when there is one. One that takes no run now says why, and where that is changed. -->
<script setup lang="ts">
import { Button, Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../lib/routes/links";
import { blockWords, placeGlyph, placeName } from "../apps/appWords";
import { APPS_STATE } from "../apps/useNativeApps";
import { RUN_ACTIONS } from "../runActions";
import { SANDBOX } from "../runRows";
import { useRunItem } from "../useRunItem";
import type { AppSpot } from "./ownApps";
import { useSpotPresses } from "./useSpotPresses";

const t = useT();

const { spot, lead, only } = defineProps<{
    spot: AppSpot;
    /** Where a press without a thought should go: the first of them, while the app is up nowhere. */
    lead: boolean;
    /** The only choice there is, so no heading says what a press does. */
    only: boolean;
}>();

const actions = inject(RUN_ACTIONS)!;
const apps = inject(APPS_STATE, undefined);
const presses = useSpotPresses(useRunItem({ place: () => spot.place, item: () => spot.item }, actions), () => spot.block, actions);
const press = computed(() => presses.value.find(({ id }) => id === `run`));
const label = computed(() => {
    if (!only) {
        return placeName(spot.place);
    }
    return spot.place === SANDBOX ? t(`run.view.runInTheSandbox`) : t(`run.view.runOnPlace`, { place: spot.place });
});
</script>

<template>
    <Button
        v-if="press !== undefined"
        size="small"
        :tier="lead ? `boring` : `quiet`"
        :label="label"
        :aria-label="press.says"
        :title="press.tip"
        :disabled="press.disabled"
        :loading="press.loading"
        :data-own-run="spot.place"
        @click="press.run($event.currentTarget)"
    >
        <template #icon><Icon :name="only ? `play` : placeGlyph(spot.place, apps)" class="mr-1.5 text-2xs" /></template>
    </Button>
    <span v-else-if="spot.block !== undefined" class="flex flex-wrap items-center gap-x-1.5 text-xs text-muted">
        <Icon :name="placeGlyph(spot.place, apps)" class="text-2xs" />{{ placeName(spot.place) }}
        <span class="text-subtle">{{ blockWords(spot.block) }}</span>
        <RouterLink v-if="spot.block !== `offline`" :to="here(page.capabilities(spot.place))" :class="ui.textButton()">{{ t(`run.view.openCard`) }}</RouterLink>
    </span>
</template>
