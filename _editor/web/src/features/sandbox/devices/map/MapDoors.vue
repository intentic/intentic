<!-- WHAT THE COMPUTER HAS BESIDE ITS SYSTEMS AND SANDBOXES: its screen and terminals, its sound, its cameras, the backups it
     keeps. Each is named and says where it stands (off, on, what is happening this minute, how much needs fixing), and a
     press opens it in the inspector. Until 2026-12-28 the first three were bare glyphs hung on the picture's right edge,
     which read as a switcher between pictures and named none of what they open. -->
<script setup lang="ts">
import { Icon, toneInk } from "@intentic/ui";
import type { MapDoor } from "./mapDoors";
import type { MapPart } from "./machineMap";

const { doors, part } = defineProps<{ doors: readonly MapDoor[]; part: MapPart | undefined }>();

const emit = defineEmits<{ open: [part: MapPart] }>();
</script>

<template>
    <div class="grid min-w-0 grid-cols-2 gap-1 @md:flex">
        <button
            v-for="door in doors"
            :key="door.kind"
            type="button"
            class="ui-row-select flex min-w-0 flex-auto items-center gap-3 rounded-lg py-2 pl-4 pr-2 text-left"
            :class="{ 'ui-row-select-on': part?.kind === door.kind }"
            :aria-label="door.state ? `${door.label} · ${door.hint?.note ?? door.state.text}` : door.label"
            :aria-pressed="part?.kind === door.kind"
            v-tooltip.top="door.hint"
            :data-map-door="door.kind"
            @click="emit(`open`, { kind: door.kind })"
        >
            <Icon :name="door.icon" class="shrink-0 text-base" :class="door.lit ? `text-muted` : `text-subtle`" aria-hidden="true" data-select-glyph />
            <span class="flex min-w-0 flex-col gap-0.5">
                <span class="truncate text-xs font-medium" :class="door.lit ? `text-content` : `text-muted`" data-select-title>{{ door.label }}</span>
                <span v-if="door.state" class="truncate text-2xs first-letter:uppercase" :class="door.state.tone ? toneInk(door.state.tone) : `text-subtle`">{{
                    door.state.text
                }}</span>
            </span>
        </button>
    </div>
</template>
