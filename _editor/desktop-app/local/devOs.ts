import { sleep } from "@intentic/base/async";
import type { InvokeArgs } from "@tauri-apps/api/core";
import type { IntenticOsGames, IntenticOsGamesChange } from "@intentic/sandbox-contract/schemas/intentic-os-games";
import type { IntenticOsPowerState } from "@intentic/sandbox-contract/schemas/intentic-os-power";
import type { IntenticOsBluetooth, IntenticOsBluetoothDevice } from "@intentic/sandbox-contract/schemas/intentic-os-bluetooth";
import type {
    IntenticOsBarStatus,
    IntenticOsNetworkStatus,
    IntenticOsSoundEffects,
    IntenticOsSoundOutputs,
    IntenticOsSoundStatus,
    IntenticOsWifiList,
} from "@intentic/sandbox-contract/schemas/intentic-os";
import { type Printing, printerVerbs } from "./devPrinters";
import { type Scanning, scannerVerbs } from "./devScanners";
import { type Computer, type UsageGiven, usageVerbs } from "./devUsage";

/* INTENTIC OS'S SCREEN STOOD IN FOR ON A DEV SERVER: what the app says of itself there (src-tauri/src/os.rs `kiosk`), and of
   the machine (shell/status.rs), so the signs and the clock on the strip can be looked at, and the settings under them
   (os_settings.rs) read and changed. A link for the app is dropped here, where a browser would stop at asking what to open
   it with. `?os=wired` is a computer with a cable and no Wi-Fi or Bluetooth, `?os=update` one with an update staged and a battery nearly
   empty, whose shutdown fails. `?recording=Chat,Studio` has those sandboxes hear whoever is at it, and all but the first see
   them. `?sleep=no` is one that cannot sleep. A restart says it began and nothing comes back. `?usage=` is what
   uses it (devUsage.ts), `?printers=` what it prints on (devPrinters.ts), `?scanners=` what it scans with (devScanners.ts). */

const search = new URLSearchParams(location.search);
const asked = search.get(`os`);
const isWired = asked === `wired`;
const isWaiting = asked === `update`;
const power: IntenticOsPowerState = {
    screen: `on`,
    locked: false,
    darkAfterMinutes: 5,
    lid: isWired ? null : `open`,
    whenLidClosed: `rest`,
    onBattery: !isWired,
    canSleep: search.get(`sleep`) !== `no`,
    sleeping: null,
    nextWakeAt: null,
};
/** How a change that takes this computer down ended (os.rs `RunEnd`). */
const stopped = async (verb: `reboot` | `shutdown`, reason?: string): Promise<unknown> => {
    await sleep(2_500);
    const failed = reason !== undefined;
    return {
        verb,
        apply: true,
        outcome: failed ? `failed` : `done`,
        code: failed ? 1 : 0,
        timedOut: false,
        reason: reason ?? null,
        log: null,
        ran: true,
    };
};

const recording: IntenticOsBarStatus[`recording`] = (search.get(`recording`) ?? ``)
    .split(`,`)
    .filter((name) => name !== ``)
    .map((name, at) => ({ slug: name.toLowerCase(), name, microphone: `open`, camera: at === 0 ? null : `open` }));
let sound: IntenticOsSoundStatus = { volume: 40, muted: false, output: `Built-in speakers` };
let outputs: IntenticOsSoundOutputs = {
    outputs: [{ id: 41, name: `Built-in speakers`, default: true }, ...(isWired ? [] : [{ id: 52, name: `Harbor Headphones`, default: false }])],
};
let keepsScreen = false;
let effects: IntenticOsSoundEffects = { fuller: false, even: true, surround: false };
let wifi: IntenticOsWifiList = isWired
    ? { adapter: false, enabled: false, networks: [] }
    : {
          adapter: true,
          enabled: true,
          networks: [
              { ssid: `Harbor`, signal: 80, secured: true, known: true, active: true },
              { ssid: `Harbor Guest`, signal: 72, secured: false, known: true, active: false },
              { ssid: `Lighthouse`, signal: 55, secured: true, known: false, active: false },
              { ssid: `Quay 4`, signal: 31, secured: true, known: false, active: false },
          ],
      };

/* BLUETOOTH, with a keyboard that has a code typed on it and a phone-like device that shows one, both found as one looks. */
const thing = (
    address: string,
    name: string,
    kind: IntenticOsBluetoothDevice[`kind`],
    more: Partial<IntenticOsBluetoothDevice> = {},
): IntenticOsBluetoothDevice => ({
    address: `AC:DE:48:00:11:${address}`,
    name,
    kind,
    paired: false,
    connected: false,
    battery: null,
    ...more,
});
let bluetooth: IntenticOsBluetooth = {
    adapter: !isWired,
    enabled: !isWired,
    devices: isWired
        ? []
        : [
              thing(`22`, `Harbor Headphones`, `headphones`, { paired: true, connected: true, battery: 80 }),
              thing(`24`, `Quay Mouse`, `mouse`, { paired: true }),
              thing(`25`, `Harbor Controller`, `controller`, { paired: true }),
          ],
};
const nearby = [thing(`23`, `Lighthouse Keyboard`, `keyboard`), thing(`26`, `Pier Speaker`, `speaker`)];
let found = 0;
let brightness = 59;
let games: IntenticOsGames = {
    first: `off`,
    relaxSplitLocks: false,
    stopHung: false,
    hdmiAwake: false,
    fastBluetooth: false,
    disableErtm: false,
    fullPower: { available: true, on: false },
    nvidiaBoost: { available: !isWired, on: false },
    screens: [{ name: `eDP-1`, adaptiveSync: { available: true, on: false }, tearing: false }],
    sandbox: null,
};
const change = (address: string | undefined, to: Partial<IntenticOsBluetoothDevice>): null => {
    bluetooth = { ...bluetooth, devices: bluetooth.devices.map((one) => (one.address === address ? { ...one, ...to } : one)) };
    return changed(null);
};
const paired = (address: string | undefined): unknown => {
    change(address, { paired: true, connected: true, battery: 65 });
    return { device: bluetooth.devices.find((one) => one.address === address) };
};

const inUse = () => wifi.networks.find((network) => network.active);
const network = (): IntenticOsNetworkStatus => {
    const { ssid, signal } = inUse() ?? {};
    if (isWired) {
        return { connected: true, kind: `ethernet`, name: null, signal: null };
    }
    return { connected: ssid !== undefined, kind: ssid === undefined ? `none` : `wifi`, name: ssid ?? null, signal: signal ?? null };
};
const status = (): IntenticOsBarStatus => ({
    network: network(),
    sound,
    power: isWired ? { battery: false, percent: null, charging: null } : { battery: true, percent: isWaiting ? 9 : 82, charging: false },
    updateStaged: isWaiting,
    recording,
    bluetooth: bluetooth.adapter ? { enabled: bluetooth.enabled, connected: bluetooth.devices.filter((one) => one.connected) } : null,
    brightness: isWired ? null : brightness,
});
const tell = (): void => void window.dispatchEvent(new CustomEvent(`intentic-os-status`, { detail: status() }));

const changed = <Said>(said: Said): Said => {
    tell();
    return said;
};

// What each command is given; each reads what its own takes.
interface Given extends UsageGiven {
    readonly ssid?: string;
    readonly password?: string | null;
    readonly on?: boolean;
    readonly id?: number;
    readonly volume?: number | null;
    readonly muted?: boolean | null;
    readonly address?: string;
    readonly seen?: number | null;
    readonly percent?: number;
    readonly change?: IntenticOsGamesChange;
    readonly fuller?: boolean | null;
    readonly even?: boolean | null;
    readonly surround?: boolean | null;
}
const join = async ({ ssid, password }: Given): Promise<unknown> => {
    await sleep(900);
    const wanted = wifi.networks.find((one) => one.ssid === ssid);
    if (wanted?.secured === true && !wanted.known && password !== `harbor`) {
        return { outcome: password ? `wrongPassword` : `needsPassword`, reason: null };
    }
    wifi = { ...wifi, networks: wifi.networks.map((one) => ({ ...one, active: one.ssid === ssid, known: one.known || one.ssid === ssid })) };
    return changed({ outcome: `joined`, reason: null });
};

const VERBS: Readonly<Record<string, (given: Given) => unknown>> = {
    os_network_status: network,
    os_wifi_list: async () => {
        await sleep(700);
        return wifi;
    },
    os_wifi_connect: join,
    os_wifi_forget: ({ ssid }) => {
        wifi = { ...wifi, networks: wifi.networks.map((one) => (one.ssid === ssid ? { ...one, active: false, known: false } : one)) };
        return changed(null);
    },
    os_wifi_radio: ({ on = false }) => {
        wifi = { ...wifi, enabled: on, networks: wifi.networks.map((one) => ({ ...one, active: on && one.known && one.ssid === `Harbor` })) };
        return changed(null);
    },
    os_bluetooth_status: () => bluetooth,
    os_bluetooth_switch: ({ on = false }) => {
        bluetooth = { ...bluetooth, enabled: on, devices: bluetooth.devices.map((one) => ({ ...one, connected: on && one.connected })) };
        return changed(null);
    },
    os_bluetooth_look: async ({ seen }) => {
        await sleep(seen === null ? 300 : 1_500);
        const next = nearby[found];
        if (seen !== null && next !== undefined) {
            found += 1;
            bluetooth = { ...bluetooth, devices: [...bluetooth.devices, next] };
        } else if (seen !== null) {
            await sleep(20_000);
        }
        return { turn: (seen ?? 0) + 1, bluetooth, looking: true };
    },
    os_bluetooth_look_end: () => {
        found = 0;
        bluetooth = { ...bluetooth, devices: bluetooth.devices.filter((one) => one.paired) };
        return null;
    },
    os_bluetooth_pair: async ({ address }) => {
        await sleep(900);
        return { ask: address?.endsWith(`23`) ? `type` : `compare`, code: `042917` };
    },
    os_bluetooth_pair_next: async ({ address }) => {
        await sleep(6_000);
        return paired(address);
    },
    os_bluetooth_pair_stop: () => null,
    os_bluetooth_connect: async ({ address }) => {
        await sleep(1_200);
        return change(address, { connected: true });
    },
    os_bluetooth_disconnect: ({ address }) => change(address, { connected: false }),
    os_bluetooth_forget: ({ address }) => {
        bluetooth = { ...bluetooth, devices: bluetooth.devices.filter((one) => one.address !== address) };
        return changed(null);
    },
    os_brightness_status: () => (isWired ? { panel: null, percent: null } : { panel: `eDP-1`, percent: brightness }),
    os_brightness_set: ({ percent = brightness }) => {
        brightness = percent;
        return changed({ panel: `eDP-1`, percent });
    },
    os_games_status: () => games,
    os_games_set: ({ change: { first, fullPower, nvidiaBoost, relaxSplitLocks, stopHung, hdmiAwake, fastBluetooth, disableErtm, screen, adaptiveSync, tearing } = {} }) => {
        games = {
            ...games,
            first: first ?? games.first,
            relaxSplitLocks: relaxSplitLocks ?? games.relaxSplitLocks,
            stopHung: stopHung ?? games.stopHung,
            hdmiAwake: hdmiAwake ?? games.hdmiAwake,
            fastBluetooth: fastBluetooth ?? games.fastBluetooth,
            disableErtm: disableErtm ?? games.disableErtm,
            fullPower: { ...games.fullPower, on: fullPower ?? games.fullPower.on },
            nvidiaBoost: { ...games.nvidiaBoost, on: nvidiaBoost ?? games.nvidiaBoost.on },
            screens: games.screens.map((one) =>
                one.name === screen
                    ? { ...one, adaptiveSync: { ...one.adaptiveSync, on: adaptiveSync ?? one.adaptiveSync.on }, tearing: tearing ?? one.tearing }
                    : one,
            ),
        };
        return games;
    },
    os_sound_status: () => sound,
    os_sound_set: ({ volume, muted }) => {
        sound = { ...sound, volume: volume ?? sound.volume, muted: muted ?? sound.muted };
        return changed(sound);
    },
    os_sound_outputs: () => outputs,
    os_sound_output: ({ id }) => {
        outputs = { outputs: outputs.outputs.map((one) => ({ ...one, default: one.id === id })) };
        sound = { ...sound, output: outputs.outputs.find((one) => one.default)?.name ?? null };
        return changed(null);
    },
    os_sound_effects: () => effects,
    os_sound_set_effects: ({ fuller, even, surround }) => {
        effects = { fuller: fuller ?? effects.fuller, even: even ?? effects.even, surround: surround ?? effects.surround };
        return effects;
    },
    // SAFETY: a developer's own address; anything else than the five fails where it is looked up.
    ...usageVerbs((search.get(`usage`) ?? (isWired ? `server` : `busy`)) as Computer),
    // SAFETY: the same; any other word is the computer with one.
    ...printerVerbs((search.get(`printers`) ?? `one`) as Printing),
    ...scannerVerbs((search.get(`scanners`) ?? `two`) as Scanning),
    os_status: () => null,
    os_power_state: () => power,
    os_lock_status: () => ({ enabled: !isWired, asked: true }),
    os_screen_history: () => keepsScreen,
    os_screen_history_set: ({ on = false }) => {
        keepsScreen = on;
        return null;
    },
    os_power_rest: () => null,
    os_power_sleep: () => sleep(600).then(() => null),
    os_reboot: () => stopped(`reboot`),
    os_shutdown: () => stopped(`shutdown`, isWaiting ? `ic: an update is being written to the disk` : undefined),
    os_update: async () => {
        await sleep(4_000);
        return {
            verb: `update`,
            apply: true,
            outcome: `failed`,
            code: 1,
            timedOut: false,
            reason: `ic: no space left on the disk`,
            log: null,
            ran: true,
        };
    },
};

/** The answer to one of the commands of the system's settings; undefined for any other command. */
export const osVerb = (command: string, args: InvokeArgs | undefined): (() => unknown) | undefined => {
    const verb = VERBS[command];
    // SAFETY: the dev server's own calls, each made by src/osSettings.ts with exactly these fields.
    return verb === undefined ? undefined : () => verb((args ?? {}) as Given);
};

/** `bar`: this page is the bar of that screen, the browser's strip. */
export const installDevOs = (bar: boolean): void => {
    window.__INTENTIC_DESKTOP__ = {
        version: `0.0.0`,
        installId: `dev`,
        update: null,
        osScreen: true,
        osShell: bar,
        frameless: true,
    };
    window.navigation.addEventListener(`navigate`, (event) => {
        if (!event.destination.url.startsWith(`intentic:`)) {
            return;
        }
        event.preventDefault();
        // Told when asked, as the app does.
        if (event.destination.url.includes(`status=hello`)) {
            tell();
        }
    });
};
