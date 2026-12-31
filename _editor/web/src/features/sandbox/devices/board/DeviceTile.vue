<!-- ONE DEVICE ON A DESKTOP'S BOARD, a computer or a phone, in one shape (2026-12-27): its mark with where it stands on the
     corner, its name, and under the name a line only when it wants something or something is moving on it. What it says
     without words (a PC's other systems, a phone's battery) is drawn at the end. Everything else it knows is on the hover.
     The whole tile is one link to the device's own page; nothing on it is a control. -->
<script setup lang="ts">
import { BrandMark, type IconName, type StatusVariant, type Tip } from "@intentic/ui";
import { useId } from "vue";
import { type RouteLocationRaw, RouterLink } from "vue-router";
import StateMark from "../StateMark.vue";

const {
    to,
    name,
    icon,
    tint,
    tone,
    glyph,
    pulsing = false,
    away = false,
    said,
    tip,
    turnsAs = undefined,
} = defineProps<{
    to: RouteLocationRaw;
    name: string;
    /** The mark of the system it runs, in that system's own colour. */
    icon: string;
    tint?: string | undefined;
    tone: StatusVariant;
    glyph?: IconName | undefined;
    pulsing?: boolean;
    /** It does not answer now: its mark and name step back. */
    away?: boolean;
    /** What the tile shows without words, for a reader who does not see it. */
    said: string;
    tip: Tip;
    /** What it is of, by its own id: pressed, its mark and name travel to the head of its page, and back again. */
    turnsAs?: string | undefined;
}>();

const titleId = useId();
const saidId = useId();
</script>

<template>
    <RouterLink
        v-tooltip.top="tip"
        :to="to"
        :aria-labelledby="titleId"
        :aria-describedby="saidId"
        class="ui-card ui-card-press flex h-full min-h-17 min-w-0 items-center gap-3.5 overflow-hidden rounded-xl px-4 py-3"
        data-device-tile
    >
        <StateMark :data-turn-as="turnsAs && `${turnsAs}:mark`" size="md" :tone="tone" :glyph="glyph" :pulsing="pulsing">
            <BrandMark :size="40" :name="name" :icon="icon" :tint="tint" :idle="away" />
        </StateMark>
        <span class="flex min-w-0 flex-1 flex-col">
            <span class="flex min-w-0 items-center gap-1.5">
                <span :id="titleId" :data-turn-as="turnsAs && `${turnsAs}:name`" class="min-w-0 truncate text-base font-semibold leading-6" :class="away ? `text-muted` : `text-content`">{{
                    name
                }}</span>
                <slot name="beside" />
            </span>
            <span v-if="$slots[`line`]" class="min-w-0 text-xs leading-5 text-muted"><slot name="line" /></span>
            <span :id="saidId" class="sr-only">{{ said }}</span>
        </span>
        <span v-if="$slots[`end`]" class="flex shrink-0 items-center gap-2 text-xs tabular-nums text-subtle"><slot name="end" /></span>
    </RouterLink>
</template>
