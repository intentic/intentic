<script setup lang="ts">
import { Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { brightnessError } from "../device/intenticOs/brightness";
import BrightnessSlider from "../device/intenticOs/BrightnessSlider.vue";
import PanelHead from "./PanelHead.vue";

// THE BRIGHTNESS of the laptop's own screen, under its sign.

const t = useT();
</script>

<template>
    <div class="flex flex-col gap-2.5 pb-1">
        <PanelHead :title="t(`desktop.os.brightness.title`)" />
        <BrightnessSlider />
        <Notice v-if="brightnessError" tone="warning" class="text-2xs" :dismiss-label="t(`ui.action.dismiss`)" @dismiss="brightnessError = undefined">
            <span class="block font-medium">{{ t(`desktop.os.brightness.didntChange`) }}</span>
            <span class="mt-0.5 block font-mono break-words">{{ brightnessError }}</span>
        </Notice>
    </div>
</template>
