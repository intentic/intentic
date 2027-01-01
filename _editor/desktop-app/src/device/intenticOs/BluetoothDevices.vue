<script setup lang="ts">
import type { IntenticOsBluetoothDevice } from "@intentic/sandbox-contract/schemas/intentic-os-bluetooth";
import { Button, Notice, ToggleSwitch, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount } from "vue";
import {
    adding,
    answerPairing,
    bluetooth,
    bluetoothBusy,
    bluetoothError,
    bluetoothSwitching,
    changeDevice,
    deviceIconOf,
    lookForDevices,
    looking,
    pairDevice,
    pairing,
    stopAdding,
    stopPairing,
    switchBluetooth,
} from "./bluetooth";

// BLUETOOTH, drawn the same in the system bar's panel (systemPanel/BluetoothPanel.vue) and in System settings
// (systemSettings/BluetoothPane.vue): on or off, and the devices this computer is paired with, those in use first. A device
// is one press: it connects, or a new one pairs. New ones are looked for while the reader adds one, which ends with this
// view: looking takes the radio from the headphones. What pairing asks stands right under the device it is about.

const t = useT();
defineProps<{
    /** In System settings: a device in use can be forgotten too, and the list does not scroll by itself. */
    roomy?: boolean;
}>();
onBeforeUnmount(() => void stopAdding());

const devices = computed(() => bluetooth.value?.devices ?? []);
const paired = computed(() => devices.value.filter((device) => device.paired));
const near = computed(() => (adding.value ? devices.value.filter((device) => !device.paired) : []));
const groups = computed(() => [
    { key: `paired`, devices: paired.value },
    { key: `near`, devices: near.value },
]);
const busy = computed(() => bluetoothSwitching.value || bluetoothBusy.value !== undefined || pairing.value !== undefined);

const press = (device: IntenticOsBluetoothDevice): void => {
    if (busy.value || device.connected) {
        return;
    }
    if (device.paired) {
        void changeDevice(device, `connect`);
    } else {
        void pairDevice(device);
    }
};
/** What is under way with it. */
const doingOf = (device: IntenticOsBluetoothDevice): string | undefined => {
    if (pairing.value?.address === device.address) {
        return pairing.value.ask === undefined ? t(`desktop.os.bluetooth.pairing`) : undefined;
    }
    if (bluetoothBusy.value?.address !== device.address || bluetoothBusy.value.verb === `forget`) {
        return undefined;
    }
    return bluetoothBusy.value.verb === `connect` ? t(`desktop.os.bluetooth.connecting`) : t(`desktop.os.bluetooth.disconnecting`);
};
const labelOf = (device: IntenticOsBluetoothDevice): string =>
    [
        device.name,
        t(`desktop.os.bluetooth.kind.${device.kind}`),
        device.connected ? t(`desktop.os.bluetooth.connected`) : undefined,
        device.battery === null ? undefined : t(`desktop.os.bluetooth.battery`, { percent: device.battery }),
    ]
        .filter((part) => part !== undefined)
        .join(`, `);
const failed = computed(() => {
    const error = bluetoothError.value;
    switch (error?.what) {
        case `pair`:
            return t(`desktop.os.bluetooth.couldNotPair`, { name: error.name });
        case `connect`:
            return t(`desktop.os.bluetooth.couldNotConnect`, { name: error.name });
        case `look`:
            return t(`desktop.os.bluetooth.couldNotLook`);
        default:
            return t(`desktop.os.bluetooth.didntChange`);
    }
});
/** Shown where the pointer or the keys are, as the Wi-Fi's are. */
const quietly = `opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100`;
</script>

<template>
    <div class="flex flex-col gap-1.5" :aria-busy="busy || looking">
        <div class="flex min-h-7 items-center gap-1.5">
            <slot name="title">
                <span class="min-w-0 flex-1 text-xs font-medium text-content">{{ t(`desktop.os.bluetooth.title`) }}</span>
            </slot>
            <ToggleSwitch
                v-if="bluetooth?.adapter"
                :model-value="bluetooth.enabled"
                :disabled="busy"
                :aria-label="t(`desktop.os.bluetooth.title`)"
                @update:model-value="(on: boolean) => switchBluetooth(on)"
            />
        </div>

        <p v-if="bluetooth && !bluetooth.adapter" class="text-2xs text-subtle">{{ t(`desktop.os.bluetooth.noAdapter`) }}</p>
        <p v-else-if="bluetooth && !bluetooth.enabled" class="text-2xs text-subtle">{{ t(`desktop.os.bluetooth.off`) }}</p>

        <template v-else-if="bluetooth">
            <p v-if="paired.length === 0 && !adding" class="text-2xs text-subtle">{{ t(`desktop.os.bluetooth.none`) }}</p>
            <template v-for="group in groups" :key="group.key">
                <p v-if="group.key === `near` && adding" class="flex min-h-7 items-center gap-1.5 text-2xs text-subtle">
                    <span class="min-w-0 flex-1 truncate">{{ looking ? t(`desktop.os.bluetooth.looking`) : t(`desktop.os.bluetooth.nearby`) }}</span>
                    <Icon v-if="looking" name="spinner" spin aria-hidden="true" />
                    <button v-else type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` })" @click="lookForDevices">
                        {{ t(`desktop.os.bluetooth.lookAgain`) }}
                    </button>
                </p>
                <ul v-if="group.devices.length > 0" class="-mx-2 flex flex-col" :class="!roomy && `max-h-72 overflow-y-auto`">
                    <li v-for="device in group.devices" :key="device.address" class="flex flex-col" :data-device="device.address">
                        <div
                            class="group flex items-center rounded-md transition-colors"
                            :class="!device.connected && `hover:bg-overlay focus-within:bg-overlay`"
                        >
                            <component
                                :is="device.connected ? `div` : `button`"
                                :type="device.connected ? undefined : `button`"
                                class="flex min-w-0 flex-1 items-center gap-2.5 px-2 py-1.5 text-left focus-visible:outline-none"
                                :class="!device.connected && busy && `cursor-default`"
                                :disabled="device.connected ? undefined : busy"
                                :aria-label="labelOf(device)"
                                @click="press(device)"
                            >
                                <Icon
                                    :name="deviceIconOf(device.kind)"
                                    class="shrink-0 text-sm"
                                    :class="device.connected ? `text-link` : `text-muted`"
                                    aria-hidden="true"
                                />
                                <span class="min-w-0 flex-1 truncate text-xs text-content" :class="device.connected && `font-medium`">{{
                                    device.name
                                }}</span>
                                <span v-if="doingOf(device)" class="flex shrink-0 items-center gap-1 text-2xs text-muted">
                                    <Icon name="spinner" spin aria-hidden="true" />
                                    {{ doingOf(device) }}
                                </span>
                                <span v-else-if="device.battery !== null" class="flex shrink-0 items-center gap-1 text-2xs text-muted tabular-nums">
                                    <Icon name="battery" aria-hidden="true" />{{ t(`desktop.os.bluetooth.percent`, { percent: device.battery }) }}
                                </span>
                            </component>
                            <button
                                v-if="device.connected"
                                type="button"
                                :class="ui.textButton({ tone: `subtle`, size: `xs` }, `shrink-0 pe-2`)"
                                :disabled="busy"
                                :aria-label="t(`desktop.os.bluetooth.disconnectOf`, { name: device.name })"
                                @click="changeDevice(device, `disconnect`)"
                            >
                                {{ t(`desktop.os.bluetooth.disconnect`) }}
                            </button>
                            <button
                                v-if="device.paired && (roomy || !device.connected)"
                                type="button"
                                :class="ui.textButton({ tone: `subtle`, size: `xs` }, `shrink-0 pe-2`, !device.connected && quietly)"
                                :disabled="busy"
                                :aria-label="t(`desktop.os.bluetooth.forgetOf`, { name: device.name })"
                                @click="changeDevice(device, `forget`)"
                            >
                                {{ t(`desktop.os.bluetooth.forget`) }}
                            </button>
                        </div>

                        <!-- WHAT PAIRING ASKS: a code to type on the keyboard, or whether both show the same. -->
                        <div
                            v-if="pairing?.address === device.address && pairing.ask"
                            class="flex flex-col gap-2 pt-1 pb-2 ps-8 pe-2"
                            role="group"
                            aria-live="polite"
                        >
                            <p class="text-2xs text-muted">
                                {{
                                    pairing.ask.kind === `type`
                                        ? t(`desktop.os.bluetooth.type`, { name: device.name })
                                        : t(`desktop.os.bluetooth.compare`, { name: device.name })
                                }}
                            </p>
                            <p class="font-mono text-2xl tracking-widest text-content tabular-nums select-text">{{ pairing.ask.code }}</p>
                            <div class="flex items-center justify-end gap-2">
                                <template v-if="pairing.ask.kind === `compare`">
                                    <Button size="small" tier="quiet" :label="t(`desktop.os.bluetooth.differs`)" @click="answerPairing(false)" />
                                    <Button size="small" tier="accent" :label="t(`desktop.os.bluetooth.same`)" @click="answerPairing(true)" />
                                </template>
                                <Button v-else size="small" tier="quiet" :label="t(`ui.action.cancel`)" @click="stopPairing" />
                            </div>
                        </div>
                    </li>
                </ul>
            </template>
            <p v-if="adding && near.length === 0" class="text-2xs text-muted">{{ t(`desktop.os.bluetooth.pairFirst`) }}</p>
            <button
                v-if="!adding"
                type="button"
                :class="ui.textButton({ tone: `quiet`, size: `xs` }, `self-start`)"
                :disabled="busy"
                @click="lookForDevices"
            >
                <Icon name="plus" class="shrink-0" />
                <span>{{ t(`desktop.os.bluetooth.add`) }}</span>
            </button>
            <button v-else type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` }, `self-start`)" @click="stopAdding">
                <Icon name="check" class="shrink-0" />
                <span>{{ t(`desktop.os.bluetooth.done`) }}</span>
            </button>
        </template>

        <Notice v-if="bluetoothError" tone="warning" class="text-2xs" :dismiss-label="t(`ui.action.dismiss`)" @dismiss="bluetoothError = undefined">
            <span class="block font-medium">{{ failed }}</span>
            <span v-if="bluetoothError.reason" class="mt-0.5 block font-mono break-words">{{ bluetoothError.reason }}</span>
        </Notice>
    </div>
</template>
