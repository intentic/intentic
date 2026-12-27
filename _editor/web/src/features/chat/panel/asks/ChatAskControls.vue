<!-- The end of the open ask's card header (CARD_HEADER_TAIL): which of the asks it is, and its fold, where a line of the dock has its own; the other lines' icons too, over a card with no row of answers for them. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import ChatDockSeats from "../dock/ChatDockSeats.vue";
import { useDock } from "../dock/dockSeats";
import { useAskDock } from "./askDock";
import ChatAskList from "./ChatAskList.vue";

const t = useT();

/** Whether the card has no row of answers, which is where ChatDockFoot puts the icons. */
defineProps<{ alone?: boolean }>();

const dock = useAskDock();
const lines = useDock();
</script>

<template>
    <!-- `-my-1`: the presses stand over the header's padding rather than growing it, centred on a wrapped title's first line. -->
    <span v-if="dock" class="-my-1 flex shrink-0 items-center gap-1 self-start">
        <ChatAskList />
        <ChatDockSeats v-if="alone && lines?.several.value" />
        <button
            type="button"
            :class="ui.iconButton({ size: `sm`, tone: `subtle` })"
            aria-expanded="true"
            :aria-label="t(`chat.askDock.fold`)"
            v-tooltip.top="t(`chat.askDock.fold`)"
            @click="dock.toggle()"
        >
            <Icon name="chevron-down" class="text-2xs" />
        </button>
    </span>
</template>
