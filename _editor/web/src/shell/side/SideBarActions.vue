<!-- The side panel's own press at the end of its bar after the tools of the tab on screen: the tab into its own section.
     Presentational: the panel decides whether it applies and answers it. The bar's other presses are gestures on the
     panel's edge instead — filling the middle or splitting, tucking away — which the seam already makes. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

const { home } = defineProps<{
    // The section the tab on screen opens in ("Open in Devices"); undefined where it has none.
    home?: string | undefined;
}>();
const emit = defineEmits<{ home: [] }>();

const t = useT();
</script>

<template>
    <div v-if="home !== undefined" class="flex shrink-0 items-center gap-0.5 px-1">
        <!-- Going to another place in the app, as every "open in" link draws it: not full screen's corners, which a tab's own
             tools may carry beside it (a computer's screen). -->
        <button
            type="button"
            :class="ui.iconButton({ size: `md` })"
            :aria-label="t(`shell.sidePanel.openIn`, { section: home })"
            v-tooltip.bottom="{ title: t(`shell.sidePanel.openIn`, { section: home }) }"
            @click="emit(`home`)"
        >
            <Icon name="arrow-up-right" class="text-xs" />
        </button>
    </div>
</template>
