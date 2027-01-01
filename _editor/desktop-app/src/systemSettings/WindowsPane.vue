<script setup lang="ts">
import { DisclosureRow, RowGroup, RowNote, ToggleSwitch } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import {
    allowWindows,
    grantDevice,
    listed,
    screenChanging,
    screenError,
    screenStatus,
    type WindowRow,
    windowRowsOf,
} from "../device/intenticOs/screen/sandboxWindows";
import SettingFailure from "./SettingFailure.vue";

// SANDBOX WINDOWS (sandboxWindows.ts): a switch for each of this computer's sandboxes that lets it open windows of its own
// on this screen, on until the owner turns it off. What else one may have stands in its drawer: its windows working like
// the owner's own apps, the microphone and the camera, this computer's game controllers, and virtual machines. What is
// granted is said on the closed row, so nothing that is on is ever out of sight.

const t = useT();

const rows = computed(() => (screenStatus.value === undefined ? [] : windowRowsOf(screenStatus.value, listed.value)));

const open = ref(new Set<string>());
const toggle = (slug: string): void => {
    const next = new Set(open.value);
    if (!next.delete(slug)) {
        next.add(slug);
    }
    open.value = next;
};

/** What a sandbox is and has on this computer, in words, on its closed row. */
const grantsOf = (row: WindowRow): string => {
    const has = [
        row.allowed ? (row.trusted ? t(`desktop.os.windows.ownApps`) : t(`desktop.os.windows.framed`)) : undefined,
        row.microphone === `allowed` ? t(`desktop.os.windows.microphone`) : undefined,
        row.camera === `allowed` ? t(`desktop.os.windows.camera`) : undefined,
        row.controllers ? t(`desktop.os.windows.controllers`) : undefined,
        row.kvm ? t(`desktop.os.windows.machines`) : undefined,
    ].filter((part) => part !== undefined);
    const own = row.own ? [t(`desktop.os.windows.own`)] : [];
    return [...own, ...(has.length === 0 ? [t(`desktop.os.windows.off`)] : has)].join(`, `);
};
const RECORDS = [`microphone`, `camera`] as const;
const leaveOf = (leave: WindowRow[`microphone`]): string =>
    ({
        asks: t(`desktop.os.windows.recordingAsks`),
        refused: t(`desktop.os.windows.recordingRefused`),
        allowed: t(`desktop.os.windows.recordingAllowed`),
    })[leave];
const held = computed(() => screenChanging.value !== undefined);
</script>

<template>
    <div class="flex flex-col gap-6">
        <SettingFailure v-model="screenError" :title="t(`desktop.os.windows.didntChange`)" />
        <RowGroup v-if="screenStatus" :label="rows.length > 0 ? t(`desktop.os.windows.allow`) : undefined" :aria-busy="held">
            <RowNote v-if="!screenStatus.available" icon="exclamation-circle" tone="warning">{{ t(`desktop.os.windows.paused`) }}</RowNote>
            <RowNote v-if="rows.length === 0" variant="empty">{{ t(`desktop.os.windows.none`) }}</RowNote>
            <DisclosureRow
                v-for="row in rows"
                :key="row.slug"
                body="drawer"
                :open="open.has(row.slug)"
                :title="row.name"
                :description="grantsOf(row)"
                @update:open="toggle(row.slug)"
            >
                <template #control>
                    <ToggleSwitch
                        class="ui-switch-sm shrink-0"
                        :model-value="row.allowed"
                        :disabled="held"
                        :aria-label="t(`desktop.os.windows.switch`, { name: row.name })"
                        @update:model-value="(on: boolean) => allowWindows(row.slug, on)"
                    />
                </template>
                <template #below>
                    <div class="flex flex-col gap-4">
                        <label class="flex items-center gap-4" :class="!row.allowed && `opacity-50`" data-own-apps>
                            <span class="min-w-0 flex-1">
                                <span class="block text-xs font-medium">{{ t(`desktop.os.windows.ownApps`) }}</span>
                                <span class="block text-2xs text-muted">{{ t(`desktop.os.windows.ownAppsHint`) }}</span>
                            </span>
                            <ToggleSwitch
                                class="ui-switch-sm shrink-0"
                                :model-value="row.trusted"
                                :disabled="held || !row.allowed"
                                @update:model-value="(on: boolean) => allowWindows(row.slug, true, on)"
                            />
                        </label>
                        <p v-if="row.microvm" class="text-2xs text-muted">{{ t(`desktop.os.windows.microvm`) }}</p>
                        <label v-for="power in RECORDS" v-else :key="power" class="flex items-center gap-4" :data-device="power">
                            <span class="min-w-0 flex-1">
                                <span class="block text-xs font-medium">{{ t(`desktop.os.windows.${power}`) }}</span>
                                <span class="block text-2xs text-muted">{{ leaveOf(row[power]) }}</span>
                            </span>
                            <ToggleSwitch
                                class="ui-switch-sm shrink-0"
                                :model-value="row[power] === `allowed`"
                                :disabled="held"
                                @update:model-value="(on: boolean) => grantDevice(row.slug, power, on)"
                            />
                        </label>
                        <label class="flex items-center gap-4" data-device="controllers">
                            <span class="min-w-0 flex-1">
                                <span class="block text-xs font-medium">{{ t(`desktop.os.windows.controllers`) }}</span>
                                <span class="block text-2xs text-muted">{{ t(`desktop.os.windows.controllersHint`) }}</span>
                            </span>
                            <ToggleSwitch
                                class="ui-switch-sm shrink-0"
                                :model-value="row.controllers"
                                :disabled="held"
                                @update:model-value="(on: boolean) => grantDevice(row.slug, `controllers`, on)"
                            />
                        </label>
                        <label class="flex items-center gap-4" data-device="kvm">
                            <span class="min-w-0 flex-1">
                                <span class="block text-xs font-medium">{{ t(`desktop.os.windows.machines`) }}</span>
                                <span class="block text-2xs text-muted">{{ t(`desktop.os.windows.machinesHint`) }}</span>
                            </span>
                            <ToggleSwitch
                                class="ui-switch-sm shrink-0"
                                :model-value="row.kvm"
                                :disabled="held"
                                @update:model-value="(on: boolean) => grantDevice(row.slug, `kvm`, on)"
                            />
                        </label>
                    </div>
                </template>
            </DisclosureRow>
        </RowGroup>
    </div>
</template>
