<!-- A setting's hover card where the setting comes to one thing leading to another: a lane per case, each a run of boxes read
     left to right (or the things it covers, side by side). The slot is for what the drawing is about (the words that led to
     it), under the figure. A setting that draws as something else (a level, a line said aloud) has a card of its own. -->
<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { ARROW, BOX, BOX_FADED, BOX_GOOD, FIGURE, LANE } from "../explainerAtoms";
import HintCard from "./HintCard.vue";
import type { HintLane } from "./hintLanes";

defineProps<{ title: string; lanes: readonly HintLane[] }>();

const TONES = { good: BOX_GOOD, faded: BOX_FADED } as const;
</script>

<template>
    <HintCard :title="title">
        <figure :class="FIGURE">
            <div v-for="(lane, index) in lanes" :key="index" class="flex flex-col gap-1">
                <span v-if="lane.name !== undefined" :class="LANE">{{ lane.name }}</span>
                <div class="flex flex-wrap items-center gap-1.5">
                    <template v-for="(step, at) in lane.steps" :key="at">
                        <Icon v-if="at > 0 && lane.apart !== true" name="arrow-right" :class="ARROW" aria-hidden="true" />
                        <span class="max-w-full whitespace-normal!" :class="step.tone === undefined ? BOX : TONES[step.tone]">
                            <Icon v-if="step.icon !== undefined" :name="step.icon" class="text-subtle" />
                            <span class="min-w-0" :class="{ 'font-mono': step.mono }">{{ step.text }}</span>
                        </span>
                    </template>
                </div>
            </div>
        </figure>
        <slot />
    </HintCard>
</template>
