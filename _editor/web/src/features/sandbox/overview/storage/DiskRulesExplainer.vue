<script setup lang="ts">
import { Icon, InfoHint, toneInk } from "@intentic/ui";
import { formatElapsed, formatPercent } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { ARROW, LANE } from "../../../../components/explainerAtoms";

// The (i) beside "Kept in check": what the disk-pressure watch does as the disk fills (disk-pressure.ts), drawn rather
// than told. The disk as a gauge with its three marks: the clean-up threshold this sandbox's picker sets, and the 10% and
// 5% at which the owner is told. Then what goes once it is under the first: build output from conversations with
// nothing running, landed first, then the longest idle, while a working one keeps its own; each checkout stays, only its
// build output goes. Then the two rules that run without any pressure. The marks sit where they read, not to scale, and
// the conversations are samples; the caption says both. Its sibling on the Conversation checkouts page draws one
// checkout's parts; this one draws the disk.

const t = useT();
const { label, reapBelow } = defineProps<{
    label: string;
    /** The clean-up threshold, in percent of the volume, as the picker under the card has it. */
    reapBelow: number;
}>();

// Where each mark sits along the gauge, and where the used fill stops: just past the clean-up mark, so the picture is
// the moment the watch starts removing. Readable positions, not proportions.
const MARKS = computed(() => [
    { key: `reap`, at: 58, icon: `eraser` as const, ink: `text-subtle`, label: formatPercent(reapBelow, 0) },
    { key: `low`, at: 77, icon: `exclamation-triangle` as const, ink: toneInk(`warning`), label: formatPercent(10, 0) },
    { key: `critical`, at: 92, icon: `exclamation-triangle` as const, ink: toneInk(`danger`), label: formatPercent(5, 0) },
]);
const USED = 66;

// The order the watch takes build output in, and the one it leaves alone.
const QUEUE = computed(() => [
    { key: `landed`, icon: `check-circle` as const, state: t(`sandbox.storageCheckouts.landed`), size: `38 GB`, goes: true },
    {
        key: `idle`,
        icon: `clock` as const,
        state: t(`sandbox.diskRules.explainer.idleFor`, { time: formatElapsed(2 * 86_400) }),
        size: `21 GB`,
        goes: true,
    },
    { key: `working`, icon: `play` as const, state: t(`sandbox.storageCheckouts.working`), size: `17 GB`, goes: false },
]);

const TILE = `flex min-w-0 flex-1 flex-col gap-1 rounded-md border px-1.5 py-1 text-2xs leading-tight`;
</script>

<template>
    <InfoHint :label wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.diskRules.explainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- The disk: used space filling from the left, the free part on the right, its marks over it. -->
                <span :class="LANE">{{ t(`sandbox.diskRules.explainer.disk`) }}</span>
                <div class="relative pb-5">
                    <div class="flex h-4 overflow-hidden rounded-sm border border-line bg-card">
                        <span class="h-full bg-muted/50" :style="{ width: `${USED}%` }" />
                        <span class="flex flex-1 items-center px-1 text-[0.625rem] leading-none text-subtle">{{
                            t(`sandbox.diskRules.explainer.free`)
                        }}</span>
                    </div>
                    <span
                        v-for="mark in MARKS"
                        :key="mark.key"
                        class="absolute top-0 flex -translate-x-1/2 flex-col items-center"
                        :style="{ left: `${mark.at}%` }"
                    >
                        <span class="h-5 w-px bg-line-strong" />
                        <span class="flex items-center gap-0.5 whitespace-nowrap text-[0.625rem] leading-none tabular-nums" :class="mark.ink">
                            <Icon :name="mark.icon" />{{ mark.label }}
                        </span>
                    </span>
                </div>
                <div class="flex flex-wrap gap-x-3 gap-y-0.5 text-[0.625rem] leading-tight text-subtle">
                    <span class="flex items-center gap-1"><Icon name="eraser" />{{ t(`sandbox.diskRules.explainer.cleanUp`) }}</span>
                    <span class="flex items-center gap-1"><Icon name="exclamation-triangle" />{{ t(`sandbox.diskRules.explainer.told`) }}</span>
                </div>

                <!-- Under the first mark: build output goes in this order; the checkout itself stays, a working one whole. -->
                <div class="mt-1 flex flex-col gap-1.5 border-t border-line-subtle pt-2">
                    <span :class="LANE">{{ t(`sandbox.diskRules.explainer.order`, { below: formatPercent(reapBelow, 0) }) }}</span>
                    <div class="flex items-stretch gap-1">
                        <template v-for="(item, index) in QUEUE" :key="item.key">
                            <Icon v-if="index > 0" :name="item.goes ? `arrow-right` : `minus`" class="self-center" :class="ARROW" />
                            <span :class="[TILE, item.goes ? `border-line bg-card` : `border-dashed border-line-strong`]">
                                <span class="flex min-w-0 items-center gap-1 text-content">
                                    <Icon :name="item.icon" class="shrink-0 text-subtle" /><span class="truncate">{{ item.state }}</span>
                                </span>
                                <span
                                    class="flex min-w-0 items-center gap-1 text-[0.625rem]"
                                    :class="item.goes ? `text-subtle line-through decoration-line-strong` : `text-muted`"
                                >
                                    <Icon :name="item.goes ? `hammer` : `lock`" class="shrink-0" />
                                    <span class="truncate tabular-nums">{{ item.size }}</span>
                                </span>
                            </span>
                        </template>
                    </div>
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`sandbox.diskRules.explainer.sample`) }}</figcaption>
            </figure>

            <dl class="m-0 grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-2 gap-y-1.5">
                <dt><Icon name="folder" class="text-subtle" /></dt>
                <dd class="m-0 text-muted">{{ t(`sandbox.diskRules.explainer.stays`) }}</dd>
                <dt><Icon name="clock" class="text-subtle" /></dt>
                <dd class="m-0 text-muted">{{ t(`sandbox.diskRules.explainer.hour`) }}</dd>
            </dl>
        </div>
    </InfoHint>
</template>
