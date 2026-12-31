<!-- A sandbox not made yet, where the others show their logo. -->
<script setup lang="ts">
import { basePx, Icon } from "@intentic/ui";

defineProps<{ size: number }>();
</script>

<template>
    <span
        class="flex shrink-0 items-center justify-center rounded-lg border border-dashed border-line-strong text-sm text-muted"
        :style="{ width: basePx(size), height: basePx(size) }"
        aria-hidden="true"
        ><Icon name="box-plus"
    /></span>
</template>
