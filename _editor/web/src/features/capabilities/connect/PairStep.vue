<!-- One step of a pairing, in order down a line: its glyph on the line, a few words, and what the step is done with under
     them. A computer's pairing (hosts/HostConnectDialog.vue) and a phone's (PhoneConnectDialog.vue) draw with it; the
     list around them is an `<ol>`. -->
<script setup lang="ts">
import type { IconName } from "@intentic/ui/icons";

const { waiting = false, last = false } = defineProps<{
    icon: IconName;
    label: string;
    /** Out of the reader's hands: the glyph beats while the machine is waited for. */
    waiting?: boolean;
    /** Nothing follows it, so the line ends here. */
    last?: boolean;
}>();
</script>

<template>
    <li class="flex gap-3">
        <span class="flex flex-col items-center">
            <span
                class="grid size-8 shrink-0 place-items-center rounded-full bg-content/8"
                :class="waiting ? `text-muted motion-safe:animate-pulse` : `text-accent`"
            >
                <Icon :name="icon" />
            </span>
            <span v-if="!last" class="min-h-3 w-px flex-1 bg-line" aria-hidden="true" />
        </span>
        <div class="flex min-w-0 flex-1 flex-col gap-2" :class="last ? `` : `pb-4`">
            <div class="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1">
                <span class="text-sm" :class="waiting ? `text-muted` : `text-content`" :role="waiting ? `status` : undefined">{{ label }}</span>
                <slot name="beside" />
            </div>
            <slot />
        </div>
    </li>
</template>
