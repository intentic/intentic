<script setup lang="ts">
import type { Tip } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, useTemplateRef } from "vue";
import MoveProgressLine from "../placement/MoveProgressLine.vue";
import MoveToPicker from "../placement/MoveToPicker.vue";
import type { MoveTo } from "../placement/useMoveTo";
import OverviewSettingRow from "./row/OverviewSettingRow.vue";
import OverviewValue from "./row/OverviewValue.vue";
import type { SandboxPlacement } from "./placement";

// WHERE THE SANDBOX RUNS, AND THE PRESS THAT MOVES IT (2026-12-10). The rail's corner mark in words: the machine spelled
// out, its region or host on the hover card where there is one. On one of the owner's computers that another of them
// could take it on, the value itself is the press (edit where read): the board's "Move to…" picker opens on it, and the
// strip under the card says the move before "Move it" (useMoveTo.ts). A cloud sandbox says where it runs and offers no
// move; one whose computer could move it and cannot now says why on hover; a move under way is said under the value.

const t = useT();

const { placement, moveTo, slug, movable } = defineProps<{
    placement: SandboxPlacement;
    moveTo: MoveTo;
    /** The sandbox's slug on its computer: the one serving this page. */
    slug: string | undefined;
    /** The reader may act on its devices (maintainer and up, as every device op). */
    movable: boolean;
}>();

const offer = computed(() => (placement.kind === `cloud` || !movable ? { kind: `absent` as const } : moveTo.offerOf(slug)));
const run = computed(() => (slug === undefined ? undefined : moveTo.move.runOf(slug)));
// The hover card says what refines the place, and why a move is held where one is.
const tip = computed((): Tip | undefined => {
    if (offer.value.kind === `held`) {
        return { ...placement.tip, note: offer.value.why };
    }
    return placement.tip.rows === undefined ? undefined : placement.tip;
});

const value = useTemplateRef<InstanceType<typeof OverviewValue>>(`value`);
const offered = computed(() => offer.value.kind === `offered`);
const press = (): void => {
    if (slug !== undefined && offered.value) {
        moveTo.openPicker(slug, value.value?.pressed ?? undefined);
    }
};
</script>

<template>
    <OverviewSettingRow data-overview="placement" :icon="placement.icon" :label="t(`sandbox.sandboxOverview.runsOn`)">
        <OverviewValue
            ref="value"
            :text="placement.label"
            :tip="tip"
            :mark="offered ? `arrow-right` : undefined"
            :verb="t(`sandbox.placement.runsOnMove`)"
            :aria-haspopup="offered ? `menu` : undefined"
            :aria-expanded="offered ? moveTo.picker.open.value : undefined"
            @click="press"
        />
        <MoveToPicker v-if="offered" :move-to="moveTo" cross="start" />
        <template v-if="run" #below><MoveProgressLine :run="run" class="w-full" @dismiss="moveTo.move.dismiss(slug ?? ``)" /></template>
    </OverviewSettingRow>
</template>
