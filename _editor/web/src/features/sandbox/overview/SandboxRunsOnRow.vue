<script setup lang="ts">
import { Icon, type Tip } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, useTemplateRef } from "vue";
import MoveProgressLine from "../placement/MoveProgressLine.vue";
import MoveToPicker from "../placement/MoveToPicker.vue";
import type { MoveTo } from "../placement/useMoveTo";
import OverviewSettingRow from "./OverviewSettingRow.vue";
import { EDITABLE_VALUE } from "./overviewLook";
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

const value = useTemplateRef<HTMLButtonElement>(`value`);
const press = (): void => {
    if (slug !== undefined) {
        moveTo.openPicker(slug, value.value ?? undefined);
    }
};
</script>

<template>
    <OverviewSettingRow data-overview="placement" brief :label="t(`sandbox.sandboxOverview.runsOn`)">
        <button
            v-if="offer.kind === `offered`"
            ref="value"
            type="button"
            :class="EDITABLE_VALUE"
            aria-haspopup="menu"
            :aria-expanded="moveTo.picker.open.value"
            v-tooltip.top="tip"
            @click="press"
        >
            <span class="flex min-w-0 items-center gap-1.5 [overflow-wrap:anywhere]">
                <Icon :name="placement.icon" class="shrink-0 text-2xs text-subtle" />{{ placement.label }}
                <Icon name="arrow-right" class="shrink-0 text-2xs text-subtle opacity-60 transition-opacity group-hover/value:opacity-100" aria-hidden="true" />
            </span>
            <span class="sr-only">{{ t(`sandbox.placement.runsOnMove`) }}</span>
        </button>
        <!-- Not FIXED_VALUE: its column's `items-start` also offsets a glyph (utilities.css), and this is a row. -->
        <span v-else class="flex min-w-0 items-center gap-1.5 py-1 [overflow-wrap:anywhere]" v-tooltip.top="tip">
            <Icon :name="placement.icon" class="shrink-0 text-2xs text-subtle" />{{ placement.label }}
        </span>
        <MoveProgressLine v-if="run" :run="run" class="w-full" @dismiss="moveTo.move.dismiss(slug ?? ``)" />
        <MoveToPicker v-if="offer.kind === `offered`" :move-to="moveTo" cross="start" />
    </OverviewSettingRow>
</template>
