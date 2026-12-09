<script setup lang="ts">
import { Icon, InfoHint } from "@intentic/ui";
import { formatBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { ARROW, BOX, BOX_GOOD, LANE, SEGMENT } from "../../../../components/explainerAtoms";

// The (i) beside the Conversation checkouts count: what a checkout is, and what each press on its row frees, drawn
// rather than told. One sample conversation's copy as a folder on its tab, holding the parts its row names (its
// repositories with its work, the build output its builds left, its dependencies), build output the widest; then the
// row's two presses, each with what it takes and what brings it back (checkout-usage.ts): Free … takes the build output
// and the next build makes it again, Free checkout commits the work onto its branch and the next turn restores the copy.
// The words under each press are the press's own tooltip, so the card and the row agree. Sample sizes, said in the caption.

const t = useT();
const { label } = defineProps<{ label: string }>();

const GB = 1024 ** 3;
const PARTS = computed(() => [
    {
        key: `checkout`,
        grow: `flex-[3]`,
        fill: `bg-primary-tint`,
        icon: `folder` as const,
        text: t(`sandbox.storageCheckouts.partCheckout`, { bytes: formatBytes(1.4 * GB) }),
    },
    {
        key: `build`,
        grow: `flex-[5]`,
        fill: `bg-line-strong`,
        icon: `hammer` as const,
        text: t(`sandbox.storageCheckouts.partBuildOutput`, { bytes: formatBytes(14 * GB) }),
    },
    {
        key: `deps`,
        grow: `flex-[2]`,
        fill: `bg-info-tint`,
        icon: `box` as const,
        text: t(`sandbox.storageCheckouts.partOverlay`, { bytes: formatBytes(2.1 * GB) }),
    },
]);
const freeOutput = computed(() => t(`sandbox.storageCheckouts.cleanBuildOutput`, { bytes: formatBytes(14 * GB) }));

// A cleared part: its place kept, drawn as an outline.
const CLEARED = `border border-dashed border-line-strong`;
// What brings it back, under the result it restores.
const BACK = `col-start-3 -mt-0.5 flex min-w-0 items-center gap-1 text-[0.625rem] leading-tight text-subtle`;
</script>

<template>
    <InfoHint :label wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.storageCheckouts.explainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- The copy: a folder with its conversation on the tab, its parts as fills inside it, sized like the row's. -->
                <div class="flex min-w-0 flex-col">
                    <span
                        class="flex max-w-full items-center gap-1 self-start rounded-t-md border border-b-0 border-line bg-card px-1.5 py-0.5 text-2xs text-content"
                    >
                        <Icon name="comments" class="shrink-0 text-subtle" />
                        <span class="truncate">{{ t(`sandbox.storageCheckouts.explainer.sampleName`) }}</span>
                    </span>
                    <div class="flex gap-0.5 rounded-md rounded-tl-none border border-line bg-card p-1">
                        <span v-for="part in PARTS" :key="part.key" :class="[SEGMENT, part.grow, part.fill]" class="h-6 text-content">
                            <Icon :name="part.icon" class="shrink-0 opacity-70" />
                        </span>
                    </div>
                    <!-- Each part by name and size, under the fill it names. -->
                    <div class="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[0.625rem] leading-tight text-muted">
                        <span v-for="part in PARTS" :key="part.key" class="flex items-center gap-1">
                            <span class="size-2 shrink-0 rounded-xs" :class="part.fill" />{{ part.text }}
                        </span>
                    </div>
                </div>

                <!-- Each press, what it leaves of the copy, and what brings the rest back. -->
                <div class="mt-1 flex flex-col gap-1.5 border-t border-line-subtle pt-2">
                    <span :class="LANE">{{ t(`sandbox.storageCheckouts.explainer.presses`) }}</span>
                    <div class="grid grid-cols-[auto_auto_minmax(0,1fr)] items-center gap-x-1.5 gap-y-1">
                        <span :class="BOX"><Icon name="eraser" class="text-subtle" />{{ freeOutput }}</span>
                        <Icon name="arrow-right" :class="ARROW" />
                        <span class="flex h-3 min-w-0 gap-0.5">
                            <span class="flex-[3] rounded-sm bg-primary-tint" />
                            <span class="flex-[5] rounded-sm" :class="CLEARED" />
                            <span class="flex-[2] rounded-sm bg-info-tint" />
                        </span>
                        <span :class="BACK"
                            ><Icon name="refresh" class="shrink-0" /><span class="truncate">{{
                                t(`sandbox.storageCheckouts.cleanBuildOutputNote`)
                            }}</span></span
                        >

                        <!-- A gap between the two presses, the height of a row's spacing. -->
                        <span class="col-span-3 h-1" aria-hidden="true" />
                        <span :class="BOX"><Icon name="box" class="text-subtle" />{{ t(`sandbox.storageCheckouts.release`) }}</span>
                        <Icon name="arrow-right" :class="ARROW" />
                        <!-- A grid, not a flex row: BOX_GOOD will not shrink in a row, and its column is what truncates it on a phone. -->
                        <span class="grid min-w-0 grid-cols-[2.5rem_minmax(0,auto)] items-center gap-1.5">
                            <span class="h-3 rounded-sm" :class="CLEARED" />
                            <span :class="BOX_GOOD" class="min-w-0"
                                ><Icon name="git-branch" class="shrink-0" /><span class="line-clamp-2 whitespace-normal leading-tight">{{
                                    t(`sandbox.storageCheckouts.explainer.onBranch`)
                                }}</span></span
                            >
                        </span>
                        <span :class="BACK"
                            ><Icon name="refresh" class="shrink-0" /><span class="truncate">{{
                                t(`sandbox.storageCheckouts.releaseNote`)
                            }}</span></span
                        >
                    </div>
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`sandbox.storageCheckouts.explainer.sample`) }}</figcaption>
            </figure>
        </div>
    </InfoHint>
</template>
