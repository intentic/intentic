<!-- THE WAY TO A SANDBOX, DRAWN: this page, the computer, what is on it, and the join that is broken. -->
<script setup lang="ts">
import { Icon, type IconName, toneInk, toneRim } from "@intentic/ui";

export interface DoorStop {
    readonly icon: IconName;
    readonly label: string;
    /** Past the broken join, or not known at all: drawn dashed and dim. */
    readonly dim?: boolean;
}

// `broken` is the join before the stop of that index.
const { stops, broken } = defineProps<{ stops: readonly DoorStop[]; broken: number }>();

const BADGE = `grid size-4 place-items-center rounded-full border bg-overlay text-[0.5rem]`;
const holds = (index: number): boolean => index < broken;
</script>

<template>
    <div class="flex items-start" aria-hidden="true">
        <template v-for="(stop, index) in stops" :key="index">
            <!-- From plate to plate, and as high as one, so its line runs through their middle. -->
            <span v-if="index > 0" class="relative -mx-5 flex h-10 w-14 shrink-0 items-center justify-center" :data-join="holds(index) ? `holds` : `broken`">
                <span class="absolute inset-x-0 border-t" :class="holds(index) ? `border-line-strong` : `border-dashed border-line`" />
                <span v-if="holds(index)" class="relative" :class="[BADGE, toneRim(`success`, `soft`), toneInk(`success`)]"><Icon name="check" /></span>
                <span v-else-if="index === broken" class="relative" :class="[BADGE, toneRim(`danger`, `soft`), toneInk(`danger`)]"><Icon name="times" /></span>
            </span>
            <span class="flex w-20 shrink-0 flex-col items-center gap-1.5">
                <span
                    class="relative grid size-10 place-items-center rounded-lg border text-base"
                    :class="stop.dim ? `border-dashed border-line text-subtle` : `border-line bg-card text-content`"
                >
                    <Icon :name="stop.icon" />
                </span>
                <span class="max-w-full truncate text-2xs" :class="stop.dim ? `text-subtle` : `text-content`">{{ stop.label }}</span>
            </span>
        </template>
    </div>
</template>
