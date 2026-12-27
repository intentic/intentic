<!-- The mark a session's line starts with, on the board's card and the chat list's row: how it stands (cardLead.ts). Its seat is
     one width whatever it holds, so the titles under each other share an edge; the host gives it its line's height. -->
<script setup lang="ts">
import { SegmentRing } from "@intentic/ui";
import type { CardLead } from "../../models/agent-status/cardLead";

defineProps<{ lead: CardLead }>();
</script>

<template>
    <span class="flex w-4.5 shrink-0 items-center justify-center" :data-lead="lead.kind">
        <!-- Without the ending's bead (TileRim `seal`): at this size its notch takes the room two ticks need. -->
        <SegmentRing
            v-if="lead.kind === `steps`"
            :segments="lead.rim.ring.segments"
            :filled="lead.rim.ring.filled"
            :active="lead.rim.ring.active"
            :size="18"
            :stroke="2"
            class="size-4.5"
            :class="lead.rim.tone"
        />
        <!-- Still: its elapsed ticks at the line's end, and a lane of moving marks is one nobody can read. -->
        <span v-else-if="lead.kind === `live`" class="flex size-4 items-center justify-center rounded-full bg-accent/25" aria-hidden="true">
            <span class="size-1.75 rounded-full bg-accent" />
        </span>
        <Icon
            v-else
            :name="lead.icon"
            :spin="lead.spin"
            class="text-base"
            :class="lead.class"
            :role="lead.label === undefined ? undefined : `img`"
            :aria-label="lead.label"
            :aria-hidden="lead.label === undefined ? `true` : undefined"
        />
    </span>
</template>
