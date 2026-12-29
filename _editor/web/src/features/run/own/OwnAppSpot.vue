<!-- An app on one place, on its card: where, what it does there now and since when, everything it takes there as a button
     each, and behind Details what it runs and its log. A failure's log is open already: it is what the reader came for. -->
<script setup lang="ts">
import { Button, Icon, toneDot, toneInk, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, onBeforeUnmount } from "vue";
import { blockWords, placeGlyph, placeName } from "../apps/appWords";
import { APPS_STATE } from "../apps/useNativeApps";
import { RUN_ACTIONS } from "../runActions";
import RunItemDetails from "../RunItemDetails.vue";
import { useRunItem } from "../useRunItem";
import { type AppSpot, spotFailed } from "./ownApps";
import { useSpotPresses } from "./useSpotPresses";

const t = useT();

const { spot } = defineProps<{ spot: AppSpot }>();

const actions = inject(RUN_ACTIONS)!;
const apps = inject(APPS_STATE, undefined);
const of = useRunItem({ place: () => spot.place, item: () => spot.item }, actions);
const { state, built, facts, job, open, opens } = of;
const presses = useSpotPresses(of, () => spot.block, actions);
const blocked = computed(() => (spot.block === undefined || job.value ? undefined : blockWords(spot.block)));

if (spotFailed(spot)) {
    open.value = true;
}
// The log is followed only while somebody is reading it.
onBeforeUnmount(() => {
    if (open.value) {
        open.value = false;
    }
});
</script>

<template>
    <div class="flex flex-col gap-2" :data-own-spot="spot.place">
        <div v-if="state !== undefined" class="flex flex-col gap-0.5 text-xs">
            <p class="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                <span class="flex min-w-0 items-center gap-1.5 text-content"><Icon :name="placeGlyph(spot.place, apps)" class="shrink-0 text-muted" /><span class="truncate">{{ placeName(spot.place) }}</span></span>
                <span class="flex items-center gap-1.5" :class="toneInk(state.tone)"><span :class="toneDot(state.tone, `size-1.5 rounded-full`)" aria-hidden="true" />{{ state.words }}</span>
                <span v-if="built?.warns !== undefined" v-tooltip="built.tip" :class="toneInk(`warning`)">{{ built.warns }}</span>
                <span v-if="blocked !== undefined" class="text-subtle">{{ blocked }}</span>
            </p>
            <p v-if="facts !== undefined" class="text-2xs text-muted">{{ facts }}</p>
        </div>
        <div v-if="state !== undefined && presses.length > 0" class="-ml-px flex flex-wrap items-center gap-1">
            <Button
                v-for="press in presses"
                :key="press.id"
                size="small"
                :tier="press.tier"
                :label="press.label"
                :aria-label="press.says"
                :title="press.tip"
                :disabled="press.disabled"
                :loading="press.loading"
                @click="press.run($event.currentTarget)"
            />
        </div>
        <template v-if="opens">
            <button type="button" class="self-start" :class="ui.textButton({ tone: `quiet` })" :aria-expanded="open" @click="open = !open">
                {{ t(`run.apps.details`) }}<Icon name="chevron-down" class="text-3xs transition-transform" :class="open ? `rotate-180` : ``" />
            </button>
            <RunItemDetails v-if="open" :of="of" />
        </template>
    </div>
</template>
