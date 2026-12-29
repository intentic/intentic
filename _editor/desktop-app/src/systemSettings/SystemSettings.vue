<script setup lang="ts">
import { ConfirmDialog, ui, useNarrow } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { type Component, computed, onMounted, onUnmounted, ref, watch } from "vue";
import { clearForCardShadow } from "../cardShadow";
import { OS_STATUS_EVENT, osStatusOf } from "../desktopOs";
import DrivesCard from "../device/intenticOs/drives/DrivesCard.vue";
import { restError } from "../device/intenticOs/power";
import { takeBarReading, undoDisplay } from "../device/intenticOs/settings";
import { agreed, osQuestion, osRun } from "../device/intenticOs/system";
import { followRoster } from "../device/roster";
import { askWith } from "../device/sandboxes";
import { useDevice } from "../device/useDevice";
import { dragWindow } from "../dragWindow";
import BluetoothPane from "./BluetoothPane.vue";
import ClockPane from "./ClockPane.vue";
import DisplaysPane from "./DisplaysPane.vue";
import GamesPane from "./GamesPane.vue";
import InputPane from "./InputPane.vue";
import LockPane from "./LockPane.vue";
import NetworkPane from "./NetworkPane.vue";
import PowerFoot from "./PowerFoot.vue";
import PowerPane from "./PowerPane.vue";
import SandboxesPane from "./SandboxesPane.vue";
import SettingFailure from "./SettingFailure.vue";
import SettingsIndex from "./SettingsIndex.vue";
import SoundPane from "./SoundPane.vue";
import SystemPane from "./SystemPane.vue";
import { askedSection, LOAD, onSectionAsked, sectionsHere, type SettingsSection } from "./systemSettings";
import UsagePane from "./UsagePane.vue";
import WindowsPane from "./WindowsPane.vue";

// SYSTEM SETTINGS (systemSettings.ts says what is in it and why it is a window of its own): the sections on the left, each
// saying how it stands now, and the open one beside them. A change is made where it is read and saves itself, so there is
// nothing to apply; the × and Escape close it, once a screen's change still on trial is put back.

const t = useT();

const PANES: Readonly<Record<SettingsSection, Component>> = {
    network: NetworkPane,
    bluetooth: BluetoothPane,
    sound: SoundPane,
    displays: DisplaysPane,
    input: InputPane,
    power: PowerPane,
    clock: ClockPane,
    lock: LockPane,
    sandboxes: SandboxesPane,
    windows: WindowsPane,
    usage: UsagePane,
    games: GamesPane,
    drives: DrivesCard,
    system: SystemPane,
};

const picked = ref<SettingsSection>(askedSection(window.__INTENTIC_SYSTEM_SETTINGS__) ?? `network`);
// A section ic turns out to have nothing for gives way to the first one there is.
const section = computed(() => {
    const here = sectionsHere().flat();
    return here.includes(picked.value) ? picked.value : (here[0] ?? `system`);
});
watch(section, (next) => void LOAD[next]());

// This computer going down, or a change to the system it runs, is followed where its lines are, whichever window began it.
watch(osRun, (run, before) => {
    if (run !== undefined && before === undefined) {
        picked.value = `system`;
    }
});

const card = ref<HTMLElement | undefined>(undefined);
const pane = ref<HTMLElement | undefined>(undefined);
watch(section, () => pane.value?.scrollTo({ top: 0 }), { flush: `post` });
/** Narrower than this, the index folds to its glyphs (a small screen, or everything on it drawn twice as big). */
const NARROW_REM = 40;
const narrow = useNarrow(card, NARROW_REM);

const ownShadow = clearForCardShadow();

const close = (): Promise<void> => getCurrentWindow().close();
// Escape closes what is open over the window first: an open list and a field that has its own use for it stop the key
// before it gets here, and a question is answered by it, so whether one was up is read on the key's way down.
let asked = false;
const onKeyDown = (): void => {
    asked = osQuestion.value !== undefined;
};
const onKey = (event: KeyboardEvent): void => {
    if (event.key === `Escape` && !event.defaultPrevented && !asked) {
        void close();
    }
};
const heardStatus = (event: Event): void => {
    const reading = osStatusOf(event);
    if (reading !== undefined) {
        takeBarReading(reading);
    }
};
const focused = (): void => void LOAD[section.value]();

const listening: Promise<UnlistenFn>[] = [];
onMounted(() => {
    window.addEventListener(`keydown`, onKeyDown, { capture: true });
    window.addEventListener(`keydown`, onKey);
    window.addEventListener(OS_STATUS_EVENT, heardStatus);
    window.addEventListener(`focus`, focused);
    listening.push(
        onSectionAsked((next) => (picked.value = next)),
        // However it is closed, the bar's own way included: a screen left on trial by nobody goes back first.
        getCurrentWindow().onCloseRequested(() => undoDisplay()),
    );
    for (const load of Object.values(LOAD)) {
        void load();
    }
    void followRoster();
    // The store of This device: its sandboxes, its engine and the drives, and every run on them as its lines come.
    askWith(agreed);
    useDevice()
        .startDevice({ takesWork: false })
        .catch((error: unknown) => console.error(`[system settings] this computer could not be read:`, error));
});
onUnmounted(() => {
    window.removeEventListener(`keydown`, onKeyDown, { capture: true });
    window.removeEventListener(`keydown`, onKey);
    window.removeEventListener(OS_STATUS_EVENT, heardStatus);
    window.removeEventListener(`focus`, focused);
    for (const heard of listening) {
        void heard.then((stop) => stop());
    }
});
</script>

<template>
    <div class="h-dvh text-content" :class="ownShadow ? `p-6` : `bg-canvas`">
        <!-- `contain-paint` keeps the question's dimmed ground inside the card's own rounded edge, off the clear room round it. -->
        <div
            ref="card"
            class="relative flex h-full overflow-hidden bg-canvas contain-paint"
            :class="ownShadow && `rounded-lg border border-line shadow-lg`"
            role="dialog"
            :aria-label="t(`desktop.os.settings.title`)"
        >
            <SettingsIndex :section="section" :narrow="narrow" @pick="(next) => (picked = next)" />

            <section class="flex min-w-0 flex-1 flex-col" :aria-label="t(`desktop.os.settings.section.${section}`)">
                <!-- The header is the title bar: every press on it that isn't the × moves the window (dragWindow.ts). -->
                <header class="flex h-15 shrink-0 items-center gap-3 px-6 pt-1 select-none" @mousedown="dragWindow">
                    <h1 class="min-w-0 flex-1 truncate text-lg font-semibold">{{ t(`desktop.os.settings.section.${section}`) }}</h1>
                    <button type="button" :class="ui.iconButton({ size: `md` })" :aria-label="t(`ui.action.close`)" @click="close">
                        <Icon name="times" />
                    </button>
                </header>
                <div ref="pane" class="ui-softscroll min-h-0 flex-1 overflow-y-auto px-6 pt-1 pb-6">
                    <!-- What the foot's Sleep came to when it did not, whichever section is open. -->
                    <SettingFailure
                        class="mb-6"
                        :model-value="restError?.reason"
                        :title="t(`desktop.os.power.didntSleep`)"
                        @update:model-value="restError = undefined"
                    />
                    <component :is="PANES[section]" />
                </div>
                <PowerFoot v-if="narrow" />
            </section>

            <!-- What a press asks before it takes this computer or a sandbox down, or changes what its next boot runs (system.ts). -->
            <ConfirmDialog
                v-if="card"
                :open="osQuestion !== undefined"
                :header="osQuestion?.title ?? ``"
                :description="osQuestion?.body"
                :confirm-label="osQuestion?.ok ?? ``"
                :destructive="osQuestion?.destructive === true"
                :append-to="card"
                @confirm="osQuestion?.answer(true)"
                @cancel="osQuestion?.answer(false)"
            />
        </div>
    </div>
</template>
