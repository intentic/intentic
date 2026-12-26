import { sleep } from "@intentic/base/async";
import type { InvokeArgs } from "@tauri-apps/api/core";
import type {
    IntenticOsBarStatus,
    IntenticOsNetworkStatus,
    IntenticOsSoundOutputs,
    IntenticOsSoundStatus,
    IntenticOsWifiList,
} from "@intentic/sandbox-contract/schemas/intentic-os";

/* INTENTIC OS'S SCREEN STOOD IN FOR ON A DEV SERVER: what the app says of itself there (src-tauri/src/os.rs `kiosk`), and of
   the machine (shell/status.rs), so the signs and the clock on the strip can be looked at, and the settings under them
   (os_settings.rs) read and changed. A link for the app is dropped here, where a browser would stop at asking what to open
   it with. `?os=wired` is a computer with a cable and no Wi-Fi, `?os=update` one with an update staged and a battery nearly
   empty. */

const asked = new URLSearchParams(location.search).get(`os`);
const isWired = asked === `wired`;
const isWaiting = asked === `update`;

let sound: IntenticOsSoundStatus = { volume: 40, muted: false, output: `Built-in speakers` };
let outputs: IntenticOsSoundOutputs = {
    outputs: [
        { id: 41, name: `Built-in speakers`, default: true },
        ...(isWired ? [] : [{ id: 52, name: `Harbor Headphones`, default: false }]),
    ],
};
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
});
const tell = (): void => void window.dispatchEvent(new CustomEvent(`intentic-os-status`, { detail: status() }));

const changed = <Said>(said: Said): Said => {
    tell();
    return said;
};

// What each command is given; each reads what its own takes.
interface Given {
    readonly ssid?: string;
    readonly password?: string | null;
    readonly on?: boolean;
    readonly id?: number;
    readonly volume?: number | null;
    readonly muted?: boolean | null;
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
    os_status: () => null,
    os_update: async () => {
        await sleep(4_000);
        return { verb: `update`, apply: true, outcome: `failed`, code: 1, timedOut: false, reason: `ic: no space left on the disk`, log: null, ran: true };
    },
};

/** The answer to one of the commands of the system's settings; undefined for any other command. */
export const osVerb = (command: string, args: InvokeArgs | undefined): (() => unknown) | undefined => {
    const verb = VERBS[command];
    // SAFETY: the dev server's own calls, each made by src/osSettings.ts with exactly these fields.
    return verb === undefined ? undefined : () => verb((args ?? {}) as Given);
};

/** `computer` is asked for This computer. */
export const installDevOs = (computer: () => void): void => {
    window.__INTENTIC_DESKTOP__ = { version: `0.0.0`, installId: `dev`, update: null, osScreen: true, osShell: true, osSettings: true, frameless: true };
    window.navigation.addEventListener(`navigate`, (event) => {
        if (!event.destination.url.startsWith(`intentic:`)) {
            return;
        }
        event.preventDefault();
        // Told when asked, as the app does.
        if (event.destination.url.includes(`status=hello`)) {
            tell();
        }
        if (event.destination.url.includes(`open=device`)) {
            computer();
        }
    });
};
