<script setup lang="ts">
import type { IntenticOsBarStatus, IntenticOsPanel } from "@intentic/sandbox-contract/schemas/intentic-os";
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { brightnessError } from "../device/intenticOs/brightness";
import BrightnessSlider from "../device/intenticOs/BrightnessSlider.vue";
import LevelControls from "../device/intenticOs/LevelControls.vue";
import { speakerWords } from "../device/intenticOs/levelWords";
import { network, setMuted, setVolume, sound, soundError, soundOutputs, wifi } from "../device/intenticOs/settings";
import { volumeIconOf } from "../device/intenticOs/soundCard";
import { bluetoothStandingOf, networkStandingOf, type Standing } from "../device/intenticOs/standing";
import SettingFailure from "../systemSettings/SettingFailure.vue";

// THE SYSTEM, one panel under the bar's one sign (2026-12-31, the owner picking how to clear the bar): what it is connected to,
// each a line with how it stands that opens the rest of it, then how loud and how bright, slid here. Where the sound plays is
// behind its own line, on a computer with more than one place. The battery, the settings and the ways this computer stops are
// at the foot, which the bar draws (the web's shell/os/OsSigns.vue).

const t = useT();
const { status } = defineProps<{ status: IntenticOsBarStatus | undefined }>();
const emit = defineEmits<{ show: [panel: IntenticOsPanel] }>();

/** As low as turns the bar's own glyphs amber (the web's shell/os/osStatus.ts). */
const BATTERY_LOW = 15;

interface Line extends Standing {
    readonly goes: `network` | `bluetooth`;
    readonly name: string;
    /** What runs out with it, never cut off for the room its name takes. */
    readonly left?: string;
}
const lines = computed<Line[]>(() => {
    const said: Line[] = [];
    if (network.value !== undefined) {
        const isWifi = network.value.kind !== `ethernet` && wifi.value?.adapter !== false;
        said.push({ goes: `network`, name: isWifi ? t(`desktop.os.network.wifiLabel`) : t(`desktop.os.network.title`), ...networkStandingOf(network.value) });
    }
    // None on a computer without it.
    const bluetooth = status?.bluetooth;
    if (bluetooth !== null && bluetooth !== undefined) {
        const low = bluetooth.connected.find(({ battery }) => battery !== null && battery <= BATTERY_LOW);
        said.push({
            goes: `bluetooth`,
            name: t(`desktop.os.bluetooth.title`),
            ...(low === undefined
                ? bluetoothStandingOf(bluetooth.enabled, bluetooth.connected)
                : { icon: `bluetooth`, now: low.name, left: t(`desktop.os.bluetooth.percent`, { percent: low.battery ?? 0 }), tone: `warning` }),
        });
    }
    return said;
});
const hasPlaces = computed(() => (soundOutputs.value?.outputs.length ?? 0) > 1);
</script>

<template>
    <div class="flex flex-col">
        <button
            v-for="{ goes, name, icon, now, left, tone } in lines"
            :key="goes"
            type="button"
            :class="ui.menuRow({ size: `md` }, `-mx-2 w-auto`)"
            :data-goes="goes"
            @click="emit(`show`, goes)"
        >
            <span class="flex w-4 shrink-0 justify-center text-sm text-muted"><Icon :name="icon" aria-hidden="true" /></span>
            <span class="min-w-0 flex-1 truncate">{{ name }}</span>
            <span class="flex max-w-44 gap-1" :class="tone === `warning` ? `text-warning` : `text-muted`">
                <span class="min-w-0 truncate">{{ now }}</span>
                <span v-if="left" class="shrink-0 tabular-nums">{{ left }}</span>
            </span>
            <Icon name="chevron-right" class="shrink-0 text-2xs text-subtle" aria-hidden="true" />
        </button>
        <!-- The two slide in one column: where there is a way on after the one, there is its room after the other. -->
        <div v-if="sound" class="flex items-center gap-1">
            <LevelControls
                class="min-w-0 flex-1"
                :level="sound"
                :icon="volumeIconOf(sound)"
                :places="[]"
                :words="speakerWords()"
                @volume="setVolume"
                @muted="setMuted"
            />
            <span class="-me-1.5 w-6 shrink-0">
                <button
                    v-if="hasPlaces"
                    type="button"
                    :class="ui.iconButton({ size: `sm`, tone: `subtle` })"
                    :aria-label="t(`desktop.os.sound.playsOn`)"
                    v-tooltip.bottom="t(`desktop.os.sound.playsOn`)"
                    data-goes="sound"
                    @click="emit(`show`, `sound`)"
                >
                    <Icon name="chevron-right" class="text-2xs" />
                </button>
            </span>
        </div>
        <SettingFailure v-model="soundError" class="my-1" :title="t(`desktop.os.sound.didntChange`)" />
        <div v-if="typeof status?.brightness === `number`" class="flex min-h-7 items-center gap-1">
            <BrightnessSlider class="min-w-0 flex-1" />
            <span class="-me-1.5 w-6 shrink-0" />
        </div>
        <SettingFailure v-model="brightnessError" class="my-1" :title="t(`desktop.os.brightness.didntChange`)" />
    </div>
</template>
