import type {
    IntenticOsBarStatus,
    IntenticOsDisplayList,
    IntenticOsDisplayMode,
    IntenticOsDisplaySpot,
    IntenticOsKeyboardLayouts,
    IntenticOsKeyboardStatus,
    IntenticOsNetworkStatus,
    IntenticOsSoundInputs,
    IntenticOsSoundOutputs,
    IntenticOsSoundStatus,
    IntenticOsWifiList,
} from "@intentic/sandbox-contract/schemas/intentic-os";
import { ref } from "vue";
import {
    osDisplayArrange,
    osDisplayIdentify,
    osDisplayList,
    osDisplaySeen,
    osDisplaySet,
    osKeyboardLayouts,
    osKeyboardSet,
    osKeyboardStatus,
    osNetworkStatus,
    osSoundInput,
    osSoundInputs,
    osSoundOutput,
    osSoundOutputs,
    osSoundSet,
    osSoundSetInput,
    osSoundStatus,
    osWifiConnect,
    osWifiForget,
    osWifiList,
    osWifiRadio,
} from "../../osSettings";
import { hearBluetooth } from "./bluetooth";
import { hearBrightness } from "./brightness";
import { DISPLAY_TRIAL_MS } from "./displayCard";
import { joinSaidOf } from "./networkCard";
import { readInto } from "./reading";
import { soundLevel } from "./soundLevel";

// INTENTIC OS'S SETTINGS (src-tauri/src/os_settings.rs runs the OS's own `ic os network|sound|display|keyboard`): what
// each reads, held for System settings (../../systemSettings/) and the bar's network and sound panels (../../systemPanel/),
// and the changes a person makes there. The pointer, the clock,
// Bluetooth and the brightness are beside this (pointer.ts, clock.ts, bluetooth.ts, brightness.ts). Each is read as
// its section or panel opens, and again after a change; the network and the sound also as the bar hears them change
// (`takeBarReading`); the Wi-Fi networks when the list asks, since a rescan takes seconds. Undefined is "nothing to show":
// ic not answered yet, or answered that there is none, which `absent` tells apart. Kept at module scope, one reading per
// window.

export const network = ref<IntenticOsNetworkStatus | undefined>(undefined);
export const wifi = ref<IntenticOsWifiList | undefined>(undefined);
export const wifiScanning = ref(false);
/** A Wi-Fi change under way: the radio, a network forgotten. */
export const wifiChanging = ref(false);
/** The network being joined. */
export const joining = ref<string | undefined>(undefined);
/** The network the password field is up for, and whether the last one typed for it was refused. */
export const asking = ref<{ readonly ssid: string; readonly wrong: boolean } | undefined>(undefined);
/** A Wi-Fi read or change that did not work, in ic's words, and the network it was about. */
export const wifiError = ref<{ readonly ssid: string | undefined; readonly reason: string } | undefined>(undefined);

export const sound = ref<IntenticOsSoundStatus | undefined>(undefined);
export const soundOutputs = ref<IntenticOsSoundOutputs | undefined>(undefined);
export const soundError = ref<string | undefined>(undefined);
export const soundInputs = ref<IntenticOsSoundInputs | undefined>(undefined);
export const microphoneError = ref<string | undefined>(undefined);

export const displays = ref<IntenticOsDisplayList | undefined>(undefined);
/** The screen whose change is being made. */
export const displayChanging = ref<string | undefined>(undefined);
/** A screen's new mode or size on trial: kept at the reader's word, else put back when the time is up. */
export const displayTrial = ref<{ readonly output: string; readonly endsAt: number } | undefined>(undefined);
export const displayError = ref<string | undefined>(undefined);

export const keyboard = ref<IntenticOsKeyboardStatus | undefined>(undefined);
export const keyboardLayouts = ref<IntenticOsKeyboardLayouts | undefined>(undefined);
export const keyboardChanging = ref(false);
export const keyboardError = ref<string | undefined>(undefined);

/** How this computer is online now: the Network section, and the system bar's network panel as it opens. */
export const loadNetwork = (): Promise<void> => readInto(`network`, osNetworkStatus, network);

/** The sound and the places it can play: the Sound section, and the system bar's sound panel as it opens. A sound whose
 *  change is still on its way is not read, which would undo it on screen. */
export const loadSound = async (): Promise<void> => {
    await Promise.all([speaker.pending() ? undefined : readSound(), readInto(`sound outputs`, osSoundOutputs, soundOutputs)]);
};

/** The microphones, and how loud the one in use hears. */
export const loadMicrophone = async (): Promise<void> => {
    if (!microphone.pending()) {
        await readInputs();
    }
};

/** The screens; not while a change of one is being made, whose own read says what came of it. */
export const loadDisplays = async (): Promise<void> => {
    if (displayChanging.value !== undefined || arranging) {
        return;
    }
    const before = hasHalfColours(trial?.output);
    await readInto(`screens`, osDisplayList, displays, displayError);
    // Until now it was black (ic's os/display/link.blood finds that out), so there was nothing to say yes to.
    if (trial !== undefined && !before && hasHalfColours(trial.output)) {
        startTrial(trial);
    }
};

export const loadKeyboard = async (): Promise<void> => {
    if (!keyboardChanging.value) {
        await readInto(`keyboard`, osKeyboardStatus, keyboard, keyboardError);
    }
};

/** The system bar's own reading (the app's shell/status.rs), seconds old at most, drawn while the panel it opened reads
 *  the setting again: so the panel paints at once. A part the bar could not read, or a sound change still on its way,
 *  is left as it is. */
export const takeBarReading = (reading: IntenticOsBarStatus): void => {
    if (reading.network !== null) {
        network.value = reading.network;
    }
    if (reading.sound !== null && !speaker.pending()) {
        sound.value = reading.sound;
    }
    hearBluetooth(reading.bluetooth);
    hearBrightness(reading.brightness);
};

/* THE NETWORK. */

/** The Wi-Fi networks in reach: a rescan, a few seconds. */
export const scanWifi = async (): Promise<void> => {
    if (wifiScanning.value) {
        return;
    }
    wifiScanning.value = true;
    try {
        wifi.value = (await osWifiList()) ?? undefined;
    } catch (error) {
        wifiError.value = { ssid: undefined, reason: String(error) };
    } finally {
        wifiScanning.value = false;
    }
};

/** Join a network: a known or open one at once; one that wants a password puts the field up, and is joined again with
 *  what the person types. */
export const joinWifi = async (ssid: string, password?: string): Promise<void> => {
    if (joining.value !== undefined) {
        return;
    }
    joining.value = ssid;
    wifiError.value = undefined;
    try {
        const said = joinSaidOf(await osWifiConnect(ssid, password));
        asking.value = said.kind === `ask` ? { ssid, wrong: said.wrong } : undefined;
        if (said.kind === `failed`) {
            wifiError.value = { ssid, reason: said.reason ?? `` };
        }
    } catch (error) {
        wifiError.value = { ssid, reason: String(error) };
    } finally {
        joining.value = undefined;
    }
    await Promise.all([loadNetwork(), scanWifi()]);
};

/** Put the password field away. */
export const stopAsking = (): void => {
    asking.value = undefined;
};

const wifiChange = async (ssid: string | undefined, change: () => Promise<void>): Promise<void> => {
    if (wifiChanging.value) {
        return;
    }
    wifiChanging.value = true;
    wifiError.value = undefined;
    try {
        await change();
    } catch (error) {
        wifiError.value = { ssid, reason: String(error) };
    } finally {
        wifiChanging.value = false;
    }
    await Promise.all([loadNetwork(), scanWifi()]);
};

/** This computer no longer joins `ssid` by itself, and asks for its password again next time. */
export const forgetWifi = (ssid: string): Promise<void> => wifiChange(ssid, () => osWifiForget(ssid));

export const setWifiRadio = (on: boolean): Promise<void> => wifiChange(undefined, () => osWifiRadio(on));

/* THE SOUND: the speaker's level and the microphone's, each a slider of its own (soundLevel.ts). */

const readSound = (): Promise<void> => readInto(`sound`, osSoundStatus, sound, soundError);
const readInputs = (): Promise<void> => readInto(`microphones`, osSoundInputs, soundInputs, microphoneError);
const speaker = soundLevel({ status: sound, error: soundError, send: osSoundSet, read: readSound });
const microphone = soundLevel({ status: soundInputs, error: microphoneError, send: osSoundSetInput, read: readInputs });

export const { setVolume, setMuted } = speaker;
export const { setVolume: setMicrophoneVolume, setMuted: setMicrophoneMuted } = microphone;

/** Play through another speaker from now on. */
export const pickSoundOutput = async (id: number): Promise<void> => {
    soundError.value = undefined;
    try {
        await osSoundOutput(id);
    } catch (error) {
        soundError.value = String(error);
    }
    await Promise.all([readInto(`sound outputs`, osSoundOutputs, soundOutputs), readSound()]);
};

/** Hear through another microphone from now on. */
export const pickSoundInput = async (id: number): Promise<void> => {
    microphoneError.value = undefined;
    try {
        await osSoundInput(id);
    } catch (error) {
        microphoneError.value = String(error);
    }
    await readInputs();
};

/* THE SCREENS: a new mode or size is on trial until the reader keeps it, and goes back by itself when they cannot. */

/** A change of a screen, as `ic os display set` takes it: a mode it offers, a size, or both. */
export interface DisplayChange {
    mode?: IntenticOsDisplayMode;
    scale?: number;
}

interface Trial {
    readonly output: string;
    readonly mode: IntenticOsDisplayMode | undefined;
    readonly scale: number | undefined;
    readonly timer: ReturnType<typeof setTimeout>;
}

let trial: Trial | undefined;

const hasHalfColours = (output: string | undefined): boolean => displays.value?.outputs.find((each) => each.name === output)?.halfColours === true;

/** Give the reader the whole time to keep a change. */
const startTrial = ({ output, mode, scale, timer }: Readonly<Omit<Trial, `timer`> & Partial<Trial>>): void => {
    clearTimeout(timer);
    trial = { output, mode, scale, timer: setTimeout(() => void undoDisplay(), DISPLAY_TRIAL_MS) };
    displayTrial.value = { output, endsAt: Date.now() + DISPLAY_TRIAL_MS };
};

const applyDisplay = async (output: string, change: Readonly<DisplayChange>): Promise<boolean> => {
    displayChanging.value = output;
    displayError.value = undefined;
    try {
        await osDisplaySet(output, change);
        return true;
    } catch (error) {
        displayError.value = String(error);
        return false;
    } finally {
        displayChanging.value = undefined;
        await readInto(`screens`, osDisplayList, displays, displayError);
    }
};

/** Put the screen back the way it was before the change on trial. */
export const undoDisplay = async (): Promise<void> => {
    const undoing = trial;
    if (undoing === undefined) {
        return;
    }
    clearTimeout(undoing.timer);
    trial = undefined;
    displayTrial.value = undefined;
    const change: DisplayChange = {};
    if (undoing.mode !== undefined) {
        change.mode = undoing.mode;
    }
    if (undoing.scale !== undefined) {
        change.scale = undoing.scale;
    }
    await applyDisplay(undoing.output, change);
};

/** Take the change off trial, as it is. */
const endTrial = (): string | undefined => {
    const output = trial?.output;
    clearTimeout(trial?.timer);
    trial = undefined;
    displayTrial.value = undefined;
    return output;
};

/** Keep the change on trial, which somebody who sees that screen does. */
export const keepDisplay = (): void => {
    const output = endTrial();
    if (output !== undefined) {
        // Where that could not be kept, they are asked about the screen the next time.
        osDisplaySeen(output).catch((error: unknown) => console.warn(`${output} is not noted as seen:`, error));
    }
};

/** Show a screen at another mode, or draw everything bigger or smaller on it: on trial until kept. */
export const setDisplay = async (output: string, change: Readonly<DisplayChange>): Promise<void> => {
    const screen = displays.value?.outputs.find((each) => each.name === output);
    if (screen === undefined || displayChanging.value !== undefined) {
        return;
    }
    // A change made over one still on trial keeps the first one's "before", which is what the reader last said yes to.
    const before = trial?.output === output ? trial : undefined;
    endTrial();
    const changed = await applyDisplay(output, change);
    if (!changed) {
        return;
    }
    const mode = before?.mode ?? (change.mode === undefined ? undefined : (screen.current ?? undefined));
    const scale = before?.scale ?? (change.scale === undefined ? undefined : (screen.scale ?? undefined));
    if (mode === undefined && scale === undefined) {
        return;
    }
    startTrial({ output, mode, scale });
};

/** Where the screens are to stand, the last said, while one before it is still being made so. */
let wanted: readonly IntenticOsDisplaySpot[] | undefined;
let arranging = false;

/** Put the screens where the reader put them on the map. It shows them there at once. */
export const arrangeDisplays = async (spots: readonly IntenticOsDisplaySpot[]): Promise<void> => {
    if (displays.value === undefined) {
        return;
    }
    displays.value = {
        ...displays.value,
        outputs: displays.value.outputs.map((each) => {
            const spot = spots.find((one) => one.output === each.name);
            return spot === undefined || each.place === undefined ? each : { ...each, place: { ...each.place, x: spot.x, y: spot.y } };
        }),
    };
    wanted = spots;
    if (arranging) {
        return;
    }
    arranging = true;
    displayError.value = undefined;
    try {
        while (wanted !== undefined) {
            const now: readonly IntenticOsDisplaySpot[] = wanted;
            wanted = undefined;
            // oxlint-disable-next-line no-await-in-loop -- one after the other: the last said is what stands
            await osDisplayArrange(now);
        }
    } catch (error) {
        wanted = undefined;
        displayError.value = String(error);
    } finally {
        arranging = false;
        await readInto(`screens`, osDisplayList, displays, displayError);
    }
};

/** Show on each screen the number it has on the map. */
export const identifyDisplays = async (): Promise<void> => {
    displayError.value = undefined;
    try {
        await osDisplayIdentify();
    } catch (error) {
        displayError.value = String(error);
    }
};

/* THE KEYBOARD. */

/** Every layout the system knows, once per window: it does not change while the system runs. */
export const loadKeyboardLayouts = async (): Promise<void> => {
    if (keyboardLayouts.value === undefined) {
        await readInto(`keyboard layouts`, osKeyboardLayouts, keyboardLayouts, keyboardError);
    }
};

export const setKeyboard = async (layout: string, variant?: string): Promise<void> => {
    if (keyboardChanging.value) {
        return;
    }
    keyboardChanging.value = true;
    keyboardError.value = undefined;
    try {
        await osKeyboardSet(layout, variant);
    } catch (error) {
        keyboardError.value = String(error);
    } finally {
        keyboardChanging.value = false;
    }
    await readInto(`keyboard`, osKeyboardStatus, keyboard, keyboardError);
};
