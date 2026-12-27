<!-- THE REBUILD, DRAWN: its two steps as one bar, the long one nobody waits for and the short one that restarts, with what
     goes in and what comes out. Its lengths are the last run's this browser watched. -->
<script setup lang="ts">
import { Code, commandLang, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { ARROW, BOX, BOX_GOOD, FIGURE, SEGMENT } from "../../../../components/explainerAtoms";
import HintCard from "../../../../components/hint/HintCard.vue";
import type { PastRebuild } from "./rebuildHistory";
import type { RebuildStep } from "./rebuildSteps";

const { steps, past, folder } = defineProps<{
    steps: readonly RebuildStep[];
    past: PastRebuild | undefined;
    /** The checkout's own folder name, which tells two of them apart. */
    folder: string;
    base: string;
    command: string;
}>();

const t = useT();

// To scale, floored so the restart's glyph always has room; where no run was watched, about what one comes to.
const shares = computed(() => {
    const build = past === undefined ? 4 : past.ms.compile + past.ms.image;
    const swap = past === undefined ? 1 : past.ms.swap;
    return [build, Math.max(swap, build / 5)];
});
</script>

<template>
    <HintCard :title="t(`sandbox.devRebuild.hintTitle`)">
        <figure :class="FIGURE">
            <div class="flex gap-0.5" aria-hidden="true">
                <span
                    v-for="(step, index) in steps"
                    :key="step.label"
                    class="text-2xs text-content"
                    :class="[SEGMENT, index === 0 ? `bg-content/10` : `bg-primary-600/40`]"
                    :style="{ flexGrow: shares[index], flexBasis: 0 }"
                    ><Icon :name="step.icon"
                /></span>
            </div>
            <ul class="m-0 grid list-none grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-2 gap-y-1 p-0 text-2xs">
                <li v-for="step in steps" :key="step.label" class="contents">
                    <Icon :name="step.icon" class="text-subtle" aria-hidden="true" />
                    <span class="min-w-0 text-muted"><span class="text-content">{{ step.label }}</span> · {{ step.note }}</span>
                    <span class="font-mono tabular-nums text-muted">{{ step.takes }}</span>
                </li>
            </ul>
        </figure>
        <div class="flex flex-wrap items-center gap-1.5">
            <span :class="BOX"><Icon name="folder-open" class="text-subtle" /><span class="font-mono">{{ folder }}</span></span>
            <Icon name="arrow-right" :class="ARROW" aria-hidden="true" />
            <span :class="BOX_GOOD"><Icon name="box" /><span class="font-mono">{{ base }}</span></span>
        </div>
        <Code :code="command" :lang="commandLang(`unix`)" :wrap="true" />
    </HintCard>
</template>
