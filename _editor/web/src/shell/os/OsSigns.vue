<!-- WHAT THIS COMPUTER IS DOING, on a machine running Intentic OS: one press with the network, the sound and the battery in it
     (osStatus.ts `osSignsOf` says what else, and when), and beside it an update's own while one waits. Each opens its small
     panel right under it, lit while that is up. The system's has the lot, sound and brightness to slide at once, and behind it
     the network, Bluetooth, where the sound plays and the ways this computer stops, each with the way back.
     Before them, for as long as it lasts, each sandbox that has the microphone or the camera, by name: its press ends that and
     opens nothing (2027-01-01).
     Drawn at the right end of the bar (OsBarEnd.vue); nothing until the app has said any. The panels are the bar's they stand
     in (local/browser/strip/barPanels.ts): one up at a time, the pointer moving a pressed one from mark to mark.
     Each is the kit's overlay as its neighbours' are (2026-12-25, the owner: the panels were bare rectangles that did not
     match the design system), and what is in them is handed in by who hosts the page (`panel`); the foot is this one's. -->
<script setup lang="ts">
import type { IntenticOsPanel, IntenticOsSettingsSection } from "@intentic/sandbox-contract/schemas/intentic-os";
import { AnchoredOverlay, ui } from "@intentic/ui";
import { formatPercent } from "@intentic/ui/format";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import { type Component, computed, nextTick, ref, watch } from "vue";
import { openSystemSettings } from "../../app/environments/osScreen";
import { joinBar } from "../../local/browser/strip/barPanels";
import BatteryMark from "./BatteryMark.vue";
import { useBatteryNotice } from "./batteryNotice";
import { batteryMarkOf, osRecordingsOf, type OsSign, osSignsOf, type OsSignWords, stopRecording, useOsStatus } from "./osStatus";

const { panel } = defineProps<{
    /** What a panel holds, by who hosts this page (localBrowserHost.ts `systemPanel`). */
    panel: Component | undefined;
}>();

/** The section of System settings with the rest of what a panel is about; the system's own opens them as they were left. */
const SECTIONS: Readonly<Partial<Record<IntenticOsPanel, IntenticOsSettingsSection>>> = {
    update: `system`,
    network: `network`,
    bluetooth: `bluetooth`,
    sound: `sound`,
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
        const names = connected.map(({ name, battery }) => (battery === null ? name : t(`shell.os.deviceBattery`, { name, percent: battery })));
        return t(`shell.os.bluetoothTo`, { names: names.join(`, `) });
    },
    muted: t(`shell.os.muted`),
    volume: (percent) => t(`shell.os.volume`, { percent }),
    battery: (percent) => t(`shell.os.battery`, { percent }),
    charging: (percent) => t(`shell.os.charging`, { percent }),
    power: t(`shell.os.power`),
}));
useBatteryNotice(status);
const signs = computed(() => osSignsOf(status.value, words.value));
const recordings = computed(() =>
    osRecordingsOf(status.value, {
        hears: (name) => t(`shell.os.hears`, { name }),
        sees: (name) => t(`shell.os.sees`, { name }),
        hearsAndSees: (name) => t(`shell.os.hearsAndSees`, { name }),
    }),
);
const battery = computed(() => batteryMarkOf(status.value?.power, words.value));
/** What a sign says, a reading after another: a line each in its hint, a sentence to who hears it. */
const saidOf = ({ marks }: OsSign, between: string): string => marks.map((mark) => mark.label).join(between);

// The panel that is up, and the sign it is under: all but the update's are the system's.
const shown = ref<IntenticOsPanel>();
const under = computed<OsSign[`id`] | undefined>(() => (shown.value === undefined ? undefined : shown.value === `update` ? `update` : `system`));

const row = ref<HTMLElement | null>(null);
const surface = ref<HTMLElement | null>(null);
// Still known once the panel is put away: the keys go back to it.
const last = ref<OsSign[`id`]>(`system`);
watch(under, (id) => (last.value = id ?? last.value), { flush: `sync` });
// Looked for again as the signs change, so one that went takes its panel along.
const trigger = computed(() =>
    signs.value.some((sign) => sign.id === last.value)
        ? (row.value?.querySelector<HTMLElement>(`[data-os-sign="${last.value}"]`) ?? undefined)
        : undefined,
);
const isOpen = computed({
    get: () => shown.value !== undefined && trigger.value !== undefined,
    set: (open) => {
        if (!open) {
            shown.value = undefined;
        }
    },
});
const shownLabel = computed(() => signs.value.filter((sign) => sign.id === under.value).map((sign) => saidOf(sign, `, `))[0]);
const toSettings = (): void => {
    const section = shown.value === undefined ? undefined : SECTIONS[shown.value];
    shown.value = undefined;
    openSystemSettings(section);
};
const press = (id: OsSign[`id`]): void => {
    shown.value = under.value === id ? undefined : id;
};
// From the power's ways back to where they were pressed for, which is in this one's foot: the keys go there with the reader.
const show = async (next: IntenticOsPanel): Promise<void> => {
    const from = shown.value;
    shown.value = next;
    if (from === `power`) {
        await nextTick();
        surface.value?.querySelector<HTMLElement>(`[data-os-power]`)?.focus({ preventScroll: true, focusVisible: false });
    }
};

// Each sign's panel among the bar's. Always pressed: nothing raises one but a press or the pointer moving a pressed one.
const arrive = (id: OsSign[`id`]): ((event: PointerEvent) => void) =>
    joinBar(id, {
        up: () => under.value === id,
        pressed: () => under.value === id,
        // One swapped for another in place: there is one overlay for both of them.
        swaps: true,
        show: () => (shown.value = id),
        hide: () => {
            if (under.value === id) {
                shown.value = undefined;
            }
        },
        surface: () => surface.value,
    });
const arrivals = { update: arrive(`update`), system: arrive(`system`) };
</script>

<template>
    <div v-if="signs.length > 0" ref="row" class="flex items-center" role="group" :aria-label="t(`sandbox.sandboxSwitcher.thisComputer`)">
        <button
            v-for="recording in recordings"
            :key="recording.slug"
            type="button"
            :class="ui.textButton({ tone: `danger`, flush: true }, `h-(--icon-rail-tile-size) shrink-0 rounded-md px-2 hover:bg-overlay`)"
            :aria-label="`${recording.label}. ${t(`shell.os.stopsRecording`)}`"
            v-tooltip.bottom="{ title: recording.label, note: t(`shell.os.stopsRecording`) }"
            :data-os-recording="recording.slug"
            @click="stopRecording(recording.slug)"
        >
            <span class="flex items-center gap-1.5 text-sm">
                <Icon v-for="icon in recording.icons" :key="icon" :name="icon" aria-hidden="true" />
                <span class="max-w-32 truncate text-xs">{{ recording.name }}</span>
            </span>
        </button>
        <button
            v-for="sign in signs"
            :key="sign.id"
            type="button"
            :class="
                ui.textButton(
                    { tone: `quiet`, flush: true },
                    `h-(--icon-rail-tile-size) shrink-0 rounded-md px-2 hover:bg-overlay`,
                    under === sign.id && `bg-overlay`,
                )
            "
            :aria-label="saidOf(sign, `, `)"
            aria-haspopup="dialog"
            :aria-expanded="under === sign.id"
            v-tooltip.bottom.lines="saidOf(sign, `\n`)"
            :data-os-sign="sign.id"
            @pointerenter="arrivals[sign.id]"
            @click="press(sign.id)"
        >
            <span class="flex items-center gap-2.5 text-sm">
                <span
                    v-for="mark in sign.marks"
                    :key="mark.id"
                    class="flex"
                    :class="mark.warn === true && `text-warning`"
                    :data-os-mark="mark.id"
                >
                    <BatteryMark v-if="typeof mark.icon === `object`" v-bind="mark.icon" />
                    <Icon v-else :name="mark.icon" aria-hidden="true" />
                </span>
            </span>
        </button>
    </div>
    <!-- The same overlay the clock's inbox and the account's menu are, beside it. -->
    <AnchoredOverlay v-if="panel" v-model="isOpen" :anchor="trigger" side="bottom" cross="center" restore-focus>
        <div v-if="shown" ref="surface" class="flex w-80 flex-col p-1" role="group" :aria-label="shownLabel" data-os-panel>
            <component :is="panel" :panel="shown" :status="status" @show="show" @close="shown = undefined" />
            <!-- The system's own foot: how full the battery is, the settings, and the ways this computer stops. -->
            <div v-if="shown === `system`" class="mt-1 flex items-center gap-1 border-t border-line pt-1">
                <p
                    v-if="battery"
                    role="img"
                    class="flex items-center gap-2 px-2 text-xs tabular-nums"
                    :class="battery.warn === true ? `text-warning` : `text-muted`"
                    :aria-label="battery.label"
                    v-tooltip.bottom="battery.label"
                    data-os-battery
                >
                    <BatteryMark v-bind="battery.icon" class="text-sm" />
                    {{ formatPercent(battery.icon.percent, 0) }}
                </p>
                <button type="button" :class="ui.menuRow({ size: `md` }, `ms-auto w-auto shrink-0`)" @click="toSettings">
                    <Icon name="sliders-h" class="text-2xs text-muted" aria-hidden="true" />
                    {{ t(`shared.settings`) }}
                </button>
                <button type="button" :class="ui.menuRow({ size: `md` }, `w-auto shrink-0`)" data-os-power @click="shown = `power`">
                    <Icon name="power" class="text-2xs text-muted" aria-hidden="true" />
                    {{ t(`shell.os.power`) }}
                </button>
            </div>
            <!-- What any other leaves out is one press away, at the same thing's section. -->
            <button v-else type="button" :class="ui.menuRow({ size: `md` }, `mt-1`)" @click="toSettings">
                <span class="flex w-3.5 shrink-0 justify-center text-2xs text-muted"><Icon name="sliders-h" /></span>
                <span class="min-w-0 flex-1 truncate">{{ t(`shell.os.systemSettings`) }}</span>
            </button>
        </div>
    </AnchoredOverlay>
</template>
