<script setup lang="ts">
import type { TooltipValue } from "@intentic/ui";
import { formatClock } from "@intentic/ui/format";
import { computed } from "vue";
import type { BandTime } from "../../../../models/conversations/transcript/rowTimes";

// A run of steps folded to its dotted band in the seam above the words it led to (`.chat-spine-wash` in chat.css), and the
// one press that opens it: a reply's own run (ChatTurnAsides), several standing as one (ChatStepGroup), a job that is over
// (ChatJobRow). Its height is its host's `--wash-calls`.
// THE BAND IS ALSO WHERE THE TIME STANDS: the dots part around when the words under it came. Said at rest where enough has
// passed since the last time said (`time.marked`, rowTimes.ts timeMarksOf), and otherwise to a pointer on the band or on those
// words (tellTimes.ts). A run still going has led to no words yet, and has no time to say.

const props = defineProps<{
    // What a press opens, for a screen reader and a pointer that has not reached it yet.
    label: string;
    tip: TooltipValue;
    failed?: boolean;
    live?: boolean;
    // When the words under it came, whether it says so at rest, and the row that holds them.
    time?: BandTime | undefined;
}>();
const emit = defineEmits<{ toggle: [] }>();

const clock = computed(() => (props.time?.at === undefined || props.live ? undefined : formatClock(props.time.at)));
</script>

<template>
    <button
        type="button"
        class="chat-spine-wash chat-clock-host"
        :class="{ 'chat-spine-wash-failed': failed, 'chat-spine-wash-live': live, 'chat-spine-wash-marked': time?.marked && clock !== undefined }"
        :aria-expanded="false"
        :aria-label="clock === undefined ? label : `${label} · ${clock}`"
        :data-led-to="time?.id"
        v-tooltip.top="tip"
        @click="emit(`toggle`)"
    >
        <span v-if="clock" class="text-2xs whitespace-nowrap text-subtle tabular-nums" :class="!time?.marked && `chat-clock`">{{ clock }}</span>
    </button>
</template>
