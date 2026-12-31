<script setup lang="ts">
import { type IconName, type NavGroup, NavRail, Row, type RowTone, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, useTemplateRef, watch } from "vue";
import { bluetooth } from "../device/intenticOs/bluetooth";
import { cityOf, clock } from "../device/intenticOs/clock";
import { copying, drives } from "../device/intenticOs/drives/drives";
import { games } from "../device/intenticOs/games";
import { keyboardNameOf } from "../device/intenticOs/keyboardCard";
import { onlineOf } from "../device/intenticOs/networkCard";
import { power } from "../device/intenticOs/power";
import { nowOf } from "../device/intenticOs/printers/printerCard";
import { printers } from "../device/intenticOs/printers/printers";
import { screenStatus } from "../device/intenticOs/screen/sandboxWindows";
import { lock } from "../device/intenticOs/screen/security";
import { displays, keyboard, network, sound } from "../device/intenticOs/settings";
import { volumeIconOf } from "../device/intenticOs/soundCard";
import { osState } from "../device/intenticOs/system";
import { healthOf, waitingOf } from "../device/intenticOs/systemCard";
import { lastHour } from "../device/intenticOs/usage/usage";
import { wholeOf } from "../device/intenticOs/usage/usageSums";
import { troublesOf } from "../device/intenticOs/usage/usageTroubles";
import { engineListening, facts, read as machineRead, sandboxes } from "../device/machine";
import { dragWindow } from "../dragWindow";
import { sectionsHere, type SettingsSection } from "./systemSettings";
import { headlineOf, titleOfTrouble } from "./usage/usageWords";

// THE SECTIONS, each with how it stands now under its name, so the question most readers come with (which network, how
// loud, which layout, is there an update) is answered before anything is opened. Folded to its glyphs where the window is
// narrow.

const t = useT();
const { section, narrow } = defineProps<{ section: SettingsSection; narrow: boolean }>();
const emit = defineEmits<{ pick: [section: SettingsSection] }>();

const groups = computed<NavGroup<SettingsSection>[]>(() => sectionsHere().map((items) => ({ key: items.join(`,`), items })));

interface Standing {
    readonly icon: IconName;
    /** How it stands now, once ic has said. */
    readonly now?: string | undefined;
    readonly tone?: RowTone;
}

const networkNow = computed<Standing>(() => {
    if (network.value === undefined) {
        return { icon: `wifi` };
    }
    const online = onlineOf(network.value);
    switch (online.kind) {
        case `wired`:
            return { icon: `plug`, now: t(`desktop.os.settings.now.cable`) };
        case `offline`:
            return { icon: `wifi`, now: t(`desktop.os.settings.now.offline`), tone: `warning` };
        default:
            return { icon: `wifi`, now: online.name };
    }
});
const bluetoothNow = computed<Standing>(() => {
    const read = bluetooth.value;
    if (read === undefined) {
        return { icon: `bluetooth` };
    }
    if (!read.adapter) {
        return { icon: `bluetooth`, now: t(`desktop.os.settings.now.noBluetooth`) };
    }
    const connected = read.devices.filter((device) => device.connected);
    if (connected.length > 0) {
        const [only] = connected;
        return {
            icon: `bluetooth`,
            now:
                connected.length === 1 && only !== undefined
                    ? only.name
                    : t(`desktop.os.settings.now.connected`, { count: connected.length }, connected.length),
        };
    }
    return { icon: `bluetooth`, now: read.enabled ? t(`desktop.os.settings.now.bluetoothOn`) : t(`desktop.os.settings.now.bluetoothOff`) };
});
const soundNow = computed<Standing>(() =>
    sound.value === undefined
        ? { icon: `volume-up` }
        : {
              icon: volumeIconOf(sound.value),
              now: sound.value.muted ? t(`desktop.os.sound.muted`) : t(`desktop.os.sound.percent`, { percent: sound.value.volume }),
          },
);
const displaysNow = computed<Standing>(() => {
    const used = (displays.value?.outputs ?? []).filter((output) => output.enabled);
    const size = used[0]?.current;
    if (used.length > 1) {
        return { icon: `screen`, now: t(`desktop.os.settings.now.screens`, { count: used.length }, used.length) };
    }
    return {
        icon: `screen`,
        now: size === undefined || size === null ? undefined : t(`desktop.os.display.size`, { width: size.width, height: size.height }),
    };
});
const printersNow = computed<Standing>(() => {
    if (printers.value === undefined) {
        return { icon: `print` };
    }
    const { now, warn } = nowOf(printers.value.printers);
    return warn ? { icon: `print`, now, tone: `warning` } : { icon: `print`, now };
});
const powerNow = computed(() => {
    const minutes = power.value?.darkAfterMinutes;
    return minutes === undefined
        ? undefined
        : minutes === null
          ? t(`desktop.os.settings.now.neverDark`)
          : t(`desktop.os.settings.now.darkAfter`, { count: minutes }, minutes);
});
const sandboxesNow = computed<Standing>(() => {
    if (!machineRead.value) {
        return { icon: `box` };
    }
    return engineListening.value === false && facts.value?.hostsSandboxes === true
        ? { icon: `box`, now: t(`desktop.os.settings.now.engineDown`), tone: `warning` }
        : { icon: `box`, now: t(`desktop.os.settings.now.running`, { count: sandboxes.value.filter((sandbox) => sandbox.running).length }) };
});
const drivesNow = computed<Standing>(() => {
    const count = drives.value?.drives.length;
    if (count === undefined) {
        return { icon: `save` };
    }
    if (copying.value !== undefined) {
        return { icon: `save`, now: t(`desktop.os.drives.copyingShort`), tone: `info` };
    }
    return { icon: `save`, now: count === 0 ? t(`desktop.os.drives.nothing`) : t(`desktop.os.drives.count`, { count }, count) };
});
const windowsNow = computed<Standing>(() => {
    if (screenStatus.value === undefined) {
        return { icon: `desktop` };
    }
    const allowed = screenStatus.value.sandboxes.filter((sandbox) => sandbox.allowed).length;
    return {
        icon: `desktop`,
        now: allowed === 0 ? t(`desktop.os.windows.off`) : t(`desktop.os.settings.now.sandboxes`, { count: allowed }, allowed),
    };
});
const usageNow = computed<Standing>(() => {
    const read = lastHour.value;
    if (read === undefined) {
        return { icon: `usage` };
    }
    if (read.telemetry === `off`) {
        return { icon: `usage`, now: t(`desktop.os.settings.now.notRecorded`) };
    }
    const whole = wholeOf(read.steps);
    if (whole === undefined) {
        return { icon: `usage`, now: t(`desktop.os.settings.now.nothingRecorded`) };
    }
    const [worst] = troublesOf(read, whole);
    return worst === undefined
        ? { icon: `usage`, now: t(`desktop.os.settings.now.usage`, { processor: headlineOf(`processor`, whole), memory: headlineOf(`memory`, whole) }) }
        : { icon: `usage`, now: titleOfTrouble(t, worst), tone: `warning` };
});
const systemNow = computed<Standing>(() => {
    const status = osState.value;
    if (status === undefined) {
        return { icon: `linux` };
    }
    if (waitingOf(status) !== undefined) {
        return { icon: `arrow-circle-up`, now: t(`desktop.os.settings.now.restart`), tone: `info` };
    }
    if (healthOf(status).verdict === `failing`) {
        return { icon: `linux`, now: t(`desktop.os.settings.now.failing`), tone: `danger` };
    }
    return status.keyKept === false
        ? { icon: `key`, now: t(`desktop.os.settings.now.keyNotKept`), tone: `warning` }
        : { icon: `linux`, now: status.version };
});

const standing = computed<Readonly<Record<SettingsSection, Standing>>>(() => ({
    network: networkNow.value,
    bluetooth: bluetoothNow.value,
    sound: soundNow.value,
    displays: displaysNow.value,
    input: { icon: `pointer`, now: keyboard.value === undefined ? undefined : keyboardNameOf(keyboard.value, undefined) },
    printers: printersNow.value,
    power: { icon: `battery`, now: powerNow.value },
    clock: { icon: `clock`, now: clock.value === undefined ? undefined : cityOf(clock.value.timezone) },
    lock: {
        icon: `lock`,
        now: lock.value === undefined ? undefined : lock.value.enabled ? t(`desktop.os.settings.now.lock`) : t(`desktop.os.settings.now.noLock`),
    },
    sandboxes: sandboxesNow.value,
    windows: windowsNow.value,
    usage: usageNow.value,
    games: { icon: `gamepad`, now: games.value === undefined ? undefined : t(`desktop.os.settings.now.games.${games.value.first}`) },
    drives: drivesNow.value,
    system: systemNow.value,
}));

const nameOf = (each: SettingsSection): string => t(`desktop.os.settings.section.${each}`);

// The section asked for by name may be one further down than the index shows.
const index = useTemplateRef<HTMLElement>(`index`);
const reveal = (): void => index.value?.querySelector(`[data-section="${section}"]`)?.scrollIntoView({ block: `nearest` });
onMounted(reveal);
watch(() => section, reveal);
</script>

<template>
    <div ref="index" class="flex shrink-0 flex-col border-e border-line-subtle" :class="narrow ? `w-14` : `w-68`">
        <!-- On one line with the open section's own header (the smaller words sit on the bigger ones' baseline), and as much
             of a title bar. -->
        <div class="flex h-15 shrink-0 items-center px-5 pt-1 select-none" @mousedown="dragWindow">
            <p v-if="!narrow" class="truncate text-lg font-semibold">
                <span class="text-sm">{{ t(`desktop.os.settings.title`) }}</span>
            </p>
        </div>
        <NavRail class="px-2.5 pb-3" :class="narrow && `pr-0.5`" :groups="groups" :aria-label="t(`desktop.os.settings.title`)">
            <template #row="{ item: each }">
                <button
                    v-if="narrow"
                    type="button"
                    :class="ui.iconButton({ size: `lg`, on: each === section })"
                    :aria-label="nameOf(each)"
                    :aria-current="each === section ? `true` : undefined"
                    v-tooltip.right="nameOf(each)"
                    :data-section="each"
                    @click="emit(`pick`, each)"
                >
                    <Icon :name="standing[each].icon" />
                </button>
                <Row
                    v-else
                    as="button"
                    density="dense"
                    class="rounded-md"
                    :icon="standing[each].icon"
                    :tone="standing[each].tone"
                    :title="nameOf(each)"
                    :description="standing[each].now ?? `…`"
                    :selected="each === section"
                    :data-section="each"
                    @click="emit(`pick`, each)"
                />
            </template>
        </NavRail>
    </div>
</template>
