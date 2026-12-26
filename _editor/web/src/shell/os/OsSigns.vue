<!-- WHAT THIS COMPUTER IS DOING, on a machine running Intentic OS: an update ready, the network, the sound, the battery, each
     a press of its own that opens its small panel right under it, where what it says is changed, lit while that is up.
     Drawn at the right end of Intentic Browser's strip (local/browser/strip/StripEnd.vue) and, in an app from before, of the
     system's bar (OsBar.vue); nothing until the app has said any. The panels are the bar's they stand in (osBarPanels.ts):
     one up at a time, the pointer moving a pressed one from mark to mark.
     On the strip each is the kit's overlay as its neighbours' are (2026-12-25, the owner: the panels were bare rectangles
     that did not match the design system): the strip is the app's own page and can change the settings itself, so what is in
     them is handed in by who hosts it (`panel`). The bar of an app from before is a page that cannot, and asks that app for
     a window of its own by link (osShell.ts `openOsPanel`). -->
<script setup lang="ts">
import { type IntenticOsPanel, IntenticOsPanelSchema, type IntenticOsSettingsSection } from "@intentic/sandbox-contract/schemas/intentic-os";
import { AnchoredOverlay, ui } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import { type Component, computed, onScopeDispose, ref, shallowRef, watch } from "vue";
import { joinOsBar } from "./osBarPanels";
import {
    hasSystemSettings,
    OS_SIGN_CARD,
    openOsPanel,
    opensPanels,
    openSystemSettings,
    openThisComputerSpace,
    type OsSign,
    osSignsOf,
    type OsSignWords,
    type PanelAnchor,
    useOsStatus,
    useShownPanel,
} from "./osShell";

const { foot, panel } = defineProps<{
    /** The foot of the bar they stand in, where the app hangs a panel it draws. */
    foot: () => number | undefined;
    /** What a panel of this page's own holds, by who hosts it (localBrowserHost.ts `systemPanel`). */
    panel?: Component;
}>();

/** The section of System settings with the rest of what a panel is about; the battery has none. */
const SECTIONS: Readonly<Record<IntenticOsPanel, IntenticOsSettingsSection | undefined>> = {
    update: `system`,
    network: `network`,
    sound: `sound`,
    power: undefined,
};

const t = useT();

const status = useOsStatus();
const words = computed<OsSignWords>(() => ({
    update: t(`shell.os.update`),
    offline: t(`shell.os.offline`),
    wired: t(`shell.os.wired`),
    wifi: (name) => (name === null || name === `` ? t(`shell.os.wifiUnnamed`) : t(`shell.os.wifi`, { name })),
    muted: t(`shell.os.muted`),
    volume: (percent) => t(`shell.os.volume`, { percent }),
    battery: (percent) => t(`shell.os.battery`, { percent }),
    charging: (percent) => t(`shell.os.charging`, { percent }),
}));
const signs = computed(() => osSignsOf(status.value, words.value));

/* WHAT A PRESS OPENS: a panel of this page's own where whoever hosts it draws them (`panel`), or one the app is asked for by
   link and draws over the page, or, for an app from before either, This computer at the sign's card. */
const panels = panel !== undefined || opensPanels();
const row = ref<HTMLElement | null>(null);
const signOf = (id: IntenticOsPanel): HTMLElement | undefined => row.value?.querySelector<HTMLElement>(`[data-os-sign="${id}"]`) ?? undefined;

// This page's own: the one up, and what hangs it.
const shown = ref<IntenticOsPanel>();
const surface = ref<HTMLElement | null>(null);
const isOpen = computed({
    get: () => shown.value !== undefined && trigger.value !== undefined,
    set: (open) => {
        if (!open) {
            shown.value = undefined;
        }
    },
});
// The sign it hangs under, looked for again as the signs change: one that went (a cable pulled out) takes its panel along.
const trigger = computed(() => (shown.value !== undefined && signs.value.some((sign) => sign.id === shown.value) ? signOf(shown.value) : undefined));
const shownLabel = computed(() => signs.value.find((sign) => sign.id === shown.value)?.label);
const settings = computed(() => (shown.value === undefined ? undefined : SECTIONS[shown.value]));
const toSettings = (): void => {
    const section = settings.value;
    shown.value = undefined;
    openSystemSettings(section);
};

// The app's: what the page last asked it for, until it next says which panel is up or a beat passes: the panel on its way
// counts as up (its sign lights at the press), and the one being put away is not asked away twice, which would open it
// again (the app takes a sign's link as a toggle).
const shownByApp = useShownPanel();
const ASK_SETTLES_MS = 1500;
const asked = shallowRef<{ readonly panel: IntenticOsPanel | null } | undefined>(undefined);
let settles: ReturnType<typeof setTimeout> | undefined;
const settled = (): void => {
    clearTimeout(settles);
    asked.value = undefined;
};
watch(shownByApp, settled);
onScopeDispose(settled);
const signUp = computed(() => {
    if (panel !== undefined) {
        return shown.value ?? null;
    }
    return asked.value === undefined ? shownByApp.value : asked.value.panel;
});

// Where a sign stands, for the app to hang its panel: its middle, on the bar's foot.
const anchorOf = (sign: HTMLElement): PanelAnchor => {
    const pressed = sign.getBoundingClientRect();
    return { x: pressed.left + pressed.width / 2, y: foot() ?? pressed.bottom, width: document.documentElement.clientWidth };
};
const askFor = (id: IntenticOsPanel, sign: HTMLElement | undefined): void => {
    const next = signUp.value === id ? undefined : id;
    if (panel !== undefined) {
        shown.value = next;
        return;
    }
    asked.value = { panel: next ?? null };
    clearTimeout(settles);
    settles = setTimeout(settled, ASK_SETTLES_MS);
    openOsPanel(id, sign === undefined ? { x: 0, y: 0, width: 0 } : anchorOf(sign));
};
const press = (sign: OsSign, event: MouseEvent): void => {
    if (!panels) {
        openThisComputerSpace(OS_SIGN_CARD[sign.id]);
        return;
    }
    // SAFETY: bound on the sign's own <button>.
    askFor(sign.id, event.currentTarget as HTMLElement);
};

// Each sign's panel among the bar's. Always pressed: nothing raises one but a press or the pointer moving a pressed one.
const arrivals = new Map(
    (panels ? IntenticOsPanelSchema.options : []).map((id) => [
        id,
        joinOsBar(id, {
            up: () => signUp.value === id,
            pressed: () => signUp.value === id,
            // One swapped for another in place, whoever draws them: this page has one overlay for the four of them.
            swaps: true,
            show: (sign) => askFor(id, sign),
            hide: () => {
                if (signUp.value === id) {
                    askFor(id, signOf(id));
                }
            },
            surface: () => (panel === undefined ? undefined : surface.value),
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
                    signUp === sign.id && `bg-overlay`,
                    sign.warn === true && `text-warning`,
                )
            "
            :aria-label="sign.label"
            :aria-haspopup="panels ? `dialog` : undefined"
            :aria-expanded="panels ? signUp === sign.id : undefined"
            v-tooltip.bottom="sign.label"
            :data-os-sign="sign.id"
            @pointerenter="arrivals.get(sign.id)?.($event)"
            @click="press(sign, $event)"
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
