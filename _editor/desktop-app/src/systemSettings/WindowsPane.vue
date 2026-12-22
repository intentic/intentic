<script setup lang="ts">
import { Button, DisclosureRow, RowGroup, RowNote } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import ToggleSwitch from "primevue/toggleswitch";
import { computed, ref, watch } from "vue";
import {
    allowWindows,
    grantDevice,
    listed,
    offersNative,
    screenChanging,
    screenError,
    screenStatus,
    type WindowRow,
    windowRowsOf,
} from "../device/intenticOs/screen/sandboxWindows";
import { docked } from "../device/roster";
import SettingFailure from "./SettingFailure.vue";

// SANDBOX WINDOWS (sandboxWindows.ts): a switch for each of this computer's sandboxes that lets it open windows of its own
// on this screen, off until the owner turns it on. What else one may have stands in its drawer: its windows working like
// the owner's own apps, this computer's game controllers, and virtual machines. What is granted is said on the closed row,
// so nothing that is on is ever out of sight. The one in the bar's dock comes first, open, with both of its steps in one
// press until its windows work like the owner's own.

const t = useT();

const rows = computed(() => (screenStatus.value === undefined ? [] : windowRowsOf(screenStatus.value, listed.value, docked.value)));

const open = ref(new Set<string>());
const toggle = (slug: string): void => {
    const next = new Set(open.value);
    if (!next.delete(slug)) {
        next.add(slug);
    }
    open.value = next;
};
// The docked one's drawer opens by itself once, where there is a step to take, as soon as it is known which one that is (the
// sandboxes and the roster are read apart, in either order); after that it is the reader's to open and close.
const stop = watch(
    () => rows.value.find((row) => row.docked),
    (first) => {
        if (first === undefined) {
            return;
        }
        if (offersNative(first)) {
            open.value = new Set([...open.value, first.slug]);
        }
        queueMicrotask(() => stop());
    },
    { immediate: true },
);

/** What a sandbox has on this computer, in words, on its closed row. */
const grantsOf = (row: WindowRow): string => {
    const has = [
        row.docked ? t(`desktop.os.windows.docked`) : undefined,
        row.allowed ? (row.trusted ? t(`desktop.os.windows.ownApps`) : t(`desktop.os.windows.framed`)) : undefined,
        row.controllers ? t(`desktop.os.windows.controllers`) : undefined,
        row.kvm ? t(`desktop.os.windows.machines`) : undefined,
    ].filter((part) => part !== undefined);
    return has.length === 0 ? t(`desktop.os.windows.off`) : has.join(`, `);
};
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
                :data-docked="row.docked || undefined"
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
                        <!-- The docked sandbox's one step to feeling native: allowed and like the owner's own apps, in one press. -->
                        <Button
                            v-if="offersNative(row)"
                            class="self-start"
                            size="small"
                            tier="accent"
                            :label="t(`desktop.os.windows.makeNative`)"
                            :disabled="held"
                            @click="allowWindows(row.slug, true, true)"
                        />
                        <label v-else class="flex items-center gap-4" :class="!row.allowed && `opacity-50`" data-own-apps>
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
