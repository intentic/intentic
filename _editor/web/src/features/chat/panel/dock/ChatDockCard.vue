<!-- A whole card as the dock's line over the composer, for an ask too long for one: capped, its answers held at the foot while the rest scrolls. -->
<script setup lang="ts">
import type { IconName } from "@intentic/ui";
import { computed, provide } from "vue";
import { CARD_ACTIONS_TAIL } from "../../../../components/ChatCard.vue";
import ChatDockFoot from "./ChatDockFoot.vue";
import { type DockSeat, type DockTone, useDock } from "./dockSeats";

const props = defineProps<{ seat: DockSeat; about: readonly string[]; icon: IconName; tone: DockTone; label: string; count?: number | undefined }>();

const dock = useDock();
dock?.stand(() => ({ ...props }));

const drawn = computed(() => dock === undefined || dock.shown.value?.seat === props.seat);
const several = computed(() => dock?.several.value === true);
const typing = computed(() => dock?.typing.value === props.seat);
// The other lines' icons end the card's own row of answers, as they end a line's presses, rather than a row of their own.
provide(
    CARD_ACTIONS_TAIL,
    computed(() => (typing.value || several.value ? ChatDockFoot : undefined)),
);
</script>

<template>
    <div v-if="drawn" class="chat-dock-row" :data-dock-tone="tone" :data-dock-line="seat">
        <!-- The card clips rather than hides (`overflow-clip`): a box that hides is a scroller of its own, which the answers row
             stuck to instead of this one, and so scrolled away with the options it answers. -->
        <div
            data-ask-body
            class="max-h-[50dvh] overflow-y-auto overscroll-contain rounded-[inherit] [&_.chat-card]:overflow-clip [&_.chat-card-actions]:sticky [&_.chat-card-actions]:bottom-0 [&_.chat-card-actions]:bg-(--chat-dock-fill)"
        >
            <slot />
        </div>
    </div>
</template>
