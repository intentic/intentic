<!-- Whether the remote picture comes straight from the computer or through the sandbox, and how well (screenBadge.ts).
     Asks the decode worker for the stream's numbers only while it is on screen. -->
<script setup lang="ts">
import { StatusBadge } from "@intentic/ui";
import { computed, onBeforeUnmount, onMounted } from "vue";
import type { MediaPicture } from "../../models/browsers/media/mediaPicture";
import { screenBadge } from "./screenBadge";
import type { ScreenStatus } from "./useDeviceScreen";

const { picture, status, compact = false, bare = false } = defineProps<{
    picture: MediaPicture;
    status: ScreenStatus;
    // A phone's toolbar: the word alone, the numbers in its tip.
    compact?: boolean;
    // The slimmest bar (a narrow tab of the side panel): the glyph alone, its colour the state, the word in its tip.
    bare?: boolean;
}>();

const badge = computed(() => screenBadge(status, { carrier: picture.carrier.value, peers: picture.hello.value?.rtc === true }, picture.stats.value));
// On its way: the spinner, rather than the tone's mark.
const underway = computed(() => status.kind === `opening` || status.kind === `connecting` || status.kind === `reconnecting`);
const tip = computed(() =>
    bare
        ? { ...badge.value.tip, rows: [{ label: badge.value.label, value: badge.value.detail ?? `` }] }
        : compact && badge.value.detail !== undefined
          ? { ...badge.value.tip, rows: [{ label: badge.value.label, value: badge.value.detail }] }
          : badge.value.tip,
);

onMounted(() => picture.showStats(true));
onBeforeUnmount(() => picture.showStats(false));
</script>

<template>
    <!-- A row of its own (`flex`), so the numbers give way with an ellipsis before the word does. -->
    <StatusBadge
        :variant="badge.tone"
        :icon="underway ? `spinner` : undefined"
        :spin="underway"
        size="xs"
        class="flex min-w-0 shrink items-baseline"
        role="status"
        v-tooltip.bottom="tip"
    >
        <span class="flex min-w-0 items-baseline gap-1.5">
            <span :class="bare ? `sr-only` : `truncate`">{{ badge.label }}</span>
            <span v-if="!compact && !bare && badge.detail" class="truncate tabular-nums text-subtle">{{ badge.detail }}</span>
        </span>
    </StatusBadge>
</template>
