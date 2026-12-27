<!-- A connection's mark at the head of its row: what it is, drawn (its operating system, its brand, its site's icon), with
     its state as a dot on the corner, as a computer's card on the Devices board wears both. A spinner takes the dot's place
     while something is moving it. In its colours while it works; the same shape in gray while it is off or not made yet,
     since which computer is asleep is the first thing its row is read for. -->
<script setup lang="ts">
import { BrandMark, type StatusVariant, type TooltipValue, toneDot } from "@intentic/ui";
import { computed } from "vue";
import type { CapabilityMark } from "../../models/capabilities/tiles";

const { mark, favicon, tone, label, busy = false } = defineProps<{
    mark: CapabilityMark & { readonly says?: string | undefined };
    /** The connection's name, for a mark with nothing else to draw. */
    name: string;
    /** The icon of the site it is on, over the tile's own mark. */
    favicon?: string | undefined;
    /** The row's own mark size, as its lead slot hands it over. */
    size: number;
    /** Undefined for a connection that does not exist yet: a hollow dot. */
    tone?: StatusVariant | undefined;
    /** The state in words, for the hover and a screen reader. */
    label: string;
    busy?: boolean;
}>();

const resting = computed(() => tone === undefined || tone === `neutral`);
// A brand's own plate only darkens under a filter: at rest its logo is drawn in the text's gray, on the plate a glyph has.
const quietLogo = computed(() => resting.value && favicon === undefined && mark.logo !== undefined);
const tip = computed<TooltipValue>(() => (mark.says === undefined ? label : { title: mark.says, note: label }));
const spoken = computed(() => (mark.says === undefined ? label : `${mark.says}, ${label}`));
</script>

<template>
    <span class="relative flex shrink-0" role="img" :aria-label="spoken" v-tooltip.top="tip">
        <BrandMark
            :size="size"
            :name="name"
            :logo="mark.logo"
            :favicon="favicon"
            :icon="mark.icon"
            :tint="resting ? undefined : mark.tint"
            :plain="quietLogo"
            :class="quietLogo ? `rounded-lg border border-line bg-content/5` : resting && favicon !== undefined ? `grayscale` : ``"
        />
        <span v-if="busy" class="absolute -right-1 -bottom-1 flex size-3.5 items-center justify-center rounded-full bg-card">
            <Icon name="spinner" spin class="text-2xs text-info" aria-hidden="true" />
        </span>
        <span v-else-if="tone === undefined" class="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border border-line-strong bg-card ring-2 ring-card" />
        <span v-else :class="toneDot(tone, `absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-card`)" />
    </span>
</template>
