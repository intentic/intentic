<!-- One place apps run, as an Apps lane: the sandbox or one of the owner's computers. On its card, the programs installed
     there (its dock), then what runs there, then what can be started there. Its head says only the exception: a computer
     that cannot take a run now, and why. Picked in the index it stands alone, unfolded, and a computer also lists the apps
     set up for another one that could start here. -->
<script setup lang="ts">
import { Icon, RowGroup, RowNote, toneInk, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, ref } from "vue";
import AppDock from "./apps/AppDock.vue";
import { blockWords, placeGlyph, placeName } from "./apps/appWords";
import { appPlaceOfLane } from "./apps/nativeApps";
import { APPS_STATE } from "./apps/useNativeApps";
import RunBadge from "./RunBadge.vue";
import { runBadgeOf } from "./runBadge";
import RunHere from "./RunHere.vue";
import type { RunPlace } from "./runIndex";
import RunItemRow from "./RunItemRow.vue";

const t = useT();

const { place, showRepo, on } = defineProps<{
    place: RunPlace;
    /** Every repository is shown: rows name theirs, and among other lanes a long list of what could start folds. */
    showRepo: boolean;
    /**
     * The page it is on. `all`: every place whole, so a computer offers to run something. `alone`: this place by itself,
     * with everything that can start here listed. `part`: only what runs, needs somebody or was searched for.
     */
    on: `all` | `alone` | `part`;
}>();

const lane = computed(() => place.lane);
// The number its row in the index has, while what it counts is on this card. A search's answer is a part of that.
const badge = computed(() => (on === `part` ? undefined : runBadgeOf([lane.value])));

const apps = inject(APPS_STATE, undefined);
const appsState = computed(() => apps?.value);
const placeInfo = computed(() => apps?.value?.places.find((info) => info.place === appPlaceOfLane(lane.value.place)));

// What could start here, folded past a screenful: what runs leads, the rest is on request. Never folded to hide one row. A
// phone's screen is that small, and the places under this one were three of them away.
const { mobile } = useDevice();
const fold = computed(() => (mobile.value ? 3 : 8));
const unfolded = ref(false);
// Among every place, what waits for a computer that cannot take a run now is a count, not a column of disabled presses; by
// itself or searched for, it is named. A job waits for nothing, so it keeps its row.
const counted = computed(() => on === `all` && lane.value.block !== undefined);
const idle = computed(() => (counted.value ? lane.value.idle.filter(({ row }) => row?.job === true) : lane.value.idle));
const shownIdle = computed(() => (on === `all` && showRepo && !unfolded.value && idle.value.length > fold.value + 1 ? idle.value.slice(0, fold.value) : idle.value));
const hiddenIdle = computed(() => idle.value.length - shownIdle.value.length);
const waiting = computed(() => lane.value.idle.length - idle.value.length);
const elsewhere = computed(() => (on === `alone` ? lane.value.elsewhere : []));
const empty = computed(() => lane.value.active.length + idle.value.length + waiting.value + place.dock.length === 0 && lane.value.listError === undefined);
// With nothing of its own, a picked computer's card is the list of what it could run.
const onlyElsewhere = computed(() => empty.value && elsewhere.value.length > 0);
</script>

<template>
    <div class="flex flex-col gap-7" :data-run-lane="lane.place">
        <RowGroup>
            <template #label>
                <span class="inline-flex items-center gap-2"><Icon :name="placeGlyph(lane.place, appsState)" class="text-muted" />{{ placeName(lane.place) }}</span>
            </template>
            <template v-if="badge !== undefined || lane.block !== undefined || onlyElsewhere" #info>
                <RunBadge :badge="badge" />
                <span v-if="lane.block !== undefined || onlyElsewhere" class="ml-2 min-w-0 truncate text-2xs" :class="toneInk(lane.block === undefined || lane.block === `offline` ? `neutral` : `warning`)">
                    {{ lane.block === undefined ? t(`run.view.elsewhere`) : blockWords(lane.block) }}
                </span>
            </template>
            <template v-if="lane.device !== undefined && (on === `all` || lane.block !== undefined)" #actions><RunHere :lane="lane" :show-repo="showRepo" /></template>

            <AppDock v-if="place.dock.length > 0 && appsState !== undefined" :items="place.dock" :place="placeInfo" :state="appsState" />
            <RunItemRow v-for="item in lane.active" :key="item.key" :place="lane.place" :block="lane.block" :item="item" :show-repo="showRepo" />
            <RunItemRow v-for="item in shownIdle" :key="item.key" :place="lane.place" :block="lane.block" :item="item" :show-repo="showRepo" />
            <RowNote v-if="hiddenIdle > 0" variant="action" icon="chevron-down" :label="t(`run.view.showMore`, { count: hiddenIdle })" @click="unfolded = true" />
            <RowNote v-if="lane.listError !== undefined" icon="exclamation-triangle" tone="warning">
                {{ t(`run.view.listFailed`, { device: lane.place, reason: lane.listError }) }}
            </RowNote>
            <RowNote v-if="waiting > 0">{{ t(`run.view.waiting`, { count: waiting }, waiting) }}</RowNote>
            <template v-else-if="onlyElsewhere">
                <RunItemRow v-for="item in elsewhere" :key="item.key" :place="lane.place" :block="lane.block" :item="item" :show-repo="showRepo" />
            </template>
            <RowNote v-else-if="empty" variant="empty">{{ t(`run.view.nothingHere`) }}</RowNote>
        </RowGroup>

        <RowGroup v-if="elsewhere.length > 0 && !onlyElsewhere" :label="t(`run.view.elsewhere`)">
            <RunItemRow v-for="item in elsewhere" :key="item.key" :place="lane.place" :block="lane.block" :item="item" :show-repo="showRepo" />
        </RowGroup>
    </div>
</template>
