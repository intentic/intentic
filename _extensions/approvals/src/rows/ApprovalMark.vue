<!-- What leads an item: its platform's brand mark, or for an action the face of the role it acts as. -->
<script setup lang="ts">
import type { ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { BrandMark } from "@intentic/extension-ui";
import KindMark from "./KindMark.vue";

const { item, name, logo, size, idle = false } = defineProps<{
    item: ApprovalSummary;
    /** The platform's own name, for a post. */
    name: string;
    logo?: string | undefined;
    size: number;
    idle?: boolean;
}>();
</script>

<template>
    <BrandMark v-if="item.kind === `post`" :size="size" :name="name" :logo="logo" :idle="idle" />
    <KindMark v-else icon="bolt" :acts-as="item.actsAs" :size="size" :idle="idle" />
</template>
