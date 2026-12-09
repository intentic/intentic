<script setup lang="ts">
import { Icon, type IconName, InfoHint, toneTint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { LANE, SEGMENT } from "../../../components/explainerAtoms";
import type { Rung } from "./planLadder";

// The (i) beside "Cloud sandboxes": what a plan is and when a change bites. The plans themselves, read off the ladder
// (so the prices and hours are this platform's, never typed), the free one marked as one an account gets. Under them a
// month on a track: an upgrade switches at today with its one restart, a downgrade or a deletion holds the paid plan to
// the renewal date and switches there (planMoves.ts, tierDiskGrows). What stays through the restart is drawn as glyphs.

const t = useT();

const { ladder } = defineProps<{ ladder: readonly Rung[] }>();

// Where today and the renewal date sit on the month's track, as a share of its width.
const TODAY = 32;
const RENEWAL = 72;

// The two plans a move goes between: the cheapest and the dearest paid one, as the ladder names them.
const paid = computed(() => ladder.filter((rung) => !rung.free));
const low = computed(() => paid.value[0]?.name ?? ladder[0]?.name ?? ``);
const high = computed(() => paid.value.at(-1)?.name ?? low.value);

// What an upgrade's restart leaves alone: its files, chats, agents and address.
const STAYS: readonly IconName[] = [`file`, `comments`, `robot`, `globe`];

const FACTS = computed((): readonly { icon: IconName; text: string }[] => [
    { icon: `plus-circle`, text: t(`settings.plans.explainer.restOfMonth`) },
    { icon: `database`, text: t(`settings.plans.explainer.diskKept`) },
    { icon: `credit-card`, text: t(`settings.plans.explainer.oneBill`) },
]);

const OLD = `bg-line-strong text-content`;
const NEW = toneTint(`success`, `strong`, `border text-content`);
// A dashed guide down a track at a moment, so today and the renewal read across both lanes.
const GUIDE = `pointer-events-none absolute -inset-y-1 w-px border-l border-dashed border-content/40`;
const GLYPH = `grid size-5 shrink-0 place-items-center rounded-md border border-line-subtle bg-card text-2xs text-muted`;
</script>

<template>
    <InfoHint :label="t(`settings.plans.aboutPlans`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`settings.plans.explainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-3 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- The ladder, cheapest first. -->
                <div class="grid grid-cols-3 gap-1.5">
                    <span
                        v-for="rung in ladder"
                        :key="rung.id"
                        class="flex min-w-0 flex-col gap-0.5 rounded-md border border-line bg-card px-1.5 py-1"
                    >
                        <span class="truncate font-medium text-content">{{ rung.name }}</span>
                        <span class="truncate text-2xs text-content tabular-nums">{{ t(`settings.plans.perMonth`, { price: rung.priceUsd }) }}</span>
                        <span class="truncate text-[0.625rem] leading-tight text-subtle tabular-nums">{{
                            t(`settings.plans.explainer.hours`, { hours: rung.hours })
                        }}</span>
                        <span v-if="rung.free" class="flex min-w-0 items-start gap-1 text-[0.625rem] leading-tight text-subtle">
                            <Icon name="user" class="shrink-0" /><span class="min-w-0">{{ t(`settings.plans.explainer.onePerAccount`) }}</span>
                        </span>
                    </span>
                </div>

                <!-- A month: each lane's name over its plan before and after the move, all on one track, so the whole width
                     is the month even on a phone. -->
                <div class="flex flex-col gap-1 border-t border-line-subtle pt-3">
                    <span :class="LANE" class="flex items-center gap-1"><Icon name="arrow-up" />{{ t(`settings.plans.explainer.upgrade`) }}</span>
                    <span class="relative flex gap-px">
                        <span :class="[SEGMENT, OLD]" :style="{ width: `${TODAY}%` }">{{ low }}</span>
                        <span :class="[SEGMENT, NEW]" class="flex-1 gap-1"><Icon name="refresh" class="shrink-0" />{{ high }}</span>
                        <span :class="GUIDE" :style="{ left: `${TODAY}%` }" />
                        <span :class="GUIDE" :style="{ left: `${RENEWAL}%` }" />
                    </span>

                    <span :class="LANE" class="mt-1.5 flex items-center gap-1"
                        ><Icon name="arrow-down" />{{ t(`settings.plans.explainer.downgrade`) }}</span
                    >
                    <span class="relative flex gap-px">
                        <span :class="[SEGMENT, OLD]" :style="{ width: `${RENEWAL}%` }">{{ high }}</span>
                        <span :class="[SEGMENT, NEW]" class="flex-1">{{ low }}</span>
                        <span :class="GUIDE" :style="{ left: `${TODAY}%` }" />
                        <span :class="GUIDE" :style="{ left: `${RENEWAL}%` }" />
                    </span>

                    <!-- The moments the guides mark, under the track. -->
                    <span class="relative mt-1 h-3 text-[0.625rem] leading-none text-subtle">
                        <span class="absolute -translate-x-1/2 whitespace-nowrap" :style="{ left: `${TODAY}%` }">{{
                            t(`settings.plans.explainer.today`)
                        }}</span>
                        <span class="absolute -translate-x-1/2 whitespace-nowrap" :style="{ left: `${RENEWAL}%` }">{{
                            t(`settings.plans.explainer.renewal`)
                        }}</span>
                    </span>
                </div>

                <!-- The upgrade's one restart, and what it leaves alone. -->
                <div class="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-2xs text-muted">
                    <span class="flex items-center gap-1"
                        ><Icon name="refresh" class="text-subtle" />{{ t(`settings.plans.explainer.restart`) }}</span
                    >
                    <span class="flex items-center gap-1">
                        <span :class="LANE">{{ t(`settings.plans.explainer.stays`) }}</span>
                        <span v-for="glyph in STAYS" :key="glyph" :class="GLYPH"><Icon :name="glyph" /></span>
                    </span>
                </div>
            </figure>

            <span class="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-2 gap-y-1.5">
                <template v-for="fact in FACTS" :key="fact.icon">
                    <Icon :name="fact.icon" class="text-subtle" aria-hidden="true" />
                    <span class="text-muted">{{ fact.text }}</span>
                </template>
            </span>
        </div>
    </InfoHint>
</template>
