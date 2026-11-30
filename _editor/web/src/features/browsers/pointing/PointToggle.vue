<!-- The live browser's Point press, in its toolbar beside Take over and never on with it (LiveBrowser.vue decides which
     one is): lit while pointing, and counting what is picked and not sent yet. -->
<script setup lang="ts">
import { Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { Pointing } from "./usePointing";

defineProps<{
    pointing: Pointing;
    // The toolbar is narrow: the press keeps its glyph and count, not its word.
    compact: boolean;
}>();
const emit = defineEmits<{ toggle: [] }>();
const t = useT();
</script>

<template>
    <button
        type="button"
        :class="ui.chip({ on: pointing.on.value }, `ml-1 shrink-0 font-medium text-content`)"
        :aria-pressed="pointing.on.value"
        :aria-label="t(`browsers.point.toggle`)"
        v-tooltip.bottom="{
            title: t(`browsers.point.toggle`),
            note: pointing.picks.value.length > 0 ? t(`browsers.point.picked`, { count: pointing.picks.value.length }) : t(`browsers.point.toggleNote`),
        }"
        @click="emit(`toggle`)"
    >
        <Icon name="pointer" class="text-2xs" />
        <span v-if="!compact">{{ t(`browsers.point.toggle`) }}</span>
        <span v-if="pointing.picks.value.length > 0" class="tabular-nums text-link">{{ pointing.picks.value.length }}</span>
    </button>
</template>
