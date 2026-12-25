<script setup lang="ts">
import { t } from "@intentic/ui/i18n";
import { usePhoneStage } from "../../components/phoneStage";
import type { StageInput } from "../../features/browsers/stageInput";
import type { BrowserView } from "../../features/browsers/useBrowserView";
import type { BrowserCommand } from "../../models/browsers/keyIntent";
import StageField from "../../parts/live-stage/StageField.vue";
import StageTouch from "../../parts/live-stage/StageTouch.vue";

// What the live browser's stage draws for input (stageInput.ts): the keyboard's hidden field with trackpad mode's cursor,
// and on a tablet, which has no bar in the thumb's reach, the presses for its keyboard and trackpad mode.
const { view, onCommand } = defineProps<{
    readonly input: StageInput;
    readonly view: BrowserView;
    readonly interactive: boolean;
    readonly onCommand: (command: BrowserCommand) => void;
}>();
const { phone, touch } = usePhoneStage();
const listeners = {
    keydown: (event: KeyboardEvent): void => view.onKeyDown(event, onCommand),
    beforeinput: view.onBeforeInput,
    input: view.onInput,
    compositionupdate: view.onCompositionUpdate,
    compositionend: view.onCompositionEnd,
    paste: view.onPaste,
};
</script>

<template>
    <StageField
        :field="input.field"
        :label="t(`browsers.browserView.keyboardField`)"
        :listeners="listeners"
        :dot="interactive ? input.trackpadDot.value : undefined"
    />
    <div v-if="touch && !phone && interactive" class="absolute bottom-3 right-3 z-[2] flex rounded-lg border border-line bg-card shadow-lg">
        <StageTouch :field="input.field" :trackpad="{ on: view.trackpad.value, set: view.setTrackpad }" />
    </div>
</template>
