<!-- The two small presses on one thing a finished turn left going: see its terminal, end it. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useChatSurface } from "../../../../models/conversations/tools/chatToolSurface";
import type { LeftRunningRow } from "./leftRunningRow";

// GLYPHS, SINCE NOTHING HERE ASKS FOR A PRESS: in words, "Stop watching" had a line of its own on a narrow pane and was the
// loudest thing said about work that goes on without the reader. Each says itself in its hover.

const props = defineProps<{ row: LeftRunningRow; held: boolean }>();
const emit = defineEmits<{ stop: [] }>();

const t = useT();
const surface = useChatSurface();
const stopWord = computed(() =>
    props.row.watch === undefined ? t(`ui.action.stop`) : props.row.watch.once === true ? t(`chat.noticeWatchStop.callOff`) : t(`agents.words.stopWatching`),
);
</script>

<template>
    <button
        v-if="row.job !== undefined && surface.watchTerminal !== undefined"
        type="button"
        :class="ui.iconButton({ size: `sm` })"
        v-tooltip.top="t(`chat.words.showTerminal`)"
        :aria-label="t(`chat.words.watchInTerminal`)"
        @click="surface.watchTerminal(row.job.session)"
    >
        <Icon name="desktop" class="text-2xs" />
    </button>
    <button
        v-if="row.job?.stoppedBy === undefined"
        type="button"
        :class="ui.iconButton({ size: `sm` })"
        :disabled="held"
        :aria-label="stopWord"
        v-tooltip.top="{ title: stopWord, note: t(`chat.chatLeftRunning.chatWontWake`) }"
        @click="emit(`stop`)"
    >
        <Icon name="stop" class="text-2xs" />
    </button>
</template>
