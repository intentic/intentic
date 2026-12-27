<!-- Everything over the composer as small icons, the one that stands lit: at the end of the dock's line, or alone while the dock is folded or another strip has its place. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { DOCK_INK, type DockEntry, useDock } from "./dockSeats";

const t = useT();

const dock = useDock();
const marks = computed(() => dock?.strips.value?.marks ?? []);
// Another strip drawn in the dock's place is the lit one, whichever line the dock would stand.
const lit = computed(() => (marks.value.some(({ on }) => on) ? undefined : dock?.shown.value?.seat));
// How many it stands for, where the line itself is not there to say it.
const counted = ({ seat, count = 1 }: DockEntry): boolean => count > 1 && seat !== lit.value;
const press = ({ seat }: DockEntry): void => (seat === lit.value ? dock?.fold() : dock?.pick(seat));
</script>

<template>
    <span v-if="dock !== undefined" class="flex items-center gap-0.5" role="group" :aria-label="t(`chat.dock.all`)" data-dock-seats>
        <button
            v-for="line in dock.lines.value"
            :key="line.seat"
            type="button"
            :class="counted(line) ? ui.textButton({ tone: `quiet`, size: `xs` }, `px-1`) : ui.iconButton({ size: `sm`, on: line.seat === lit })"
            :aria-pressed="line.seat === lit"
            :aria-label="line.label"
            :data-dock-seat-icon="line.seat"
            v-tooltip.top="line.seat === lit ? { title: line.label, note: t(`chat.askDock.fold`) } : line.label"
            @click="press(line)"
        >
            <Icon :name="line.icon" :spin="line.spin ?? false" class="text-xs" :class="DOCK_INK[line.tone]" />
            <span v-if="counted(line)" class="text-3xs text-muted tabular-nums">{{ line.count }}</span>
        </button>
        <button
            v-for="mark in marks"
            :key="mark.key"
            type="button"
            :class="ui.iconButton({ size: `sm`, on: mark.on })"
            :aria-pressed="mark.on"
            :aria-label="mark.label"
            :data-strip-icon="mark.key"
            v-tooltip.top="mark.label"
            @click="mark.press()"
        >
            <Icon :name="mark.icon" class="text-xs text-subtle" />
        </button>
    </span>
</template>
