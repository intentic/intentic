<!-- One app in the Apps view's grid, whoever made it: its mark, its name, and what is true of it now in one vocabulary. A
     point under it while it is up, in its state's tone; a ring round it while something of it is on its way; at its corner
     what it asks of the reader; the computer it is for at its foot. A second line only where the name does not say enough. -->
<script setup lang="ts">
import { Icon, type IconName, ProgressRing, type Signal, toneDot, toneInk } from "@intentic/ui";
import { ICON_SIZE } from "./iconGrid";

const { ring } = defineProps<{
    name: string;
    point?: Signal | undefined;
    /** How far it has come, 0 to 100, or `turning` where nothing counts it. */
    ring?: number | `turning` | undefined;
    corner?: { readonly icon: IconName; readonly tone: Signal } | undefined;
    /** The kind of computer it is for, where that is not the sandbox. */
    foot?: IconName | undefined;
    note?: string | undefined;
    /** Not there yet, or on its way out. */
    quiet?: boolean;
}>();
</script>

<template>
    <button
        type="button"
        class="flex min-w-0 cursor-pointer flex-col items-center gap-1 rounded-xl px-1 pt-1.5 pb-1.5 transition-colors hover:bg-overlay/70 focus-visible:bg-overlay focus:outline-none aria-expanded:bg-overlay/70"
    >
        <span class="relative flex size-14 items-center justify-center">
            <slot />
            <ProgressRing
                v-if="ring !== undefined"
                :value="ring === `turning` ? 25 : ring"
                :size="ICON_SIZE + 12"
                :stroke="2"
                class="absolute inset-0 text-primary-600"
                :class="ring === `turning` ? `animate-spin` : ``"
            />
            <Icon v-if="corner !== undefined" :name="corner.icon" class="absolute top-0.5 right-0.5 rounded-full bg-card text-sm" :class="toneInk(corner.tone)" />
            <span v-if="foot !== undefined" class="absolute right-0.5 bottom-0.5 flex size-4.5 items-center justify-center rounded-full bg-card text-muted ring-1 ring-line-subtle">
                <Icon :name="foot" class="text-2xs" />
            </span>
            <span v-if="point !== undefined" :class="toneDot(point, `absolute bottom-0 left-1/2 size-1.5 -translate-x-1/2 rounded-full`)" aria-hidden="true" />
        </span>
        <span class="flex max-w-full flex-col items-center gap-0.5">
            <span class="line-clamp-2 max-w-full text-center text-xs leading-tight wrap-break-word" :class="quiet ? `text-muted` : `text-content`">{{ name }}</span>
            <span v-if="note !== undefined" class="max-w-full truncate text-2xs leading-tight text-subtle">{{ note }}</span>
        </span>
    </button>
</template>
