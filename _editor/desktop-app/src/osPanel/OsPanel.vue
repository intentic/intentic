<script setup lang="ts">
import type { IntenticOsBarStatus } from "@intentic/sandbox-contract/schemas/intentic-os";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef } from "vue";
import NetworkCard from "../device/intenticOs/NetworkCard.vue";
import { loadNetwork, loadSound, takeBarReading } from "../device/intenticOs/settings";
import SoundCard from "../device/intenticOs/SoundCard.vue";
import { fitToContent } from "../desktop";
import { useFitToContent } from "../fitWindow";
import { OS_STATUS_EVENT, onOsPanel, osPanelClose, osPanelHello, osPanelReady, osPanelSettings, osStatusOf, type OsPanelName } from "./osPanel";
import PowerPanel from "./PowerPanel.vue";
import UpdatePanel from "./UpdatePanel.vue";

// THE SYSTEM BAR'S PANEL (osPanel.ts says why it is a window of its own): the one the app asks for, drawn on the kit's
// floating surface as any anchored overlay of the editor is, sized to what it holds, and put away by Escape or a press
// outside it. The network and the sound are drawn with the parts System settings draws them with, so a setting reads and
// changes the same in both places; at the foot, the way there for everything the panel leaves out.

const t = useT();

const panel = ref<OsPanelName | undefined>(undefined);
// The name a reader's screen reader hears for the panel: each one's own heading.
const label = computed(() => {
    switch (panel.value) {
        case `network`:
            return t(`desktop.os.network.title`);
        case `sound`:
            return t(`desktop.os.sound.title`);
        case `power`:
            return t(`desktop.os.power.title`);
        case `update`:
            return t(`desktop.os.panel.updateTitle`);
        default:
            return undefined;
    }
});
/** The section of System settings that holds the rest of what the panel is about. */
const more = computed(() => {
    switch (panel.value) {
        case `network`:
        case `sound`:
            return panel.value;
        case `update`:
            return `system` as const;
        default:
            return undefined;
    }
});
/** The system as the bar reads it: as the app handed it with the ask, then as it pushes it while the panel is up. */
const status = shallowRef<IntenticOsBarStatus | undefined>(undefined);

// On Linux the window is transparent with room around the card for its shadow (close.rs `card_gutter`): at its sides and
// foot, never over the bar above it.
const ownShadow = window.__INTENTIC_CARD_SHADOW__ === true;
if (ownShadow) {
    document.documentElement.style.background = `transparent`;
    document.body.style.background = `transparent`;
}

const content = ref<HTMLElement | undefined>(undefined);
const card = ref<HTMLElement | undefined>(undefined);
// Every change of size once it shows (the networks arriving, a password asked for) is the window's too.
useFitToContent(content);

/** The window as tall as the panel just drawn, before the app shows it. Measured as soon as it is drawn, never on a frame:
 *  the window waits in sway's scratchpad meanwhile, where no frame comes (os_panel.rs). */
const fitNow = async (): Promise<void> => {
    await nextTick();
    const height = content.value === undefined ? 0 : Math.ceil(content.value.getBoundingClientRect().height);
    if (height > 0) {
        await fitToContent(height, window.devicePixelRatio);
    }
};

// Where the keys go as it opens: the control that has them first (the sound's slider, so the arrows turn it), else the card.
const focusFirst = (): void => {
    const first = card.value?.querySelector<HTMLElement>(`[data-panel-focus]`);
    // No ring: the reader pressed the sign with the pointer, and the keys only have to be there if they want them.
    (first ?? card.value)?.focus({ preventScroll: true, focusVisible: false });
};

const open = async (asked: OsPanelName, reading: IntenticOsBarStatus | null): Promise<void> => {
    if (reading !== null) {
        status.value = reading;
        // The bar's reading is seconds old at most: drawn at once, and read again below.
        takeBarReading(reading);
    }
    panel.value = asked;
    if (asked === `network`) {
        void loadNetwork();
    } else if (asked === `sound`) {
        void loadSound();
    }
    await fitNow();
    await osPanelReady();
    focusFirst();
};

const heardStatus = (event: Event): void => {
    const next = osStatusOf(event);
    if (next !== undefined) {
        status.value = next;
    }
};

// Escape anywhere puts it away; a field that has its own use for Escape (the Wi-Fi password) stops it first.
const onKey = (event: KeyboardEvent): void => {
    if (event.key === `Escape` && !event.defaultPrevented) {
        void osPanelClose();
    }
};

let unlisten: UnlistenFn | undefined;
onMounted(async () => {
    window.addEventListener(OS_STATUS_EVENT, heardStatus);
    window.addEventListener(`keydown`, onKey);
    unlisten = await onOsPanel((ask) => {
        if (ask.panel === null) {
            panel.value = undefined;
            return;
        }
        void open(ask.panel, ask.status);
    });
    await osPanelHello();
});
onUnmounted(() => {
    unlisten?.();
    window.removeEventListener(OS_STATUS_EVENT, heardStatus);
    window.removeEventListener(`keydown`, onKey);
});
</script>

<template>
    <!-- The window: the card, and round it the transparent room for its shadow, where a press is a press outside it. -->
    <div class="h-dvh text-content" :class="!ownShadow && `bg-canvas`" @mousedown.self="osPanelClose">
        <div ref="content" :class="ownShadow && `px-6 pt-1.5 pb-6`" @mousedown.self="osPanelClose">
            <div
                v-if="panel"
                ref="card"
                class="ui-anchored-surface p-4 focus:outline-none"
                :class="!ownShadow && `rounded-none border-0 shadow-none`"
                role="dialog"
                :aria-label="label"
                tabindex="-1"
            >
                <NetworkCard v-if="panel === `network`" />
                <SoundCard v-else-if="panel === `sound`" />
                <PowerPanel v-else-if="panel === `power`" :status="status" />
                <UpdatePanel v-else :status="status" />
                <!-- The rest of what this panel's section holds is one press away, not repeated here. The battery has none. -->
                <div v-if="more" class="mt-3 border-t border-line pt-1">
                    <button type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` }, `-mb-1.5`)" @click="osPanelSettings(more)">
                        <span>{{ t(`desktop.os.settings.title`) }}</span>
                        <Icon name="chevron-right" class="shrink-0" />
                    </button>
                </div>
            </div>
        </div>
    </div>
</template>
