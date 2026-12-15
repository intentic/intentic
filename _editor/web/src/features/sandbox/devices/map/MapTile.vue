<!-- ONE CONTAINER ON THE PICTURE OF ITS COMPUTER: a plate in the engine, as wide as what it may take. Its face is what tells
     it apart at a glance (its logo and name, where it stands, the memory it takes of its share) and only the facts that are
     news, as the kit's own glyphs (groupChips: a warning in words, ports and a synced folder as glyphs). Pressing it opens
     it in the inspector beside the picture; while sandboxes are being picked for a batch, it is picked instead. -->
<script setup lang="ts">
import { cardStatus, groupChips, Icon, isUntitled, SandboxLogo, type Tip, toneInk, type StatusVariant } from "@intentic/ui";
import { formatBinaryBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { MapTile } from "./machineMap";

const t = useT();

const {
    tile,
    image,
    open = false,
    picking = false,
    picked = false,
    refusal,
    busy = false,
    lit = false,
} = defineProps<{
    tile: MapTile;
    image?: string | null | undefined;
    /** It is the part open in the inspector. */
    open?: boolean;
    /** Sandboxes are being picked for a batch: a press picks rather than opens. */
    picking?: boolean;
    picked?: boolean;
    /** Why a batch cannot take it, said on its hover while picking; one that cannot stays drawn, its mark dead. */
    refusal?: Tip | undefined;
    busy?: boolean;
    /** Its slice of the memory bar is under the pointer. */
    lit?: boolean;
}>();

const emit = defineEmits<{ press: [event: MouseEvent]; hover: [on: boolean] }>();

const status = computed(() => cardStatus(tile.group, busy));
const DOT = {
    success: `bg-success`,
    warning: `bg-warning`,
    danger: `bg-danger`,
    info: `bg-info`,
    neutral: `bg-subtle`,
    primary: `bg-primary`,
} as const satisfies Record<StatusVariant, string>;
const name = computed(() => (isUntitled(tile.group) ? t(`ui.deviceDetail.unnamed`) : tile.group.title));
// What it takes of its share, while it runs: "6.2 of 16 GiB", or what it takes alone where it was given no ceiling.
const memory = computed(() => {
    if (!tile.running || tile.usedBytes === undefined) {
        return tile.capBytes === undefined ? undefined : formatBinaryBytes(tile.capBytes);
    }
    return tile.capBytes === undefined
        ? formatBinaryBytes(tile.usedBytes)
        : t(`sandbox.placement.usedOf`, { used: formatBinaryBytes(tile.usedBytes), total: formatBinaryBytes(tile.capBytes) });
});
const fill = computed(() =>
    tile.running && tile.usedBytes !== undefined && tile.capBytes !== undefined && tile.capBytes > 0 ? Math.min(1, tile.usedBytes / tile.capBytes) : undefined,
);
const chips = computed(() => groupChips(tile.group));
</script>

<template>
    <button
        type="button"
        data-map-tile
        class="relative flex min-w-0 basis-0 flex-col gap-1 rounded-lg px-2.5 py-2 text-left transition-[background-color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
        :class="[
            tile.runner ? `min-w-24` : `min-w-32`,
            open ? `bg-primary-500/10 ring-1 ring-primary-500/70` : lit ? `bg-content/10` : `bg-content/5 hover:bg-content/10`,
            picked ? `ring-2 ring-primary-500` : ``,
            picking && refusal !== undefined ? `cursor-not-allowed opacity-50` : ``,
        ]"
        :style="{ flexGrow: tile.weight }"
        :aria-label="name"
        :aria-pressed="picking ? picked : open"
        :aria-disabled="picking && refusal !== undefined ? true : undefined"
        v-tooltip.top="picking ? refusal : undefined"
        @click="(event) => emit(`press`, event)"
        @mouseenter="emit(`hover`, true)"
        @mouseleave="emit(`hover`, false)"
    >
        <span class="flex min-w-0 items-center gap-1.5">
            <SandboxLogo :image="image" :name="isUntitled(tile.group) ? undefined : tile.group.title" :size="16" />
            <span class="min-w-0 flex-1 truncate text-xs font-medium" :class="tile.running ? `text-content` : `text-muted`">{{ name }}</span>
            <Icon v-if="picking" :name="picked ? `check-circle` : `circle`" class="shrink-0 text-xs" :class="picked ? `text-primary-500` : `text-subtle`" aria-hidden="true" />
        </span>
        <!-- Where it stands, in a dot; a word only where the dot is not enough (stopped, asleep, an interrupted update). -->
        <span class="flex min-w-0 items-center gap-1.5 text-2xs" :class="status.variant === `warning` ? `text-warning` : `text-subtle`">
            <Icon v-if="busy" name="spinner" spin class="shrink-0 text-2xs text-info" aria-hidden="true" />
            <span v-else class="size-1.5 shrink-0 rounded-full" :class="DOT[status.variant]" aria-hidden="true" />
            <span v-if="busy || !tile.running || memory === undefined" class="shrink-0">{{ status.label }}</span>
            <span v-if="(busy || !tile.running) && memory" aria-hidden="true">·</span>
            <span v-if="memory" class="min-w-0 truncate tabular-nums" v-tooltip.top="status.hint">{{ memory }}</span>
        </span>
        <span v-if="tile.self || chips.length > 0" class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs">
            <span v-if="tile.self" class="shrink-0 text-info">{{ t(`sandbox.placement.here`) }}</span>
            <span
                v-for="chip in chips"
                :key="chip.key"
                class="inline-flex min-w-0 items-center gap-0.5"
                :class="chip.tone === `warning` ? toneInk(`warning`) : `text-subtle`"
                :aria-label="chip.label"
                v-tooltip.top="chip.hint ?? chip.label"
            >
                <Icon :name="chip.icon" class="shrink-0 text-2xs" aria-hidden="true" />
                <span v-if="chip.text" class="truncate">{{ chip.text }}</span>
            </span>
        </span>
        <span v-if="fill !== undefined" class="mt-auto block h-0.5 overflow-hidden rounded-full bg-content/10" aria-hidden="true">
            <span class="block h-full rounded-full bg-content/40" :style="{ width: `${(fill * 100).toFixed(1)}%` }" />
        </span>
    </button>
</template>
