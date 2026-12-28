<!-- ONE CONTAINER IN THE PICTURE OF ITS COMPUTER, as a line: its logo and name, only what is news about it (a warning in
     words, ports and a synced folder as the kit's glyphs), then the memory it takes, as a bar on the computer's own scale
     and as a figure. One that is not running takes none, so where the bar would be is the word for why. Pressing it opens
     it in the inspector beside the picture; while sandboxes are being picked for a batch, it is picked instead. -->
<script setup lang="ts">
import { cardStatus, groupChips, Icon, isUntitled, SandboxLogo, type Tip, toneInk } from "@intentic/ui";
import { formatBinaryBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { type MapSandbox, memoryBar, usedBeside } from "./machineMap";
import MapMeter from "./MapMeter.vue";
import { MAP_BAR, MAP_FIGURE, MAP_ROW } from "./panel";

const t = useT();

const {
    entry,
    image,
    totalBytes,
    whose,
    open = false,
    picking = false,
    picked = false,
    refusal,
    busy = false,
    lit = false,
} = defineProps<{
    entry: MapSandbox;
    image?: string | null | undefined;
    /** All the memory the computer's engine has: the scale of the bar. */
    totalBytes: number | undefined;
    /** Whose runner it is, on a runner. */
    whose?: string | undefined;
    /** It is the part open in the inspector. */
    open?: boolean;
    /** Sandboxes are being picked for a batch: a press picks rather than opens. */
    picking?: boolean;
    picked?: boolean;
    /** Why a batch cannot take it, said on its hover while picking; one that cannot stays drawn, its mark dead. */
    refusal?: Tip | undefined;
    busy?: boolean;
    /** Its slice of the computer's memory is under the pointer. */
    lit?: boolean;
}>();

const emit = defineEmits<{ press: [event: MouseEvent]; hover: [on: boolean] }>();

const status = computed(() => cardStatus(entry.group, busy));
const name = computed(() => (isUntitled(entry.group) ? t(`ui.deviceDetail.unnamed`) : entry.group.title));
const bar = computed(() => memoryBar(entry, totalBytes));
const chips = computed(() => groupChips(entry.group));
const takes = computed(() => (entry.running && !busy ? entry.usedBytes : undefined));
</script>

<template>
    <button
        type="button"
        data-map-tile
        :class="[
            MAP_ROW,
            (picking ? picked : open) ? `ui-row-select-on` : lit ? `bg-content/5` : ``,
            picking && refusal !== undefined ? `cursor-not-allowed opacity-50` : ``,
        ]"
        :aria-label="name"
        :aria-pressed="picking ? picked : open"
        :aria-disabled="picking && refusal !== undefined ? true : undefined"
        v-tooltip.top="picking ? refusal : undefined"
        @click="(event) => emit(`press`, event)"
        @mouseenter="emit(`hover`, true)"
        @mouseleave="emit(`hover`, false)"
    >
        <!-- The box a batch ticks stands where the logo does, so nothing moves when picking starts. -->
        <span class="flex size-4.5 shrink-0 items-center justify-center">
            <Icon v-if="picking" :name="picked ? `check-circle` : `circle`" class="text-sm" :class="picked ? `text-primary-500` : `text-subtle`" aria-hidden="true" />
            <SandboxLogo v-else :image="image" :name="isUntitled(entry.group) ? undefined : entry.group.title" :size="18" />
        </span>
        <span class="flex min-w-0 flex-1 items-center gap-2.5 text-2xs">
            <span class="min-w-0 truncate text-xs" :class="entry.running ? `text-content` : `text-muted`" data-select-title>{{ name }}</span>
            <span v-if="entry.self" class="shrink-0 text-info">{{ t(`sandbox.placement.here`) }}</span>
            <span v-if="whose" class="min-w-0 truncate text-subtle">{{ whose }}</span>
            <span
                v-for="chip in chips"
                :key="chip.key"
                class="inline-flex min-w-0 shrink-0 items-center gap-1"
                :class="chip.tone === `warning` ? toneInk(`warning`) : `text-subtle`"
                :aria-label="chip.label"
                v-tooltip.top="chip.hint ?? chip.label"
            >
                <Icon :name="chip.icon" class="shrink-0 text-2xs" aria-hidden="true" />
                <span v-if="chip.text" class="truncate">{{ chip.text }}</span>
            </span>
        </span>
        <span :class="MAP_BAR" aria-hidden="true"><MapMeter v-if="takes !== undefined && bar" v-bind="bar" :lit="lit ? entry.group.sandboxId : undefined" /></span>
        <span :class="MAP_FIGURE">
            <template v-if="takes !== undefined">
                <span class="text-content">{{ usedBeside(takes, entry.capBytes) }}</span>
                {{ entry.capBytes === undefined ? `` : t(`sandbox.placement.ofTotal`, { total: formatBinaryBytes(entry.capBytes) }) }}
            </template>
            <span v-else class="inline-flex items-center gap-1.5" :class="status.variant === `warning` ? toneInk(`warning`) : ``" v-tooltip.top="busy ? undefined : status.hint">
                <Icon v-if="busy" name="spinner" spin class="text-2xs text-info" aria-hidden="true" />{{ status.label }}
            </span>
        </span>
    </button>
</template>
