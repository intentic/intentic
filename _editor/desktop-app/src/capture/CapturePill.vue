<script setup lang="ts">
import { Icon, ui, useNow } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, shallowRef, watch } from "vue";
import { clock, type RecordingScene, stopRecording } from "./capture";
import { SMALL_PLATE } from "./plate";

/* WHAT A RECORDING IS STOPPED WITH, beside what is recorded: how long it is by now, Stop, and throwing it away. */

const { scene } = defineProps<{ scene: RecordingScene; isClear: boolean }>();

const t = useT();
const isEnding = ref(false);
const now = useNow(() => !isEnding.value);
/** It stands at nothing until there is a first frame: what it counts is on the recording. */
const began = shallowRef<number>();
watch(
    () => scene.seconds,
    (seconds) => (began.value = seconds === null ? undefined : Date.now() - seconds * 1000),
    { immediate: true },
);
const seconds = computed(() => (began.value === undefined ? 0 : Math.max(now.value - began.value, 0) / 1000));
const ends = async (keeps: boolean): Promise<void> => {
    isEnding.value = true;
    await stopRecording(keeps);
};
const ICONS = { none: `volume-off`, computer: `volume-up`, microphone: `microphone` } as const;
</script>

<template>
    <div class="flex h-dvh items-center justify-center">
        <div
            class="flex items-center gap-1 py-1 pr-1 pl-3.5"
            :class="isClear ? [SMALL_PLATE, `rounded-full`] : `size-full justify-between bg-card pr-1.5`"
            data-test="capture-pill"
        >
            <span class="capture-on size-2.5 rounded-full bg-danger" :class="{ 'animate-none': isEnding || began === undefined }" />
            <time class="ml-1.5 min-w-11 text-sm font-medium tabular-nums">{{ clock(seconds) }}</time>
            <Icon :name="ICONS[scene.sound]" class="mx-1.5 text-sm text-subtle" :aria-label="t(`desktop.capture.sound.${scene.sound}`)" />
            <button
                type="button"
                :class="ui.iconButton({ size: `lg`, tone: `danger`, round: true })"
                :disabled="isEnding"
                :aria-label="t(`desktop.capture.discard`)"
                v-tooltip.left="t(`desktop.capture.discard`)"
                data-test="capture-discard"
                @click="ends(false)"
            >
                <Icon name="trash" />
            </button>
            <button
                type="button"
                class="flex size-8 cursor-pointer items-center justify-center rounded-full bg-danger-fill text-fill-content transition-[filter] hover:brightness-110"
                :disabled="isEnding"
                :aria-label="t(`desktop.capture.stop`)"
                v-tooltip.left="t(`desktop.capture.stop`)"
                data-test="capture-stop"
                @click="ends(true)"
            >
                <Icon :name="isEnding ? `spinner` : `stop`" :spin="isEnding" />
            </button>
        </div>
    </div>
</template>

<style scoped>
@media (prefers-reduced-motion: no-preference) {
    .capture-on {
        animation: capture-on 1.6s ease-in-out infinite;
    }
    @keyframes capture-on {
        50% {
            opacity: 0.35;
        }
    }
}
</style>
