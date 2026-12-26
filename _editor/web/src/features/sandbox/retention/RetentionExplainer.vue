<script setup lang="ts">
import { Icon, InfoHint, toneFill, toneInk, toneRim } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { AREA_GOOD, FIGURE, LANE } from "../../../components/explainerAtoms";
import { usePageAdvanced } from "../../../parts/sandbox/pageDetail";

// The (i) beside "How long each record is kept": what a number in the boxes below does, drawn as two of those boxes
// and the timeline each makes. 90: conversations placed by their last message, everything older than the cut deleted
// for good (retention-sweep.ts: nothing archived first, nothing to bring back), save one still working or waiting,
// which the sweep never takes (transcript-retention.ts); archiving one deletes nothing, which is what the finished agents'
// row does, by the box it wears. 0: nothing is cut. Then, where Advanced draws them, the three rows whose number means
// something more, each by the icon its row wears.

const t = useT();
const advanced = usePageAdvanced();

// Where the cut falls along the track, older to the left; conversations sit where their last message did.
const CUT = 56;
const OLD = [8, 30] as const;
const RECENT = [66, 80] as const;
const BUSY = 18;

// The deleted stretch: the danger's soft tint, struck through with a hatch.
const HATCH = {
    backgroundImage: `repeating-linear-gradient(135deg, color-mix(in oklab, var(--color-danger) 18%, transparent) 0 1.5px, transparent 1.5px 6px)`,
};
const TRACK = `relative flex h-8 min-w-0 overflow-hidden rounded-md border`;
const ZONE = `flex h-full items-end px-1.5 pb-0.5 text-[0.625rem] leading-none`;
// A conversation on the track, at its last message.
const MARK = `absolute top-1 -translate-x-1/2 text-2xs`;
// The box the row below has, drawn small: its number and its unit.
const FIELD = `w-8 rounded-sm border border-line bg-card px-1 py-0.5 text-right text-2xs leading-none tabular-nums text-content`;
</script>

<template>
    <InfoHint :label="t(`sandbox.dataProtection.about`, { name: t(`sandbox.retention.title`) })" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.retention.explainer.title`) }}</p>

            <figure :class="FIGURE">
                <div class="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2.5 gap-y-1">
                    <!-- A number: the cut, and everything older than it gone. -->
                    <span />
                    <span :class="LANE" class="truncate">{{ t(`sandbox.retention.explainer.conversations`) }}</span>
                    <span class="flex h-8 items-center gap-1">
                        <span :class="FIELD">90</span><span class="text-[0.625rem] text-subtle">{{ t(`sandbox.retention.days`) }}</span>
                    </span>
                    <div class="flex min-w-0 flex-col gap-1">
                        <div :class="[TRACK, toneRim(`danger`, `soft`)]">
                            <span
                                :class="[ZONE, toneFill(`danger`, `soft`), toneInk(`danger`)]"
                                class="gap-1"
                                :style="{ ...HATCH, width: `${CUT}%` }"
                            >
                                <Icon name="trash" class="shrink-0" /><span class="truncate">{{ t(`sandbox.retention.explainer.deleted`) }}</span>
                            </span>
                            <span :class="[ZONE, AREA_GOOD]" class="flex-1 justify-end border-0">{{ t(`sandbox.retention.explainer.kept`) }}</span>
                            <!-- The cut itself. -->
                            <span class="absolute inset-y-0 w-0.5 bg-danger" :style="{ left: `${CUT}%` }" />
                            <Icon
                                v-for="at in OLD"
                                :key="at"
                                name="comments"
                                :class="MARK"
                                class="text-subtle opacity-60"
                                :style="{ left: `${at}%` }"
                            />
                            <Icon v-for="at in RECENT" :key="at" name="comments" :class="MARK" class="text-content" :style="{ left: `${at}%` }" />
                            <!-- Old, but still working or waiting: kept where it is. -->
                            <Icon name="spinner" :class="MARK" class="text-content" :style="{ left: `${BUSY}%` }" />
                        </div>
                        <div class="relative h-3 text-[0.625rem] leading-none text-subtle">
                            <span class="absolute start-0 flex items-center gap-0.5"
                                ><Icon name="arrow-left" />{{ t(`sandbox.retention.explainer.older`) }}</span
                            >
                            <span
                                class="absolute -translate-x-1/2 whitespace-nowrap font-medium"
                                :class="toneInk(`danger`)"
                                :style="{ left: `${CUT}%` }"
                                >{{ t(`sandbox.retention.explainer.daysAgo`, { n: 90 }, 90) }}</span
                            >
                            <span class="absolute end-0">{{ t(`sandbox.retention.explainer.now`) }}</span>
                        </div>
                    </div>

                    <!-- Zero: no cut at all. -->
                    <span class="mt-1 flex h-8 items-center gap-1">
                        <span :class="FIELD">0</span><span class="text-[0.625rem] text-subtle">{{ t(`sandbox.retention.forever`) }}</span>
                    </span>
                    <div :class="[TRACK, AREA_GOOD]" class="mt-1 items-center justify-center text-[0.625rem]">
                        {{ t(`sandbox.retention.explainer.forever`) }}
                    </div>
                </div>

                <!-- The two marks the timeline does not say on its own. -->
                <div class="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line-subtle pt-2 text-2xs text-muted">
                    <span class="flex items-center gap-1"
                        ><Icon name="spinner" class="text-content" />{{ t(`sandbox.retention.explainer.busy`) }}</span
                    >
                    <span class="flex items-center gap-1"
                        ><Icon name="archive" class="text-subtle" />{{ t(`sandbox.retention.explainer.archived`) }}</span
                    >
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`sandbox.retention.explainer.sample`) }}</figcaption>
            </figure>

            <!-- The rows whose number means a little more, by the icon each wears below. -->
            <dl v-if="advanced" class="m-0 grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-2 gap-y-1.5">
                <dt><Icon name="eye-slash" class="text-subtle" /></dt>
                <dd class="m-0 text-muted">{{ t(`sandbox.retention.explainer.taught`) }}</dd>
                <dt><Icon name="image" class="text-subtle" /></dt>
                <dd class="m-0 text-muted">{{ t(`sandbox.retention.explainer.remade`) }}</dd>
                <dt><Icon name="list-check" class="text-subtle" /></dt>
                <dd class="m-0 text-muted">{{ t(`sandbox.retention.explainer.audit`) }}</dd>
            </dl>
        </div>
    </InfoHint>
</template>
