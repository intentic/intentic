<!-- Folds the dock over the composer down to its icons, at the end of whatever stands in it. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useDock } from "./dockSeats";

const t = useT();
const dock = useDock();
</script>

<template>
    <button
        type="button"
        :class="ui.iconButton({ size: `sm`, tone: `subtle` })"
        :aria-label="t(`chat.askDock.fold`)"
        v-tooltip.top="t(`chat.askDock.fold`)"
        data-dock-fold
        @click="dock?.fold()"
    >
        <Icon name="chevron-down" class="text-2xs" />
    </button>
</template>
