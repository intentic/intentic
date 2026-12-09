<!-- A readiness check's state as one glyph in a row's lead (hostReach.ts `reachMark`): its sentence is on hover, so the
     list itself reads as names only. Focusable, so the same card opens from the keyboard. -->
<script setup lang="ts">
import { Icon, toneInk } from "@intentic/ui";
import { computed } from "vue";
import { type ReachRow, reachMark } from "../../../../models/sandbox/devices/hostReach";

const { row, iconClass } = defineProps<{ row: ReachRow; iconClass?: string }>();
const mark = computed(() => reachMark(row));
</script>

<template>
    <span v-tooltip.top="mark.tip" class="flex shrink-0 cursor-help items-center" tabindex="0">
        <Icon
            :name="mark.icon"
            role="img"
            :aria-label="mark.tip.title"
            :class="[iconClass, mark.tone === undefined ? `text-muted` : toneInk(mark.tone)]"
        />
    </span>
</template>
