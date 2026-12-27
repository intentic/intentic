<script setup lang="ts">
import type { IntenticOsPointerDevice } from "@intentic/sandbox-contract/schemas/intentic-os-pointer";
import { Picker, Row, RowGroup, ToggleSwitch, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted } from "vue";
import { layoutOf, layoutOptionsOf, STANDARD, variantOptionsOf } from "../device/intenticOs/keyboardCard";
import {
    pointer,
    pointerError,
    setAcceleration,
    setHighVisibility,
    setNaturalScroll,
    setPointerSpeed,
    setTapToClick,
} from "../device/intenticOs/pointer";
import { keyboard, keyboardChanging, keyboardError, keyboardLayouts, loadKeyboardLayouts, setKeyboard } from "../device/intenticOs/settings";
import SettingFailure from "./SettingFailure.vue";

// THE KEYBOARD AND THE POINTER: the layout, every one to pick from by name, its variant, and a line to type into to try
// it; then the touchpad and the mouse, each while one is plugged in. A change is made at once, this window's own keys and
// pointer included, so trying it is using it.

const t = useT();

// Every layout the system knows, once per window: read as the section first shows.
onMounted(() => void loadKeyboardLayouts());

const layouts = computed(() => (keyboardLayouts.value === undefined ? [] : layoutOptionsOf(keyboardLayouts.value)));
const variants = computed(() =>
    keyboard.value === undefined ? [] : variantOptionsOf(layoutOf(keyboardLayouts.value, keyboard.value.layout), t(`desktop.os.keyboard.standard`)),
);

const pickLayout = (layout: string | undefined): void => {
    if (layout !== undefined && layout !== keyboard.value?.layout) {
        void setKeyboard(layout);
    }
};
const pickVariant = (variant: string | undefined): void => {
    const status = keyboard.value;
    if (status !== undefined && variant !== undefined && variant !== (status.variant ?? STANDARD)) {
        void setKeyboard(status.layout, variant === STANDARD ? undefined : variant);
    }
};

const pointers = computed(() => {
    const status = pointer.value;
    return ([`touchpad`, `mouse`] as const satisfies readonly IntenticOsPointerDevice[]).flatMap((device) => {
        const set = status?.[device] ?? undefined;
        // Only a touchpad has a tap to click with, and only a mouse an acceleration to switch.
        const tap = device === `touchpad` ? status?.touchpad?.tap : undefined;
        const acceleration = device === `mouse` ? status?.mouse?.acceleration : undefined;
        return set === undefined ? [] : [{ device, set, tap, acceleration }];
    });
});
const slid = (device: IntenticOsPointerDevice, event: Event): void => {
    // SAFETY: bound on the range inputs below, whose value is its number as text.
    setPointerSpeed(device, Number((event.target as HTMLInputElement).value));
};
</script>

<template>
    <div class="flex flex-col gap-6">
        <SettingFailure v-model="keyboardError" :title="t(`desktop.os.keyboard.didntChange`)" />
        <RowGroup v-if="keyboard" :label="t(`desktop.os.keyboard.title`)" :aria-busy="keyboardChanging">
            <Row :title="t(`desktop.os.keyboard.layout`)">
                <template #control>
                    <!-- A hundred layouts and more: the picker brings its own box to find one by name. -->
                    <Picker
                        v-if="layouts.length > 0"
                        :model-value="keyboard.layout"
                        :options="layouts"
                        variant="ghost"
                        class="shrink-0"
                        :disabled="keyboardChanging"
                        :search-threshold="0"
                        :aria-label="t(`desktop.os.keyboard.layout`)"
                        :header="t(`desktop.os.keyboard.layout`)"
                        @update:model-value="pickLayout"
                    />
                </template>
            </Row>
            <Row v-if="variants.length > 0" :title="t(`desktop.os.keyboard.variant`)">
                <template #control>
                    <Picker
                        :model-value="keyboard.variant ?? STANDARD"
                        :options="variants"
                        variant="ghost"
                        class="shrink-0"
                        :disabled="keyboardChanging"
                        :aria-label="t(`desktop.os.keyboard.variant`)"
                        :header="t(`desktop.os.keyboard.variant`)"
                        @update:model-value="pickVariant"
                    />
                </template>
            </Row>
            <Row :title="t(`desktop.os.keyboard.tryIt`)">
                <template #control>
                    <input
                        type="text"
                        autocomplete="off"
                        spellcheck="false"
                        :placeholder="t(`desktop.os.keyboard.typeHere`)"
                        :aria-label="t(`desktop.os.keyboard.tryIt`)"
                        :class="ui.input({ size: `sm` }, `w-56`)"
                    />
                </template>
            </Row>
        </RowGroup>

        <SettingFailure v-model="pointerError" :title="t(`desktop.os.pointer.didntChange`)" />
        <RowGroup v-if="pointer?.highVisibility !== undefined">
            <Row as="label" :title="t(`desktop.os.pointer.highVisibility`)">
                <template #control>
                    <ToggleSwitch class="ui-switch-sm" :model-value="pointer.highVisibility" @update:model-value="setHighVisibility" />
                </template>
            </Row>
        </RowGroup>
        <RowGroup v-for="{ device, set, tap, acceleration } in pointers" :key="device" :label="t(`desktop.os.pointer.${device}`)" :data-pointer="device">
            <Row v-if="tap !== undefined" as="label" :title="t(`desktop.os.pointer.tap`)">
                <template #control><ToggleSwitch class="ui-switch-sm" :model-value="tap" @update:model-value="setTapToClick" /></template>
            </Row>
            <Row as="label" :title="t(`desktop.os.pointer.naturalScroll`)">
                <template #control>
                    <ToggleSwitch
                        class="ui-switch-sm"
                        :model-value="set.naturalScroll"
                        @update:model-value="(on: boolean) => setNaturalScroll(device, on)"
                    />
                </template>
            </Row>
            <Row :title="t(`desktop.os.pointer.speed`)">
                <template #control>
                    <span class="flex items-center gap-2 text-2xs text-subtle">
                        <span aria-hidden="true">{{ t(`desktop.os.pointer.slow`) }}</span>
                        <input
                            type="range"
                            min="-100"
                            max="100"
                            step="5"
                            :value="set.speed"
                            :aria-label="t(`desktop.os.pointer.speed`)"
                            class="w-40 cursor-pointer accent-primary-600"
                            @input="(event) => slid(device, event)"
                        />
                        <span aria-hidden="true">{{ t(`desktop.os.pointer.fast`) }}</span>
                    </span>
                </template>
            </Row>
            <Row v-if="acceleration !== undefined" as="label" :title="t(`desktop.os.pointer.acceleration`)">
                <template #control>
                    <ToggleSwitch class="ui-switch-sm" :model-value="acceleration" @update:model-value="setAcceleration" />
                </template>
            </Row>
        </RowGroup>
    </div>
</template>
