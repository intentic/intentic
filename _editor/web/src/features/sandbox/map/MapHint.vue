<!-- What the map's line says with nothing in focus: how to read the drawing. -->
<script setup lang="ts">
import { Icon, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

const t = useT();
const { coarse } = useDevice();
</script>

<template>
    <span class="flex min-w-0 items-center gap-2 text-xs text-muted">
        <Icon name="sitemap" class="shrink-0" />
        <span class="truncate-hover">{{ coarse ? t(`sandbox.sandboxMap.hintTouch`) : t(`sandbox.sandboxMap.hint`) }}</span>
    </span>
</template>
