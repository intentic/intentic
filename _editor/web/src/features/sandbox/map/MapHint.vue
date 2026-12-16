<!-- What the map's line says with nothing in focus: how to read the drawing. -->
<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

const t = useT();
</script>

<template>
    <span class="flex min-w-0 items-center gap-2 text-xs text-muted">
        <Icon name="sitemap" class="shrink-0" />
        <span class="truncate">{{ t(`sandbox.sandboxMap.hint`) }}</span>
    </span>
</template>
