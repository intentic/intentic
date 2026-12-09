<script setup lang="ts">
import { Icon, InfoHint, toneDot } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { LANE } from "../../../../components/explainerAtoms";

// The (i) beside a computer's Camera: when this sandbox sees through it, drawn as a stretch of time rather than told.
// Three ways to open a camera, each on its own lane (a preview for as long as it runs, a snapshot for an instant, a
// watching session for its length: CameraView.vue, WatchStart.vue), and above them the computer's side, its camera light
// and its agent's notice (indicator.ts, watchingSentence), lit exactly where any lane is and dark between. Under it, the
// card switch it all hangs on (seeCamera). Its sibling on the same page, the Sound card, draws the path a sound takes;
// this one draws when.

const t = useT();
defineProps<{ label: string }>();

// Where each use sits along the stretch, in percent. Sample times, said in the caption.
const USES = computed(
    () =>
        [
            { key: `preview`, icon: `play`, label: t(`sandbox.deviceCamera.explainer.preview`), from: 4, to: 30 },
            { key: `snapshot`, icon: `camera`, label: t(`sandbox.deviceCamera.snapshot`), from: 44, to: 47 },
            { key: `session`, icon: `eye`, label: t(`sandbox.deviceCamera.explainer.session`), from: 60, to: 94 },
        ] as const,
);

const span = (use: { from: number; to: number }) => ({ left: `${String(use.from)}%`, width: `${String(use.to - use.from)}%` });
// The lane every bar runs on: one track the width of the stretch.
const TRACK = `relative h-2.5 min-w-0 rounded-full bg-line-subtle`;
const BAR = `absolute inset-y-0 rounded-full`;
</script>

<template>
    <InfoHint :label wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.deviceCamera.explainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <div class="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] items-center gap-x-3 gap-y-2">
                    <!-- The computer's side: lit wherever anything below reads the camera. -->
                    <span class="flex min-w-0 items-center gap-1 text-2xs text-content">
                        <span :class="toneDot(`danger`)" class="size-2 shrink-0 rounded-full" />
                        <span class="truncate">{{ t(`sandbox.deviceCamera.explainer.light`) }}</span>
                    </span>
                    <span :class="TRACK" class="h-3.5 bg-muted/30">
                        <span v-for="use in USES" :key="use.key" :class="[BAR, toneDot(`danger`)]" :style="span(use)" />
                    </span>

                    <span class="col-span-2 border-t border-dashed border-line-subtle" />

                    <!-- Each way in, on its own lane. -->
                    <template v-for="use in USES" :key="use.key">
                        <span class="flex min-w-0 items-center gap-1 text-2xs text-muted">
                            <Icon :name="use.icon" class="shrink-0 text-subtle" />
                            <span class="truncate">{{ use.label }}</span>
                        </span>
                        <span :class="TRACK">
                            <span :class="BAR" class="bg-muted/70" :style="span(use)" />
                        </span>
                    </template>

                    <span />
                    <span class="flex items-center justify-end gap-1 text-[0.625rem] leading-none text-subtle">
                        {{ t(`sandbox.deviceCamera.explainer.time`) }}<Icon name="arrow-right" />
                    </span>
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`sandbox.deviceCamera.explainer.sample`) }}</figcaption>
            </figure>

            <!-- What every lane hangs on: the camera switch on the computer's card. -->
            <p class="m-0 flex min-w-0 items-start gap-1.5 text-muted">
                <span class="relative mt-0.5 inline-flex h-3 w-5 shrink-0 rounded-full bg-primary-fill"
                    ><span class="absolute right-0.5 top-0.5 size-2 rounded-full bg-card shadow-sm"
                /></span>
                <span class="min-w-0">{{ t(`sandbox.deviceCamera.explainer.switch`, { name: t(`settings.accessMap.glyph.seeCamera`) }) }}</span>
            </p>
        </div>
    </InfoHint>
</template>
