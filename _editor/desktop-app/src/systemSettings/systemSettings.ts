import { IntenticOsSettingsSectionSchema, type IntenticOsSettingsSection } from "@intentic/sandbox-contract/schemas/intentic-os";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { loadBluetooth } from "../device/intenticOs/bluetooth";
import { loadBrightness } from "../device/intenticOs/brightness";
import { loadBrowserKept } from "../device/intenticOs/browserBackup";
import { loadClock } from "../device/intenticOs/clock";
import { loadDrives } from "../device/intenticOs/drives/drives";
import { loadGames } from "../device/intenticOs/games";
import { loadPointer } from "../device/intenticOs/pointer";
import { loadPower } from "../device/intenticOs/power";
import { loadPrinters } from "../device/intenticOs/printers/printers";
import { absent } from "../device/intenticOs/reading";
import { followTable } from "../device/intenticOs/scanners/scanners";
import { loadScreen } from "../device/intenticOs/screen/sandboxWindows";
import { loadLock } from "../device/intenticOs/screen/security";
import { loadScreenHistory } from "../device/intenticOs/screen/screenHistory";
import { loadDisplays, loadKeyboard, loadMicrophone, loadNetwork, loadSound } from "../device/intenticOs/settings";
import { loadSoundEffects } from "../device/intenticOs/soundEffects";
import { loadOs } from "../device/intenticOs/system";
import { loadUsage } from "../device/intenticOs/usage/usage";
import { refresh } from "../device/machine";

/* SYSTEM SETTINGS (2026-12-22): Intentic OS's own settings, in a window of the app's over whichever Space is on screen
   (src-tauri/src/windows/system_settings.rs says why it is one). What is in it is what still needs an answer with every
   sandbox stopped: this computer's hardware, the sandboxes on it, which of them gets its screen and devices, the drives
   plugged in, its lock, its updates and its power. How sandboxes look, notify and work is theirs, or the account's Settings.

   The app names the section to open at (`window.__INTENTIC_SYSTEM_SETTINGS__`, then `desktop://system-settings` while the
   window is up). Each section is read as it opens and as the window gets the keyboard back, and all of them once as it
   comes up, for the state its index says beside each; the network and the sound also as the bar hears them change. */

export type SettingsSection = IntenticOsSettingsSection;

declare global {
    interface Window {
        /** This window is System settings, and the section it was asked to open at (system_settings.rs `Asked`). */
        __INTENTIC_SYSTEM_SETTINGS__?: unknown;
    }
}

/** Whether this window is System settings. */
export const isSystemSettings = (): boolean => window.__INTENTIC_SYSTEM_SETTINGS__ !== undefined;

/** Whether it asks only for the PIN this screen is still to have (system_settings.rs `ask_for_a_pin`). */
export const asksForPin = (): boolean => {
    const asked = window.__INTENTIC_SYSTEM_SETTINGS__;
    return typeof asked === `object` && asked !== null && `pin` in asked && asked.pin === true;
};

/** The section an ask names; nothing for none, or for one this page does not know. Pure. */
export const askedSection = (asked: unknown): SettingsSection | undefined => {
    if (typeof asked !== `object` || asked === null || !(`section` in asked)) {
        return undefined;
    }
    const read = IntenticOsSettingsSectionSchema.safeParse(asked.section);
    return read.success ? read.data : undefined;
};

/** Hears the section the app asks for while this window is up; an ask for none leaves the reader where they are. */
export const onSectionAsked = (handler: (section: SettingsSection) => void): Promise<UnlistenFn> =>
    listen(`desktop://system-settings`, (event) => {
        const section = askedSection(event.payload);
        if (section !== undefined) {
            handler(section);
        }
    });

/** The index, in blocks: the machine's hardware and clock, what is on it and may use its screen, what uses it and the system itself. */
export const SECTIONS: readonly (readonly SettingsSection[])[] = [
    [`network`, `bluetooth`, `sound`, `displays`, `input`, `printers`, `power`, `clock`],
    [`lock`, `sandboxes`, `windows`, `games`, `drives`],
    [`usage`, `system`],
];

/** What each section reads. */
export const LOAD: Readonly<Record<SettingsSection, () => Promise<unknown>>> = {
    network: loadNetwork,
    bluetooth: loadBluetooth,
    sound: () => Promise.all([loadSound(), loadSoundEffects(), loadMicrophone()]),
    displays: () => Promise.all([loadDisplays(), loadBrightness(), loadGames()]),
    input: () => Promise.all([loadKeyboard(), loadPointer()]),
    printers: () => Promise.all([loadPrinters(), followTable()]),
    power: loadPower,
    clock: loadClock,
    lock: () => Promise.all([loadLock(), loadScreenHistory()]),
    sandboxes: refresh,
    windows: loadScreen,
    usage: () => loadUsage(),
    games: loadGames,
    drives: loadDrives,
    system: () => Promise.all([loadOs(), loadBrowserKept()]),
};

// The setting whose absence hides a section: ic says there is no screen on the server edition, so there is nothing to
// lock, to turn off, to pair with, to resize, to play on or to hand a sandbox there. A system from before printers has none
// to say.
const NEEDS: Partial<Record<SettingsSection, string>> = {
    bluetooth: `bluetooth`,
    displays: `screens`,
    input: `keyboard`,
    printers: `printers`,
    power: `screens`,
    lock: `screen lock`,
    windows: `sandbox windows`,
    games: `games`,
};

/** The index as this computer has it: without the sections ic said there is nothing for. */
export const sectionsHere = (missing: ReadonlySet<string> = absent): readonly (readonly SettingsSection[])[] =>
    SECTIONS.map((block) =>
        block.filter((section) => {
            const needs = NEEDS[section];
            return needs === undefined || !missing.has(needs);
        }),
    ).filter((block) => block.length > 0);
