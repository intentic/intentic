<script setup lang="ts">
import { useNow } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import type { Area, Size } from "./area";

/* THREE, TWO, ONE, over what is about to be recorded. The screen moves again under it and takes the presses, so whatever is to
   be on the recording can be got ready. */

const { frame, room } = defineProps<{ frame: Area; room: Size }>();
const emit = defineEmits<{ done: [] }>();

const t = useT();
const BEAT = 800;
// Seen or not: what it counts down to happens.
const now = useNow(true, BEAT, { whileHidden: true });
const began = now.value;
const left = computed(() => Math.max(3 - Math.round((now.value - began) / BEAT), 0));
watch(left, (beats) => {
    if (beats === 0) {
        emit(`done`);
    }
});

const middle = computed(() => ({
    left: `${Math.min(Math.max(frame.x + frame.width / 2, 90), room[0] - 90)}px`,
    top: `${Math.min(Math.max(frame.y + frame.height / 2, 80), room[1] - 80)}px`,
}));
</script>

<template>
    <div
        class="absolute outline-2 outline-danger"
        :style="{ left: `${frame.x}px`, top: `${frame.y}px`, width: `${frame.width}px`, height: `${frame.height}px` }"
        data-test="capture-count"
    />
    <div class="absolute flex -translate-1/2 flex-col items-center gap-3" :style="middle">
        <span
            v-if="left > 0"
            :key="left"
            class="capture-beat flex size-20 items-center justify-center rounded-full bg-black/75 text-4xl font-semibold text-white tabular-nums"
            >{{ left }}</span
        >
        <span class="flex items-center gap-1.5 rounded-full bg-black/75 px-3 py-1.5 text-xs whitespace-nowrap text-white">
            <kbd class="rounded border border-white/30 px-1 py-0.5 font-mono text-3xs leading-none">{{ t(`desktop.capture.keyPrint`) }}</kbd>
            {{ t(`desktop.capture.stopsIt`) }}
        </span>
    </div>
</template>

<style scoped>
@media (prefers-reduced-motion: no-preference) {
    .capture-beat {
        animation: capture-beat 800ms ease-out;
    }
    @keyframes capture-beat {
        from {
            scale: 1.25;
            opacity: 0.2;
        }
        25% {
            scale: 1;
            opacity: 1;
        }
    }
}
</style>
