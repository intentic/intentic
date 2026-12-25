<script setup lang="ts">
import { Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { StageField } from "../../models/browsers/stageField";

// What a finger cannot do on a live picture by itself: bring up the keyboard, and be a mouse with a cursor of its own
// rather than a finger on glass, for what is too small to hit. In a phone's bar, or over the picture on a tablet.
defineProps<{
    readonly field: StageField;
    // Left out where the trackpad's switch stands elsewhere.
    readonly trackpad?: { readonly on: boolean; readonly set: (on: boolean) => void } | undefined;
}>();
const t = useT();
</script>

<template>
    <button
        type="button"
        :class="ui.iconButton({ size: `xl`, on: field.softKeyboard.value })"
        :aria-label="t(`browsers.browserView.keyboard`)"
        :aria-pressed="field.softKeyboard.value"
        @mousedown.prevent
        @click="field.softKeyboard.value ? field.shutKeyboard() : field.openKeyboard()"
    >
        <Icon name="keyboard" class="text-lg" />
    </button>
    <button
        v-if="trackpad"
        type="button"
        :class="ui.iconButton({ size: `xl`, on: trackpad.on })"
        :aria-label="t(`browsers.browserView.trackpad`)"
        :aria-pressed="trackpad.on"
        @mousedown.prevent
        @click="trackpad.set(!trackpad.on)"
    >
        <Icon name="trackpad" class="text-lg" />
    </button>
</template>
