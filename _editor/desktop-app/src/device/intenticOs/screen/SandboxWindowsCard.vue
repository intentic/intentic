<script setup lang="ts">
import { Button, Notice } from "@intentic/ui";
import { usePoll } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import ToggleSwitch from "primevue/toggleswitch";
import { computed, inject, onMounted, ref } from "vue";
import type { OsScreenDevice, OsScreenStatus } from "../../../osSettings";
import { onScreen } from "../../../onScreen";
import { sandboxes } from "../../machine";
import { docked } from "../../roster";
import { useCardInView } from "../cardInView";
import { SCREEN_ACTIONS, offersNative, screenActions, windowRowsOf } from "./sandboxWindows";

// SANDBOX WINDOWS, on This computer when it runs Intentic OS with a screen (sandboxWindows.ts): a switch for each of
// this computer's sandboxes, off until the owner turns it on, that lets it open windows of its own on this screen; and
// under one that may, a second that lets its windows work like the owner's own apps (no frame, full screen, ready to
// type into). The lead says once what both do and the key that always brings the bar back. Under every sandbox, may it
// draw or not, two smaller switches hand it this computer's game controllers or let it run virtual machines; a line
// under the list says what they do and when they reach it. The sandbox the owner keeps in Intentic OS's dock comes first
// and says so, and until it may show windows like the owner's own apps its row offers both in one press; the system
// bar's dock opens This computer here (cardInView.ts, `card=screen`).

const t = useT();
const screen = inject(SCREEN_ACTIONS, screenActions);
const status = ref<OsScreenStatus>();
// The sandbox whose switch is being changed: one at a time, and its switch holds still meanwhile.
const changing = ref<string>();
const problem = ref<`readFailure` | `changeFailure`>();
// Brought into view by the dock's way to its sandbox's settings (cardInView.ts), once ic has said what the card shows.
const root = ref<HTMLElement | null>(null);
useCardInView(`screen`, root);

/** Sandboxes start and stop from elsewhere (the workspace, an agent), so the list is read again while on screen. */
const READ_EVERY_MS = 10_000;

const read = async (): Promise<void> => {
    try {
        status.value = (await screen.status()) ?? undefined;
        if (problem.value === `readFailure`) {
            problem.value = undefined;
        }
    } catch {
        problem.value = `readFailure`;
    }
};
// allow(product-polling): sandboxes start and stop from elsewhere with no word to this card; read only while it is on screen, and at once when it is shown again
const reading = usePoll({ everyMs: READ_EVERY_MS, visible: onScreen, check: read });
onMounted(() => reading.start());

const rows = computed(() => (status.value === undefined ? [] : windowRowsOf(status.value, sandboxes.value, docked.value)));

/** One change at a time, for one sandbox: the status ic gives after it, or the card's one notice. */
const change = async (slug: string, made: () => Promise<OsScreenStatus | null>): Promise<void> => {
    if (changing.value !== undefined) {
        return;
    }
    changing.value = slug;
    problem.value = undefined;
    try {
        status.value = (await made()) ?? undefined;
    } catch {
        problem.value = `changeFailure`;
    } finally {
        changing.value = undefined;
    }
};

/** Off, in the amber frame, or like the owner's own apps: turning a sandbox off takes its trust with it. */
const flip = (slug: string, allowed: boolean, trusted = false): Promise<void> => change(slug, () => screen.allow(slug, allowed, allowed && trusted));

/** A device grant, apart from drawing: shown under every sandbox so one that is on is never out of sight. */
const grant = (slug: string, power: OsScreenDevice, on: boolean): Promise<void> => change(slug, () => screen.device(slug, power, on));
</script>

<template>
    <section v-if="status" ref="root" class="flex flex-col gap-3 rounded-xl border border-line p-4" :aria-busy="changing !== undefined">
        <header class="flex items-start gap-2.5 text-sm">
            <Icon name="desktop" class="shrink-0 text-subtle" />
            <div class="min-w-0 flex-1">
                <h2 class="text-sm leading-tight font-semibold">{{ t(`desktop.os.windows.title`) }}</h2>
                <p class="mt-1 text-xs text-muted">{{ t(`desktop.os.windows.lead`) }}</p>
            </div>
        </header>
        <Notice v-if="problem" tone="warning" class="text-xs">{{ t(`desktop.os.windows.${problem}`) }}</Notice>
        <p v-if="!status.available && rows.some((row) => row.allowed)" class="text-xs text-muted">{{ t(`desktop.os.windows.paused`) }}</p>
        <p v-if="rows.length === 0" class="text-xs text-muted">{{ t(`desktop.os.windows.none`) }}</p>
        <ul v-else class="flex flex-col gap-2">
            <li v-for="row in rows" :key="row.slug" class="flex flex-col gap-1.5" :data-docked="row.docked || undefined">
                <div class="flex items-center gap-3">
                    <div class="min-w-0 flex-1">
                        <p class="truncate text-sm">{{ row.name }}</p>
                        <p class="text-2xs text-subtle">{{ t(row.drawing ? `desktop.os.windows.drawing` : row.allowed ? `desktop.os.windows.allowed` : `desktop.os.windows.off`) }}</p>
                        <p v-if="row.docked" class="text-2xs text-muted">{{ t(`desktop.os.windows.docked`) }}</p>
                    </div>
                    <ToggleSwitch
                        :model-value="row.allowed"
                        :disabled="changing !== undefined"
                        :aria-label="t(`desktop.os.windows.switch`, { name: row.name })"
                        class="ui-switch-sm shrink-0"
                        @update:model-value="(on: boolean) => flip(row.slug, on)"
                    />
                </div>
                <!-- The docked sandbox's one step to feeling native: allowed and like the owner's own apps, in one press. -->
                <div v-if="offersNative(row)" class="ps-3">
                    <Button
                        size="small"
                        tier="accent"
                        :label="t(`desktop.os.windows.makeNative`)"
                        :disabled="changing !== undefined"
                        @click="flip(row.slug, true, true)"
                    />
                </div>
                <!-- Only under a sandbox that may show windows: its own apps' way of showing them. -->
                <label v-if="row.allowed" class="flex items-center gap-3 ps-3" data-own-apps>
                    <span class="min-w-0 flex-1 text-xs text-muted">{{ t(`desktop.os.windows.ownApps`) }}</span>
                    <ToggleSwitch
                        :model-value="row.trusted"
                        :disabled="changing !== undefined"
                        :aria-label="t(`desktop.os.windows.ownAppsSwitch`, { name: row.name })"
                        class="ui-switch-sm shrink-0"
                        @update:model-value="(on: boolean) => flip(row.slug, true, on)"
                    />
                </label>
                <!-- Under every sandbox: a device grant does not depend on drawing, and one that is on stays in sight. -->
                <label class="flex items-center gap-3 ps-3" data-device="controllers">
                    <span class="min-w-0 flex-1 text-xs text-muted">{{ t(`desktop.os.windows.controllers`) }}</span>
                    <ToggleSwitch
                        :model-value="row.controllers"
                        :disabled="changing !== undefined"
                        :aria-label="t(`desktop.os.windows.controllersSwitch`, { name: row.name })"
                        class="ui-switch-sm shrink-0"
                        @update:model-value="(on: boolean) => grant(row.slug, `controllers`, on)"
                    />
                </label>
                <label class="flex items-center gap-3 ps-3" data-device="kvm">
                    <span class="min-w-0 flex-1 text-xs text-muted">{{ t(`desktop.os.windows.machines`) }}</span>
                    <ToggleSwitch
                        :model-value="row.kvm"
                        :disabled="changing !== undefined"
                        :aria-label="t(`desktop.os.windows.machinesSwitch`, { name: row.name })"
                        class="ui-switch-sm shrink-0"
                        @update:model-value="(on: boolean) => grant(row.slug, `kvm`, on)"
                    />
                </label>
            </li>
        </ul>
        <p v-if="rows.length > 0" class="text-2xs text-subtle">{{ t(`desktop.os.windows.devicesNote`) }}</p>
    </section>
</template>
