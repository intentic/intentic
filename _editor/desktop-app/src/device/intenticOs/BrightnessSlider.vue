<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { brightness, levelOf, setBrightness } from "./brightness";

// The built-in screen's brightness, in the bar's panel and in System settings: the screen follows it as it moves, and the
// wheel over it moves it too.

const t = useT();
const WHEEL_STEP = 3;
const slid = (event: Event): void => {
    // SAFETY: bound on the range input below, whose value is its number as text.
    setBrightness(Number((event.target as HTMLInputElement).value));
};
const turned = (percent: number, deltaY: number): void => {
    if (deltaY !== 0) {
        setBrightness(levelOf(percent + (deltaY < 0 ? WHEEL_STEP : -WHEEL_STEP)));
    }
};
</script>

<template>
    <div v-if="typeof brightness?.percent === `number`" class="flex items-center gap-3">
        <!-- In the room the sound's press has, so the two slide in one column where one is over the other. -->
        <span class="-ms-1.5 flex w-7 shrink-0 justify-center text-muted"><Icon name="sun" aria-hidden="true" /></span>
        <input
            type="range"
            min="1"
            max="100"
            step="1"
            :value="brightness.percent"
            data-panel-focus
            :aria-label="t(`desktop.os.brightness.title`)"
            :aria-valuetext="t(`desktop.os.brightness.percent`, { percent: brightness.percent })"
            class="ui-range min-w-0 flex-1"
            :style="{ '--ui-range-fill': `${brightness.percent}%` }"
            @input="slid"
            @wheel.prevent="(event) => turned(brightness?.percent ?? 1, event.deltaY)"
        />
        <span class="w-10 shrink-0 text-right text-xs text-muted tabular-nums">{{
            t(`desktop.os.brightness.percent`, { percent: brightness.percent })
        }}</span>
    </div>
</template>
