<!-- WHAT THIS COMPUTER IS DOING, on a machine running Intentic OS: an update ready, the network, Bluetooth, the sound, the
     brightness, the battery, each a press of its own that opens its small panel right under it, where what it says is changed, lit while that is up.
     Last the power's, on every machine: its screen off, asleep, restarted or off, where every desktop's top bar keeps them.
     Drawn at the right end of the bar (OsBarEnd.vue); nothing until the app has said any. The panels are the bar's they stand
     in (local/browser/strip/barPanels.ts): one up at a time, the pointer moving a pressed one from mark to mark.
     Each is the kit's overlay as its neighbours' are (2026-12-25, the owner: the panels were bare rectangles that did not
     match the design system), and what is in them is handed in by who hosts the page (`panel`). -->
<script setup lang="ts">
import { type IntenticOsPanel, IntenticOsPanelSchema, type IntenticOsSettingsSection } from "@intentic/sandbox-contract/schemas/intentic-os";
import { AnchoredOverlay, ui } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import { type Component, computed, ref } from "vue";
import { hasSystemSettings, openSystemSettings } from "../../app/environments/osScreen";
import { joinBar } from "../../local/browser/strip/barPanels";
import { useBatteryNotice } from "./batteryNotice";
import { osSignsOf, type OsSignWords, useOsStatus } from "./osStatus";

const { panel } = defineProps<{
    /** What a panel holds, by who hosts this page (localBrowserHost.ts `systemPanel`). */
    panel: Component | undefined;
}>();

/** The section of System settings with the rest of what a panel is about. */
const SECTIONS: Readonly<Record<IntenticOsPanel, IntenticOsSettingsSection>> = {
    update: `system`,
    network: `network`,
    bluetooth: `bluetooth`,
    sound: `sound`,
    brightness: `displays`,
    battery: `power`,
    power: `power`,
};

const t = useT();

const status = useOsStatus();
const words = computed<OsSignWords>(() => ({
    update: t(`shell.os.update`),
    offline: t(`shell.os.offline`),
    wired: t(`shell.os.wired`),
    wifi: (name) => (name === null || name === `` ? t(`shell.os.wifiUnnamed`) : t(`shell.os.wifi`, { name })),
    bluetooth: (connected) => {
        if (connected === null) {
            return t(`shell.os.bluetoothOff`);
        }
        const names = connected.map(({ name, battery }) => (battery === null ? name : t(`shell.os.deviceBattery`, { name, percent: battery })));
        return names.length === 0 ? t(`shell.os.bluetooth`) : t(`shell.os.bluetoothTo`, { names: names.join(`, `) });
    },
    muted: t(`shell.os.muted`),
    volume: (percent) => t(`shell.os.volume`, { percent }),
    brightness: (percent) => t(`shell.os.brightness`, { percent }),
    battery: (percent) => t(`shell.os.battery`, { percent }),
    charging: (percent) => t(`shell.os.charging`, { percent }),
    power: t(`shell.os.power`),
}));
useBatteryNotice(status);
// The one that is up.
const shown = ref<IntenticOsPanel>();
const signs = computed(() => osSignsOf(status.value, words.value, shown.value));

const row = ref<HTMLElement | null>(null);
const surface = ref<HTMLElement | null>(null);
// What the one that is up hangs under: looked for again as the signs change, so one that went (a cable pulled out) takes its
// panel along.
const signOf = (id: IntenticOsPanel): HTMLElement | undefined => row.value?.querySelector<HTMLElement>(`[data-os-sign="${id}"]`) ?? undefined;
const trigger = computed(() => (shown.value !== undefined && signs.value.some((sign) => sign.id === shown.value) ? signOf(shown.value) : undefined));
const isOpen = computed({
    get: () => shown.value !== undefined && trigger.value !== undefined,
    set: (open) => {
        if (!open) {
            shown.value = undefined;
        }
    },
});
const shownLabel = computed(() => signs.value.find((sign) => sign.id === shown.value)?.label);
const settings = computed(() => (shown.value === undefined ? undefined : SECTIONS[shown.value]));
const toSettings = (): void => {
    const section = settings.value;
    shown.value = undefined;
    openSystemSettings(section);
};
const press = (id: IntenticOsPanel): void => {
    shown.value = shown.value === id ? undefined : id;
};

// Each sign's panel among the bar's. Always pressed: nothing raises one but a press or the pointer moving a pressed one.
const arrivals = new Map(
    IntenticOsPanelSchema.options.map((id) => [
        id,
        joinBar(id, {
            up: () => shown.value === id,
            pressed: () => shown.value === id,
            // One swapped for another in place: there is one overlay for all of them.
            swaps: true,
            show: () => (shown.value = id),
            hide: () => {
                if (shown.value === id) {
                    shown.value = undefined;
                }
            },
            surface: () => surface.value,
        }),
    ]),
);
</script>

<template>
    <div v-if="signs.length > 0" ref="row" class="flex items-center" role="group" :aria-label="t(`sandbox.sandboxSwitcher.thisComputer`)">
        <button
            v-for="sign in signs"
            :key="sign.id"
            type="button"
            :class="
                ui.textButton(
                    { tone: `quiet`, flush: true },
                    `h-(--icon-rail-tile-size) shrink-0 rounded-md px-1.5 hover:bg-overlay`,
                    shown === sign.id && `bg-overlay`,
                    sign.warn === true && `text-warning`,
                )
            "
            :aria-label="sign.label"
            aria-haspopup="dialog"
            :aria-expanded="shown === sign.id"
            v-tooltip.bottom="sign.label"
            :data-os-sign="sign.id"
            @pointerenter="arrivals.get(sign.id)?.($event)"
            @click="press(sign.id)"
        >
            <Icon :name="sign.icon" class="text-sm" aria-hidden="true" />
            <span v-if="sign.text !== undefined" class="tabular-nums" aria-hidden="true">{{ sign.text }}</span>
        </button>
    </div>
    <!-- The same overlay the clock's inbox and the account's menu are, beside it. -->
    <AnchoredOverlay v-if="panel" v-model="isOpen" :anchor="trigger" side="bottom" cross="center" restore-focus>
        <div v-if="shown" ref="surface" class="flex w-80 flex-col p-1" role="group" :aria-label="shownLabel" data-os-panel>
            <component :is="panel" :key="shown" :panel="shown" :status="status" @close="shown = undefined" />
            <!-- What the panel leaves out is one press away, at the same thing's section. -->
            <button
                v-if="settings && hasSystemSettings()"
                type="button"
                class="mt-1 flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-xs text-content transition-colors hover:bg-content/5"
                @click="toSettings"
            >
                <span class="flex w-3.5 shrink-0 justify-center text-2xs text-muted"><Icon name="sliders-h" /></span>
                <span class="min-w-0 flex-1 truncate">{{ t(`shell.os.systemSettings`) }}</span>
            </button>
        </div>
    </AnchoredOverlay>
</template>
