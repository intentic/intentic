<!-- THIS COMPUTER ON THE BAR OF INTENTIC OS'S SCREEN, at the strip's left end: the one place of that screen that is no tab of
     the browser's, a press or Super+0 away (the app's shell/places.rs). In front, it is lifted out of the strip as a tab in
     front is, so one thing is risen from it whichever of the two the screen shows. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import StripLift from "../../../features/browsers/strip/StripLift.vue";
import { openThisComputerSpace } from "../../../shell/os/osShell";

defineProps<{ front: boolean }>();

const t = useT();
// The lift is as wide as the button and its room at either side.
const WIDTH_PX = 36;
</script>

<template>
    <div class="relative ms-2 flex h-8 shrink-0 items-center" :style="{ width: `${WIDTH_PX}px` }">
        <StripLift v-if="front" :left="0" :width="WIDTH_PX" />
        <button
            type="button"
            data-place="this-computer"
            :class="ui.iconButton({ size: `md`, round: true }, `relative mx-auto`)"
            :aria-current="front ? `page` : undefined"
            :aria-label="t(`sandbox.sandboxSwitcher.thisComputer`)"
            v-tooltip.bottom="{ title: t(`sandbox.sandboxSwitcher.thisComputer`), note: t(`shell.os.shortcut`, { number: 0 }) }"
            @click="openThisComputerSpace()"
        >
            <Icon name="desktop" class="text-xs" aria-hidden="true" />
        </button>
    </div>
</template>
