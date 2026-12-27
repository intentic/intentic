<!-- What the card's corner says goes by itself, sent ahead of its time (sendBooked.ts): beside that corner, so when it goes
     and the press that brings it forward read as one. A row has room for the glyph alone. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { pressSendBooked, sendBookedWork } from "../../../../../models/fleet/presses/sendBooked";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { useOperation } from "../../../../../workbench/operations/operations";

const { agent, row } = defineProps<{ agent: FleetAgent; disabled: boolean; row?: boolean }>();

const t = useT();
const { busy: sending } = useOperation(() => sendBookedWork(agent.id));
const look = computed(() => (row ? ui.iconButton({ size: `xs` }, `-mr-1`) : ui.textButton({ tone: `quiet` }, `inline-flex shrink-0 font-medium`)));
</script>

<template>
    <button
        type="button"
        data-card-send-now
        :class="look"
        :disabled="sending || disabled"
        :aria-label="row ? t(`chat.chatQueue.sendNow`) : undefined"
        v-tooltip.top="row ? t(`chat.chatQueue.sendNow`) : undefined"
        @click.stop="pressSendBooked(agent)"
    >
        <Icon :name="sending ? `spinner` : `send`" :spin="sending" class="text-2xs" /><template v-if="!row">{{ t(`chat.chatQueue.sendNow`) }}</template>
    </button>
</template>
