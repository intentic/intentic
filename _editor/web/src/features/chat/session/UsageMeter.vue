<script setup lang="ts">
import { sameGates } from "@intentic/sandbox-contract/models/plan-pools";
import { placeAnchored, type Placement, type Side, useHoverIntent } from "@intentic/ui";
import { computed, type CSSProperties, nextTick, onBeforeUnmount, ref } from "vue";
import { meterFill, meterTint, meterTrack, spendablePools, usageTone } from "../../../models/providers/usage/usageStatus";
import { usageDetail } from "../../../models/providers/usage/usageNotes";
import type { AccountHeadroom } from "../../../models/providers/capacity/heardRunOut";
import UsageCard from "./UsageCard.vue";

// Usage meter, shared by the composer chip, model picker and Agent tab rows, and the card it opens (UsageCard). Plan
// usage is always a draining bar, the same one the capacity rail and the card draw; a ring means context, never an
// allowance. The inline meter stacks one hairline per limit the next turn spends (weekly first, then the 5-hour
// session), so a roomy session can't hide a spent week. The card opens on the side its row asks for (`flank`), above
// where a flank has no room. Teleported into the anchor's own window; sr-only text beside the bars
// repeats it for screen readers.

const { headroom, flank = `right` } = defineProps<{
    headroom: AccountHeadroom;
    // Own spend on this account, e.g. '14 turns · 2.1M/40k · $3.12'; reference, so it rides the card, not the row.
    activity?: string;
    // Which way the card spills, away from the rest of the row: `top` for a meter at a wide row's end, where either flank
    // would cover the row's own name. Flips only when its side lacks room.
    flank?: Side;
}>();

// The limits the binding one stands among: every one gating all models, or its whole family (Google's Gemini week and
// five hours), then the binding one itself where it is a slice of that. A reading with every limit reset draws one full
// bar, since no bars at all is what unmeasured looks like; one with nothing for the model asked about draws an empty one.
const bars = computed<readonly (number | undefined)[]>(() => {
    const { binding } = headroom;
    if (headroom.unmetered !== undefined) {
        return [undefined];
    }
    const shown = spendablePools(headroom.pools).filter(
        (pool) => pool.gates === `all` || pool.id === binding?.id || (binding !== undefined && pool.group === binding.group && sameGates(pool.gates, binding.gates)),
    );
    return shown.length === 0 ? [headroom.percent] : shown.map((pool) => pool.percent);
});

const GAP = 8; // px between the meter and the card: the arrow's height
const EDGE = 8; // px of the window kept clear on every side
// Long enough to skip a pass-by sweep across a column of meters, short enough a deliberate hover feels instant.
const hover = useHoverIntent({ open: 120 });

const anchor = ref<HTMLElement>();
const box = ref<HTMLElement>();
const open = hover.shown;
// Undefined until measured; parked off-screen until then so it doesn't flash at the window's origin on open.
const placement = ref<Placement>();

const style = computed<CSSProperties>(() =>
    placement.value === undefined
        ? { transform: `translate(-200vw, -200vh)` }
        : {
              left: `${Math.round(placement.value.left)}px`,
              top: `${Math.round(placement.value.top)}px`,
              "--ui-anchored-arrow": `${Math.round(placement.value.arrow)}px`,
          },
);

const reposition = (): void => {
    const el = box.value;
    const host = anchor.value;
    const view = host?.ownerDocument.defaultView;
    if (el === undefined || host === undefined || view === null || view === undefined) {
        return;
    }
    const rect = host.getBoundingClientRect();
    const size = el.getBoundingClientRect();
    // Sideways when either flank fits; placeAnchored flips only if needed. Above is the fallback, not the default.
    const beside = Math.max(rect.left, view.innerWidth - rect.right) >= size.width + GAP + EDGE;
    placement.value = placeAnchored({
        anchor: rect,
        box: size,
        view: { width: view.innerWidth, height: view.innerHeight },
        side: beside ? flank : `top`,
        cross: `center`,
        gap: GAP,
        edge: EDGE,
    });
};

// Scroll/resize listeners arm on the anchor's own document/window, so they disarm correctly even if it moved.
let armed: { readonly doc: Document; readonly view: Window } | undefined;

const hide = (): void => {
    hover.hide();
    if (armed !== undefined) {
        armed.doc.removeEventListener(`scroll`, hide, true);
        armed.view.removeEventListener(`resize`, hide);
        armed = undefined;
    }
    placement.value = undefined;
};

const reveal = async (): Promise<void> => {
    await nextTick(); // the card exists, and has a size: only after this render
    reposition();
    const doc = anchor.value?.ownerDocument;
    const view = doc?.defaultView;
    if (doc === undefined || view === null || view === undefined || armed !== undefined) {
        return;
    }
    doc.addEventListener(`scroll`, hide, true); // capture: it is the scrolling ANCESTOR that fires
    view.addEventListener(`resize`, hide);
    armed = { doc, view };
};

const show = (): void => hover.enter(() => void reveal());

onBeforeUnmount(hide);
</script>

<template>
    <!-- The anchor includes whatever rides beside the meter (the chip's percentage), so hovering it opens the card. -->
    <span ref="anchor" class="inline-flex items-center gap-1" @mouseenter="show" @mouseleave="hide" @pointerdown="hide">
        <!-- Drains like every allowance meter: the fill is what is left, and a spent pool tints its empty track. -->
        <span class="inline-flex w-4 shrink-0 flex-col gap-0.5" aria-hidden="true">
            <span
                v-for="(percent, index) in bars"
                :key="index"
                class="block h-0.75 overflow-hidden rounded-full"
                :class="percent === undefined ? `bg-content/10` : meterTrack(percent)"
            >
                <span
                    v-if="percent !== undefined"
                    class="ui-meter-fill block h-full rounded-full"
                    :class="usageTone(percent)"
                    :style="{ width: `${meterFill(percent)}%`, ...meterTint(percent) }"
                />
            </span>
        </span>
        <slot />
        <!-- The bars are aria-hidden and a pointer-only card never reaches a screen reader, so it's spoken here instead. -->
        <span class="sr-only">{{ activity ? `${usageDetail(headroom)} ${activity}.` : usageDetail(headroom) }}</span>

        <Teleport v-if="open && anchor !== undefined" :to="anchor.ownerDocument.body">
            <!-- aria-hidden: the sr-only line already says this; pointer-events-none: never eat the hover that raised it. -->
            <div
                ref="box"
                class="ui-anchored pointer-events-none z-[1200]"
                :class="`ui-anchored-${placement?.side ?? flank}`"
                :style="style"
                aria-hidden="true"
            >
                <UsageCard :headroom="headroom" :activity="activity" />
            </div>
        </Teleport>
    </span>
</template>
