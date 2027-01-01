import "@intentic/testing/dom";
import {
    type IntenticOsBarStatus,
    type IntenticOsDisplayList,
    type IntenticOsKeyboardLayouts,
    type IntenticOsKeyboardStatus,
    type IntenticOsNetworkStatus,
    type IntenticOsSoundInputs,
    type IntenticOsSoundOutputs,
    type IntenticOsSoundStatus,
    IntenticOsSoundStatusSchema,
    type IntenticOsWifiList,
} from "@intentic/sandbox-contract/schemas/intentic-os";
import { advanceTimersByTimeAsync, freshImport, waitFor } from "@intentic/testing/bun";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { OsWifiJoin } from "../../osSettings";
import { DISPLAY_TRIAL_MS } from "./displayCard";
import { example, GOLDEN } from "./golden.testing";
import { SOUND_SETTLE_MS } from "./soundCard";

// This computer's settings as a window holds them, against Tauri's own IPC mock; ic's answers are the contract's examples.

const load = () => freshImport<typeof import("./settings")>("./settings", import.meta.url);

let calls: { command: string; args: Record<string, unknown> }[] = [];

/** What ic answers each read with, as the mock app passes it on. */
interface Answers {
    network: IntenticOsNetworkStatus;
    wifi: IntenticOsWifiList;
    sound: IntenticOsSoundStatus;
    outputs: IntenticOsSoundOutputs;
    inputs: IntenticOsSoundInputs;
    displays: IntenticOsDisplayList | null;
    keyboard: IntenticOsKeyboardStatus | null;
    layouts: IntenticOsKeyboardLayouts;
}

const goldenAnswers = (): Answers => ({
    network: example(GOLDEN.networkStatus),
    wifi: example(GOLDEN.wifiList),
    sound: example(GOLDEN.soundStatus),
    outputs: example(GOLDEN.soundOutputs),
    inputs: example(GOLDEN.soundInputs),
    displays: example(GOLDEN.displayList),
    keyboard: example(GOLDEN.keyboardStatus),
    layouts: example(GOLDEN.keyboardLayouts),
});

let answers = goldenAnswers();
let joins: OsWifiJoin[] = [];
/** The commands ic fails, with its words. */
let failing = new Map<string, string>();

const asked = (command: string) => calls.filter((call) => call.command === command);

/** `ic os sound set --json`: the status after the change. */
const soundSet = (sent: Record<string, unknown>): IntenticOsSoundStatus => {
    // What the change names (a null is what it leaves alone) over what was, read back as ic's own answer.
    const named = Object.fromEntries(Object.entries(sent).filter(([, value]) => value !== null));
    answers.sound = IntenticOsSoundStatusSchema.parse({ ...answers.sound, ...named });
    return answers.sound;
};

const answer = (command: string, sent: Record<string, unknown>): object | null => {
    switch (command) {
        case `os_network_status`:
            return answers.network;
        case `os_wifi_list`:
            return answers.wifi;
        case `os_wifi_connect`:
            return joins.shift() ?? { outcome: `joined`, reason: null };
        case `os_sound_status`:
            return answers.sound;
        case `os_sound_set`:
            return soundSet(sent);
        case `os_sound_outputs`:
            return answers.outputs;
        case `os_sound_inputs`:
            return answers.inputs;
        case `os_display_list`:
            return answers.displays;
        case `os_keyboard_status`:
            return answers.keyboard;
        case `os_keyboard_layouts`:
            return answers.layouts;
        default:
            return null;
    }
};

beforeEach(() => {
    calls = [];
    answers = goldenAnswers();
    joins = [];
    failing = new Map();
    mockIPC((command, args) => {
        // SAFETY: every command this store invokes passes a plain object of named arguments, or none.
        const sent = (args ?? {}) as Record<string, unknown>;
        calls.push({ command, args: sent });
        const failure = failing.get(command);
        if (failure !== undefined) {
            throw new Error(failure);
        }
        return answer(command, sent);
    });
});
afterEach(() => {
    clearMocks();
    jest.useRealTimers();
});

/** Every setting, as the window reads them all once as it comes up. */
const readAll = (settings: Awaited<ReturnType<typeof load>>) =>
    Promise.all([settings.loadNetwork(), settings.loadSound(), settings.loadMicrophone(), settings.loadDisplays(), settings.loadKeyboard()]);

it(`keeps what a section showed through a read that failed, and says which ones ic has nothing for`, async () => {
    const settings = await load();
    // allow(test-dynamic-import): the fresh settings' own copy, loaded with them, so nothing is loaded here
    const { absent } = await import("./reading");
    await readAll(settings);
    expect(settings.keyboard.value?.layout).toBe(`de`);
    failing.set(`os_network_status`, `ic os network status did not answer within 20s`);
    await readAll(settings);
    expect([settings.network.value?.name, absent.has(`network`)]).toEqual([`Home Fiber`, false]);

    // The server edition: no screen, no keyboard; ic says so, which is not the same as not having answered.
    failing.clear();
    answers = { ...goldenAnswers(), displays: null, keyboard: null };
    await readAll(settings);
    expect([settings.displays.value, settings.keyboard.value]).toEqual([undefined, undefined]);
    expect([absent.has(`screens`), absent.has(`keyboard`), absent.has(`network`)]).toEqual([true, true, false]);
});

it(`joins a network, asking for its password when it wants one and again after a wrong one`, async () => {
    const settings = await load();
    joins = [
        { outcome: `needsPassword`, reason: null },
        { outcome: `wrongPassword`, reason: null },
        { outcome: `joined`, reason: null },
    ];
    await settings.joinWifi(`Office`);
    expect(asked(`os_wifi_connect`).at(-1)?.args).toEqual({ ssid: `Office`, password: null });
    expect(settings.asking.value).toEqual({ ssid: `Office`, wrong: false });

    await settings.joinWifi(`Office`, `hunter2`);
    expect(asked(`os_wifi_connect`).at(-1)?.args).toEqual({ ssid: `Office`, password: `hunter2` });
    expect(settings.asking.value).toEqual({ ssid: `Office`, wrong: true });

    await settings.joinWifi(`Office`, `hunter22`);
    expect(settings.asking.value).toBeUndefined();
    expect(settings.joining.value).toBeUndefined();
    // Then the network and the networks in reach again, which say which is in use now.
    expect(asked(`os_network_status`)).toHaveLength(3);
    expect(asked(`os_wifi_list`)).toHaveLength(3);
});

it(`says why a network could not be joined, forgotten, or Wi-Fi turned off`, async () => {
    const settings = await load();
    joins = [{ outcome: `failed`, reason: `no network called Office in reach` }];
    await settings.joinWifi(`Office`);
    expect(settings.wifiError.value).toEqual({ ssid: `Office`, reason: `no network called Office in reach` });

    await settings.forgetWifi(`Office`);
    expect(asked(`os_wifi_forget`)[0]?.args).toEqual({ ssid: `Office` });
    expect(settings.wifiError.value).toBeUndefined();

    failing.set(`os_wifi_radio`, `the radio did not answer`);
    await settings.setWifiRadio(false);
    expect(asked(`os_wifi_radio`)[0]?.args).toEqual({ on: false });
    expect(settings.wifiError.value?.ssid).toBeUndefined();
    expect(settings.wifiError.value?.reason).toContain(`the radio did not answer`);
    expect(settings.wifiChanging.value).toBe(false);
});

it(`sends a slider's volume once it rests, turns the sound back on with it, and shows it meanwhile`, async () => {
    jest.useFakeTimers();
    const settings = await load();
    answers.sound = { ...example(GOLDEN.soundStatus), muted: true };
    await readAll(settings);
    expect(settings.sound.value?.muted).toBe(true);

    settings.setVolume(52);
    settings.setVolume(61.4);
    expect(settings.sound.value).toEqual({ volume: 61, muted: false, output: `Built-in Audio Analog Stereo` });
    // A read while the change is on its way does not put the old volume back.
    await readAll(settings);
    expect(settings.sound.value?.volume).toBe(61);
    expect(asked(`os_sound_set`)).toHaveLength(0);
    const reads = asked(`os_sound_status`).length;

    await advanceTimersByTimeAsync(SOUND_SETTLE_MS);
    await waitFor(() => expect(asked(`os_sound_set`)).toHaveLength(1));
    expect(asked(`os_sound_set`)[0]?.args).toEqual({ volume: 61, muted: false });
    await waitFor(() => expect(settings.sound.value).toEqual({ volume: 61, muted: false, output: `Built-in Audio Analog Stereo` }));
    // ic's answer to the change is the status after it: nothing is read again.
    expect(asked(`os_sound_status`)).toHaveLength(reads);

    // Muting waits for nothing.
    settings.setMuted(true);
    await advanceTimersByTimeAsync(1);
    await waitFor(() => expect(asked(`os_sound_set`)).toHaveLength(2));
    expect(asked(`os_sound_set`)[1]?.args).toEqual({ volume: null, muted: true });
});

it(`gives the whole time to keep a mode from when its picture came through, with half the colours`, async () => {
    jest.useFakeTimers();
    const settings = await load();
    const [, turnedDown, halfColours] = GOLDEN.displayList;
    answers.displays = turnedDown ?? null;
    await readAll(settings);
    await settings.setDisplay(`HDMI-A-1`, { mode: { width: 3840, height: 2160, refresh: 60 } });
    await advanceTimersByTimeAsync(DISPLAY_TRIAL_MS - 1000);
    answers.displays = halfColours ?? null;
    await settings.loadDisplays();
    // Another read of the same is no news.
    await advanceTimersByTimeAsync(DISPLAY_TRIAL_MS - 1000);
    await settings.loadDisplays();
    expect(settings.displayTrial.value?.output).toBe(`HDMI-A-1`);
    expect(asked(`os_display_set`)).toHaveLength(1);
    await advanceTimersByTimeAsync(1000);
    await waitFor(() =>
        expect(asked(`os_display_set`).at(-1)?.args).toEqual({ output: `HDMI-A-1`, mode: { width: 3840, height: 2160, refresh: 30 }, scale: null }),
    );
});

it(`paints a bar panel from the bar's own reading at once, never over a sound change on its way`, async () => {
    jest.useFakeTimers();
    const settings = await load();
    const reading = {
        network: { connected: true, kind: `ethernet`, name: `Wired connection 1`, signal: null },
        bluetooth: null,
        sound: { volume: 25, muted: false, output: `Speakers` },
        brightness: null,
        power: null,
        updateStaged: false,
        recording: [],
    } satisfies IntenticOsBarStatus;
    settings.takeBarReading(reading);
    expect(settings.network.value?.kind).toBe(`ethernet`);
    expect(settings.sound.value?.volume).toBe(25);

    // A part the bar could not read leaves what was known.
    settings.takeBarReading({ ...reading, network: null, sound: null });
    expect(settings.network.value?.kind).toBe(`ethernet`);

    settings.setVolume(70);
    settings.takeBarReading(reading);
    expect(settings.sound.value?.volume).toBe(70);
    await advanceTimersByTimeAsync(SOUND_SETTLE_MS);
    await waitFor(() => expect(asked(`os_sound_set`)).toHaveLength(1));
});

it(`keeps a screen's new mode only at the reader's word, and puts it back by itself when nobody says so`, async () => {
    jest.useFakeTimers();
    const settings = await load();
    await readAll(settings);
    const fullHd = { width: 1920, height: 1080, refresh: 60 };
    const native = { width: 3840, height: 2160, refresh: 60 };

    await settings.setDisplay(`DP-2`, { mode: fullHd });
    expect(asked(`os_display_set`)[0]?.args).toEqual({ output: `DP-2`, mode: fullHd, scale: null });
    expect(settings.displayTrial.value?.output).toBe(`DP-2`);
    settings.keepDisplay();
    expect(settings.displayTrial.value).toBeUndefined();
    // Whoever says yes to it sees a picture on it, and is not asked about that (shell/new_screen.rs).
    expect(asked(`os_display_seen`).map((call) => call.args)).toEqual([{ output: `DP-2` }]);
    await advanceTimersByTimeAsync(DISPLAY_TRIAL_MS);
    expect(asked(`os_display_set`)).toHaveLength(1);

    // Bigger text, on trial, put back by a press.
    await settings.setDisplay(`eDP-1`, { scale: 2 });
    await settings.undoDisplay();
    expect(asked(`os_display_set`).at(-1)?.args).toEqual({ output: `eDP-1`, mode: null, scale: 1.5 });
    expect(settings.displayTrial.value).toBeUndefined();
    expect(asked(`os_display_seen`)).toHaveLength(1);

    // Nobody answers: it goes back by itself, to what the reader last said yes to.
    await settings.setDisplay(`DP-2`, { mode: fullHd });
    await settings.setDisplay(`DP-2`, { mode: { width: 2560, height: 1440, refresh: 59.951 } });
    await advanceTimersByTimeAsync(DISPLAY_TRIAL_MS);
    await waitFor(() => expect(asked(`os_display_set`).at(-1)?.args).toEqual({ output: `DP-2`, mode: native, scale: null }));
    expect(settings.displayTrial.value).toBeUndefined();

    // A change ic refused is nothing to keep.
    failing.set(`os_display_set`, `the screen does not offer that mode`);
    await settings.setDisplay(`DP-2`, { mode: fullHd });
    expect(settings.displayTrial.value).toBeUndefined();
    expect(settings.displayError.value).toContain(`does not offer that mode`);
});

it(`puts the screens where the map has them at once, and the last place said is the one that stands`, async () => {
    const settings = await load();
    await readAll(settings);
    const at = (x: number) => [{ output: `eDP-1`, x, y: 0 }];
    const placeOf = () => settings.displays.value?.outputs.find((each) => each.name === `eDP-1`)?.place?.x;

    const first = settings.arrangeDisplays(at(1920));
    expect(placeOf()).toBe(1920);
    // Two more before the first is done: only the last of them is made so. A look at the screens in between shows the map
    // what it has.
    const more = [settings.arrangeDisplays(at(100)), settings.arrangeDisplays(at(-1504))];
    await settings.loadDisplays();
    expect(placeOf()).toBe(-1504);
    await Promise.all([first, ...more]);
    expect(asked(`os_display_arrange`).map((call) => call.args)).toEqual([{ spots: at(1920) }, { spots: at(-1504) }]);

    // Refused, it is said, and the map shows how they stand.
    failing.set(`os_display_arrange`, `There is one screen in use`);
    await settings.arrangeDisplays(at(700));
    expect(settings.displayError.value).toContain(`one screen in use`);
    expect(placeOf()).toBe(-1504);
});
