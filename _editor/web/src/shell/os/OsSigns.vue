<!-- WHAT THIS COMPUTER IS DOING, on a machine running Intentic OS: an update ready, the network, the sound, the battery, each
     a press of its own that opens its small panel right under it, where what it says is changed (osShell.ts `openOsPanel`),
     lit while that is up. Drawn at the right end of the system's bar (OsBar.vue) and of Intentic Browser's strip
     (local/browser/strip/StripEnd.vue), and nothing until the app has said any. The panels are the bar's they stand in
     (osBarPanels.ts): one up at a time, the pointer moving a pressed one from mark to mark. An app from before opens This
     computer at the sign's card instead. -->
<script setup lang="ts">
import { type IntenticOsPanel, IntenticOsPanelSchema } from "@intentic/sandbox-contract/schemas/intentic-os";
import { ui } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";
import { joinOsBar } from "./osBarPanels";
import {
    OS_SIGN_CARD,
    openOsPanel,
    opensPanels,
    openThisComputerSpace,
    type OsSign,
    osSignsOf,
    type OsSignWords,
    type PanelAnchor,
    useOsStatus,
    useShownPanel,
} from "./osShell";

const { foot } = defineProps<{
    /** The foot of the bar they stand in, where their panels hang. */
    foot: () => number | undefined;
}>();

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

const panels = opensPanels();
const shownPanel = useShownPanel();
const row = ref<HTMLElement | null>(null);

// What the page last asked the app for, until the app next says which panel is up or a beat passes: the panel on its way
// counts as up (its sign lights at the press), and the one being put away is not asked away twice, which would open it
// again (the app takes a sign's link as a toggle).
const ASK_SETTLES_MS = 1500;
const asked = shallowRef<{ readonly panel: IntenticOsPanel | null } | undefined>(undefined);
let settles: ReturnType<typeof setTimeout> | undefined;
const settled = (): void => {
    clearTimeout(settles);
    asked.value = undefined;
};
watch(shownPanel, settled);
onScopeDispose(settled);
const signUp = computed(() => (asked.value === undefined ? shownPanel.value : asked.value.panel));

// Where a sign stands, for the app to hang its panel: its middle, on the bar's foot.
const anchorOf = (sign: HTMLElement): PanelAnchor => {
    const pressed = sign.getBoundingClientRect();
    return { x: pressed.left + pressed.width / 2, y: foot() ?? pressed.bottom, width: document.documentElement.clientWidth };
};
const askFor = (panel: IntenticOsPanel, sign: HTMLElement | null | undefined): void => {
    asked.value = { panel: signUp.value === panel ? null : panel };
    clearTimeout(settles);
    settles = setTimeout(settled, ASK_SETTLES_MS);
    openOsPanel(panel, sign === null || sign === undefined ? { x: 0, y: 0, width: 0 } : anchorOf(sign));
};
const press = (sign: OsSign, event: MouseEvent): void => {
    if (!panels) {
        openThisComputerSpace(OS_SIGN_CARD[sign.id]);
        return;
    }
    // SAFETY: bound on the sign's own <button>.
    askFor(sign.id, event.currentTarget as HTMLElement);
};

// Each sign's panel, the app's to draw, among the bar's. Always pressed: nothing raises one but a press or the pointer
// moving a pressed one.
const arrivals = new Map(
    (panels ? IntenticOsPanelSchema.options : []).map((id) => [
        id,
        joinOsBar(id, {
            up: () => signUp.value === id,
            pressed: () => signUp.value === id,
            appDrawn: true,
            show: (trigger) => askFor(id, trigger),
            hide: () => {
                if (signUp.value === id) {
                    askFor(id, row.value?.querySelector<HTMLElement>(`[data-os-sign="${id}"]`));
                }
            },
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
</template>
