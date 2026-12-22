<!-- What leads an item's row: its platform's brand mark, or for an action the same footprint wearing the rail's glyph for actions. -->
<script setup lang="ts">
import type { ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { BrandMark, Icon } from "@intentic/extension-ui";

const {
    item,
    name,
    logo,
    size,
    quiet = false,
    idle = false,
} = defineProps<{
    item: ApprovalSummary;
    name: string;
    logo?: string | undefined;
    size: number;
    /** In a row whose decision is already made, or a list: an action's glyph drawn smaller. */
    quiet?: boolean;
    /** A finished item's, which nothing can be done with. */
    idle?: boolean;
}>();
</script>

<template>
    <BrandMark v-if="item.kind === `post`" :size="size" :name="name" :logo="logo" :idle="idle" />
    <span
        v-else
        class="flex shrink-0 items-center justify-center rounded-md bg-overlay text-muted"
        :class="[quiet ? `text-xs` : `text-sm`, { 'opacity-60': idle }]"
        :style="{ width: `${size}px`, height: `${size}px` }"
        ><Icon name="bolt"
    /></span>
</template>
