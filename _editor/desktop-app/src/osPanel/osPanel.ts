import {
    IntenticOsBarStatusSchema,
    IntenticOsPanelAskSchema,
    type IntenticOsBarStatus,
    type IntenticOsPanel,
    type IntenticOsPanelAsk,
    type IntenticOsPowerStatus,
    type IntenticOsSettingsSection,
} from "@intentic/sandbox-contract/schemas/intentic-os";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/* THE SYSTEM BAR'S PANELS (2026-12-06, the owner: "managing wired network or sound in the top-right corner should not
   open a full-screen view", a neat overlay instead). On Intentic OS's screen a press on one of the bar's signs (the web's
   shell/os/OsBar.vue) opens a small panel under it rather than a page: the network, the sound, the battery, a staged
   update, each with the way to its section of System settings (../systemSettings/) at its foot. The page that draws the
   bar has no way to run the system's settings, so the app draws the panel in a window of its own bundle
   (src-tauri/src/windows/os_panel.rs), kept alive and reused, which has them.

   The app tells this window which panel to draw (`desktop://os-panel`, with the bar's last reading of the system so it
   paints at once), the page draws it, sizes the window to it (`fit_to_content`) and says it is ready (`os_panel_ready`),
   and only then does the app put it under the sign. Escape, a press outside the card, the window losing focus and a second
   press on the same sign put it away. */

/** Put away: what an ask of a shape this page does not know (an app newer than it) comes to. */
const NOTHING: IntenticOsPanelAsk = { panel: null, status: null };

/** The system's reading an `intentic-os-status` event carries (shell/status.rs); nothing for any other event. Pure. */
export const osStatusOf = (event: Event): IntenticOsBarStatus | undefined => {
    if (!(event instanceof CustomEvent)) {
        return undefined;
    }
    const read = IntenticOsBarStatusSchema.safeParse(event.detail);
    return read.success ? read.data : undefined;
};

/* THE BATTERY, as the power panel says it. */

/** A battery this low is worth the reader's eye: the bar's sign turns amber at the same level (osShell.ts). */
const BATTERY_LOW = 15;

export type BatteryState = `charging` | `full` | `onBattery` | `low` | `unknown`;

export interface Battery {
    readonly percent: number;
    readonly state: BatteryState;
}

/** The battery's level and what it is doing; nothing on a machine with none, or one whose level the kernel does not say.
 *  `charging` true at 100 is full: the kernel's `Full` reads as charging (the app's power.rs). Pure. */
export const batteryOf = (power: IntenticOsPowerStatus | null | undefined): Battery | undefined => {
    if (power === null || power === undefined || !power.battery || power.percent === null) {
        return undefined;
    }
    const percent = Math.round(power.percent);
    if (power.charging === true) {
        return { percent, state: percent >= 100 ? `full` : `charging` };
    }
    if (power.charging === false) {
        return { percent, state: percent <= BATTERY_LOW ? `low` : `onBattery` };
    }
    return { percent, state: `unknown` };
};

/* THE APP'S SIDE (windows/os_panel.rs). */

declare global {
    interface Window {
        /** This window is the bar's panel (os_panel.rs). */
        __INTENTIC_OS_PANEL__?: boolean;
    }
}

/** Whether this window is the bar's panel. */
export const isOsPanel = (): boolean => window.__INTENTIC_OS_PANEL__ === true;

/** Hears each thing the app asks of this window: a panel to draw with the bar's reading, or none (put away). */
export const onOsPanel = (handler: (ask: IntenticOsPanelAsk) => void): Promise<UnlistenFn> =>
    listen(`desktop://os-panel`, (event) => {
        const read = IntenticOsPanelAskSchema.safeParse(event.payload);
        handler(read.success ? read.data : NOTHING);
    });

/** Listening now: the app answers with the panel it was asked for before this page could hear, if any. */
export const osPanelHello = (): Promise<void> => invoke(`os_panel_hello`);

/** Drawn and sized: the app puts the window under its sign. */
export const osPanelReady = (): Promise<void> => invoke(`os_panel_ready`);

/** Put the panel away. */
export const osPanelClose = (): Promise<void> => invoke(`os_panel_close`);

/** The panels, by the word the app names them with. */
export type OsPanelName = IntenticOsPanel;

/** Put the panel away and open System settings at a section. */
export const osPanelSettings = (section: IntenticOsSettingsSection): Promise<void> => invoke(`os_panel_settings`, { section });

/** The DOM event the app hands every page the system's reading by (shell/status.rs `PAGE_EVENT`), this window's too. */
export const OS_STATUS_EVENT = `intentic-os-status`;
