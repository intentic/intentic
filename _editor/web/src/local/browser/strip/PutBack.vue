<!-- The press in a window of its own that ends that: what is in it goes back on the strip, as the mark there does. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";

const emit = defineEmits<{ press: [] }>();
const t = useT();
</script>

<template>
    <button
        type="button"
        :class="ui.iconButton({ size: `md`, round: true })"
        :aria-label="t(`browsers.tabWindow.putBack`)"
        v-tooltip.bottom="t(`browsers.tabWindow.putBack`)"
        @click="emit(`press`)"
    >
        <Icon name="picture-in-picture" class="text-xs" />
    </button>
</template>
