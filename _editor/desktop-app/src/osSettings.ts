import type {
    IntenticOsDisplayList,
    IntenticOsDisplayMode,
    IntenticOsDisplaySpot,
    IntenticOsDrive,
    IntenticOsDriveFiles,
    IntenticOsDriveImport,
    IntenticOsKeyboardLayouts,
    IntenticOsKeyboardStatus,
    IntenticOsNetworkStatus,
    IntenticOsScreenStatus,
    IntenticOsSoundEffects,
    IntenticOsSoundEffectsChange,
    IntenticOsSoundInputs,
    IntenticOsSoundOutputs,
    IntenticOsSoundStatus,
    IntenticOsWifiList,
} from "@intentic/sandbox-contract/schemas/intentic-os";
import type { IntenticOsBluetooth, IntenticOsBluetoothPairing } from "@intentic/sandbox-contract/schemas/intentic-os-bluetooth";
import type { IntenticOsBrightness } from "@intentic/sandbox-contract/schemas/intentic-os-brightness";
import type { IntenticOsClockStatus, IntenticOsTimeZones } from "@intentic/sandbox-contract/schemas/intentic-os-clock";
import type { IntenticOsGames, IntenticOsGamesChange } from "@intentic/sandbox-contract/schemas/intentic-os-games";
import type { IntenticOsLidClosed, IntenticOsLockStatus, IntenticOsPowerState } from "@intentic/sandbox-contract/schemas/intentic-os-power";
import type {
    IntenticOsPointerChange,
    IntenticOsPointerDevice,
    IntenticOsPointerStatus,
} from "@intentic/sandbox-contract/schemas/intentic-os-pointer";
import type {
    IntenticOsNearbyPrinters,
    IntenticOsPrinted,
    IntenticOsPrinters,
    IntenticOsPrintOptions,
} from "@intentic/sandbox-contract/schemas/intentic-os-printers";
import type {
    IntenticOsNearbyScanner,
    IntenticOsScanner,
    IntenticOsScanOptions,
    IntenticOsScanProblem,
} from "@intentic/sandbox-contract/schemas/intentic-os-scanners";
import type { IntenticOsTelemetry, IntenticOsUsage } from "@intentic/sandbox-contract/schemas/intentic-os-usage";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/* INTENTIC OS'S OWN SETTINGS: the screen lock (src-tauri/src/shell/lock.rs) and the network, Bluetooth, printers, scanners, sound, screens, keyboard,
   pointer, power, clock, usage, games and drives (src-tauri/src/os_settings.rs), each a Tauri command running `ic os … --json`. The app gives
   them to System settings (systemSettings/) and the few a bar panel changes to that, never to a page. Beside desktop.ts rather than in it, which holds the app's other commands and is past the size a reader takes
   in at once. */

/** A page of the app's own that System settings lead to and close over (src-tauri/src/windows/system_settings.rs `led_to`). */
export const systemSettingsLeads = (to: `repair` | `new-sandbox` | `terminal`): Promise<void> => invoke(`system_settings_leads`, { to });

/** Whether this PC's own terminal, outside every sandbox, is on (src-tauri/src/terminals.rs); off, those open end. */
export const ownTerminal = (): Promise<boolean> => invoke(`own_terminal`);
export const ownTerminalSet = (on: boolean): Promise<void> => invoke(`own_terminal_set`, { on });

export type OsLockStatus = IntenticOsLockStatus;

export const osLockStatus = (): Promise<OsLockStatus | null> => invoke(`os_lock_status`);
/** The PIN is sent to ic on standard input, never on its command line. */
export const osLockSetPin = (pin: string): Promise<OsLockStatus> => invoke(`os_lock_set_pin`, { pin });
export const osLockOff = (): Promise<OsLockStatus> => invoke(`os_lock_off`);
/** Goes without a PIN, and is asked for one no more. */
export const osLockSkip = (): Promise<OsLockStatus> => invoke(`os_lock_skip`);

/** Which sandboxes may show windows on this screen (src-tauri/src/shell/screen.rs), every one unless denied: for each, whether
 * it may draw, whether its windows work like the owner's own apps (`trusted`), whether
 * it has this computer's game controllers or virtual machines (`controllers`, `kvm`), and
 * whether it has a live socket to draw through right now (running, allowed, and the screen service up). */
export type OsScreenStatus = IntenticOsScreenStatus;

/** null where there is no screen to show windows on: not Intentic OS, or its server edition. */
export const osScreenStatus = (): Promise<OsScreenStatus | null> => invoke(`os_screen_status`);
/** `trusted` only with `allowed`: the sandbox's windows then work like the owner's own apps. The person pressing it is
 *  the owner; nothing else reaches this command (capabilities/system-settings.json). */
export const osScreenAllow = (slug: string, allowed: boolean, trusted = false): Promise<OsScreenStatus | null> =>
    invoke(`os_screen_allow`, { slug, allowed, trusted: allowed && trusted });
/** A device of this computer the owner hands one sandbox: its game controllers, or its hardware virtualization to run
 *  whole virtual machines. */
export type OsScreenDevice = `controllers` | `kvm` | `microphone` | `camera`;
/** Grant one sandbox `power` or withdraw it (`ic os devices allow|deny`), then the screen's status after, whose rows carry
 *  both grants. It reaches the sandbox when its container is next created. Only the owner's card calls it. */
export const osScreenDevice = (slug: string, power: OsScreenDevice, on: boolean): Promise<OsScreenStatus | null> =>
    invoke(`os_screen_device`, { slug, power, on });
/* WHAT EACH SECTION SHOWS AND CHANGES. Each read is null where ic says this is not Intentic OS, and the screen's, the
   keyboard's and the pointer's on an edition with no screen: the section hides. Each change rejects with ic's words when
   it was not made. */

/** How joining a Wi-Fi network went: `needsPassword` asks the person for one, `wrongPassword` for it again. */
export interface OsWifiJoin {
    readonly outcome: `joined` | `needsPassword` | `wrongPassword` | `failed` | `notOs`;
    readonly reason: string | null;
}

export const osNetworkStatus = async (): Promise<IntenticOsNetworkStatus | null> =>
    (await invoke<IntenticOsNetworkStatus | null>(`os_network_status`)) ?? null;
/** Rescans first: a few seconds. */
export const osWifiList = async (): Promise<IntenticOsWifiList | null> => (await invoke<IntenticOsWifiList | null>(`os_wifi_list`)) ?? null;
// The password reaches ic on its stdin, never its command line.
export const osWifiConnect = (ssid: string, password?: string): Promise<OsWifiJoin> =>
    invoke(`os_wifi_connect`, { ssid, password: password ?? null });
export const osWifiForget = (ssid: string): Promise<void> => invoke(`os_wifi_forget`, { ssid });
export const osWifiRadio = (on: boolean): Promise<void> => invoke(`os_wifi_radio`, { on });

export const osBluetoothStatus = async (): Promise<IntenticOsBluetooth | null> =>
    (await invoke<IntenticOsBluetooth | null>(`os_bluetooth_status`)) ?? null;
export const osBluetoothSwitch = (on: boolean): Promise<void> => invoke(`os_bluetooth_switch`, { on });
/** What is near, and which list this is; `looking` is false once it has been looked for as long as it is. */
export interface OsBluetoothNear {
    readonly turn: number;
    readonly bluetooth: IntenticOsBluetooth | null;
    readonly looking: boolean;
}
/** The first ask (`null`) starts the looking; each later one is answered when the list is not the one of turn `seen`, some
 *  twenty seconds later at most. It ends when nobody asks any more. */
export const osBluetoothLook = (seen: number | null): Promise<OsBluetoothNear> => invoke(`os_bluetooth_look`, { seen });
export const osBluetoothLookEnd = (): Promise<void> => invoke(`os_bluetooth_look_end`);
/** The first turn of a pairing: what the person has to do, or the device at once. Rejects when it did not pair. */
export const osBluetoothPair = (address: string): Promise<IntenticOsBluetoothPairing> => invoke(`os_bluetooth_pair`, { address });
/** The next turn; `same` answers a comparison. */
export const osBluetoothPairNext = (address: string, same: boolean | null): Promise<IntenticOsBluetoothPairing> =>
    invoke(`os_bluetooth_pair_next`, { address, same });
export const osBluetoothPairStop = (): Promise<void> => invoke(`os_bluetooth_pair_stop`);
export const osBluetoothConnect = (address: string): Promise<void> => invoke(`os_bluetooth_connect`, { address });
export const osBluetoothDisconnect = (address: string): Promise<void> => invoke(`os_bluetooth_disconnect`, { address });
export const osBluetoothForget = (address: string): Promise<void> => invoke(`os_bluetooth_forget`, { address });

export const osPrintersStatus = async (): Promise<IntenticOsPrinters | null> =>
    (await invoke<IntenticOsPrinters | null>(`os_printers_status`)) ?? null;
/** Answered after `seconds` (1 to 60) with what is on the network and plugged in. */
export const osPrintersLook = (seconds: number): Promise<IntenticOsNearbyPrinters> => invoke(`os_printers_look`, { seconds });
/** For a printer or a scanner that wants them: the app hands the password to ic on its standard input. */
export interface OsLogin {
    readonly user: string;
    readonly password: string;
}
/** `address` is one from a look, or a host or an IP address. Whether the printer let it in: not one that wants a name and a
 *  password, or refused these. */
export const osPrintersAdd = (address: string, login?: OsLogin): Promise<boolean> => invoke(`os_printers_add`, { address, login: login ?? null });
export const osPrintersSignIn = (id: string, login: OsLogin): Promise<boolean> => invoke(`os_printers_sign_in`, { id, login });
export const osPrintersRemove = (id: string): Promise<void> => invoke(`os_printers_remove`, { id });
export const osPrintersPrefer = (id: string): Promise<void> => invoke(`os_printers_prefer`, { id });
export const osPrintersCancel = (job: number): Promise<void> => invoke(`os_printers_cancel`, { job });
/** `page` is a PNG in base64: the app prints pictures a page drew, never a file it names. */
export const osPrintersTestPage = (page: string, options: IntenticOsPrintOptions): Promise<IntenticOsPrinted> =>
    invoke(`os_printers_test_page`, { page, options });

/** What is near: `turn` is which list this is, for the next ask; `looking` ends after some minutes. */
export interface OsNearbyScanners {
    readonly turn: number;
    readonly scanners: readonly IntenticOsNearbyScanner[] | null;
    readonly looking: boolean;
}
export const osScannersLook = (seen: number | null): Promise<OsNearbyScanners> => invoke(`os_scanners_look`, { seen });
export const osScannersLookEnd = (): Promise<void> => invoke(`os_scanners_look_end`);
/** What one can do; null where it wants a name and a password, or refused these. */
export const osScannersShow = async (address: string, login?: OsLogin): Promise<IntenticOsScanner | null> =>
    (await invoke<IntenticOsScanner | null>(`os_scanners_show`, { address, login: login ?? null })) ?? null;

/** A page that was scanned and is in no file yet, `width` by `height` dots. */
export interface OsScannedPage {
    readonly id: number;
    readonly width: number;
    readonly height: number;
    readonly dpi: number;
}
/** The scanned pages (os_settings/scanners.rs), which the app keeps until they are saved or thrown away. */
export interface OsScanTable {
    readonly pages: readonly OsScannedPage[];
    readonly scanning: boolean;
    /** What they were saved as; a scan after that is the first page of something else. */
    readonly saved: readonly string[];
}
/** What ended a scan, if anything did; `reason` is ic's own words where the problem has no name. */
export interface OsScanEnd {
    readonly problem: IntenticOsScanProblem | null;
    readonly reason: string | null;
}
export const osScannersTable = (): Promise<OsScanTable> => invoke(`os_scanners_table`);
/** As long as the scan takes; its pages are on the table as they come. */
export const osScannersScan = (address: string, options: IntenticOsScanOptions, login?: OsLogin): Promise<OsScanEnd> =>
    invoke(`os_scanners_scan`, { address, options, login: login ?? null });
export const osScannersStop = (): Promise<void> => invoke(`os_scanners_stop`);
/** A page's picture: a JPEG, as large as it came. */
export const osScannersPage = (id: number): Promise<ArrayBuffer> => invoke(`os_scanners_page`, { id });
/** One page, or every one without an `id`. */
export const osScannersThrow = (id?: number): Promise<void> => invoke(`os_scanners_throw`, { id: id ?? null });
export const osScannersSave = (name: string, kind: `pdf` | `pictures`): Promise<void> => invoke(`os_scanners_save`, { name, kind });
export const osScannersOpen = (): Promise<void> => invoke(`os_scanners_open`);
export const onOsScanned = (handler: (table: OsScanTable) => void): Promise<UnlistenFn> =>
    listen<OsScanTable>(`desktop://os-scanned`, (event) => handler(event.payload));

export const osSoundStatus = async (): Promise<IntenticOsSoundStatus | null> =>
    (await invoke<IntenticOsSoundStatus | null>(`os_sound_status`)) ?? null;
/** The status after the change, or null where ic printed none the app could read. */
export const osSoundSet = async (change: { readonly volume?: number; readonly muted?: boolean }): Promise<IntenticOsSoundStatus | null> =>
    (await invoke<IntenticOsSoundStatus | null>(`os_sound_set`, { volume: change.volume ?? null, muted: change.muted ?? null })) ?? null;
export const osSoundOutputs = async (): Promise<IntenticOsSoundOutputs | null> =>
    (await invoke<IntenticOsSoundOutputs | null>(`os_sound_outputs`)) ?? null;
export const osSoundOutput = (id: number): Promise<void> => invoke(`os_sound_output`, { id });
/** The microphones, and how loud the one in use hears. */
export const osSoundInputs = async (): Promise<IntenticOsSoundInputs | null> =>
    (await invoke<IntenticOsSoundInputs | null>(`os_sound_inputs`)) ?? null;
export const osSoundInput = (id: number): Promise<void> => invoke(`os_sound_input`, { id });
/** The microphones after the change, or null where ic printed none the app could read. */
export const osSoundSetInput = async (change: { readonly volume?: number; readonly muted?: boolean }): Promise<IntenticOsSoundInputs | null> =>
    (await invoke<IntenticOsSoundInputs | null>(`os_sound_set_input`, { volume: change.volume ?? null, muted: change.muted ?? null })) ?? null;
/** What is done to the sound before it plays; null off Intentic OS. */
export const osSoundEffects = async (): Promise<IntenticOsSoundEffects | null> =>
    (await invoke<IntenticOsSoundEffects | null>(`os_sound_effects`)) ?? null;
/** Answers with all of them after, as `osSoundSet` does with the sound. */
export const osSoundSetEffects = async (change: IntenticOsSoundEffectsChange): Promise<IntenticOsSoundEffects | null> =>
    (await invoke<IntenticOsSoundEffects | null>(`os_sound_set_effects`, {
        fuller: change.fuller ?? null,
        even: change.even ?? null,
        surround: change.surround ?? null,
    })) ?? null;
export const osDisplayList = async (): Promise<IntenticOsDisplayList | null> =>
    (await invoke<IntenticOsDisplayList | null>(`os_display_list`)) ?? null;
export const osDisplaySet = (output: string, change: { readonly mode?: IntenticOsDisplayMode; readonly scale?: number }): Promise<void> =>
    invoke(`os_display_set`, { output, mode: change.mode ?? null, scale: change.scale ?? null });
/** Where the screens stand beside each other: each one's top left corner, in points. */
export const osDisplayArrange = (spots: readonly IntenticOsDisplaySpot[]): Promise<void> => invoke(`os_display_arrange`, { spots });
/** Each screen shows its number for a moment: its place in the list, from 1. */
export const osDisplayIdentify = (): Promise<void> => invoke(`os_display_identify`);
/** Somebody sees a picture on it, so nobody is asked about it (shell/new_screen.rs). */
export const osDisplaySeen = (output: string): Promise<void> => invoke(`os_display_seen`, { output });
/** The built-in screen's; both null on a computer without one. */
export const osBrightnessStatus = async (): Promise<IntenticOsBrightness | null> =>
    (await invoke<IntenticOsBrightness | null>(`os_brightness_status`)) ?? null;
export const osBrightnessSet = async (percent: number): Promise<IntenticOsBrightness | null> =>
    (await invoke<IntenticOsBrightness | null>(`os_brightness_set`, { percent })) ?? null;
/** What a game in front gets. */
export const osGamesStatus = async (): Promise<IntenticOsGames | null> => (await invoke<IntenticOsGames | null>(`os_games_status`)) ?? null;
/** All of it after the change, or null where ic printed none the app could read. */
export const osGamesSet = async (change: IntenticOsGamesChange): Promise<IntenticOsGames | null> =>
    (await invoke<IntenticOsGames | null>(`os_games_set`, { change })) ?? null;
export const osKeyboardStatus = async (): Promise<IntenticOsKeyboardStatus | null> =>
    (await invoke<IntenticOsKeyboardStatus | null>(`os_keyboard_status`)) ?? null;
/** Every layout the system knows, about 40 KB: read when the picker first opens. */
export const osKeyboardLayouts = async (): Promise<IntenticOsKeyboardLayouts | null> =>
    (await invoke<IntenticOsKeyboardLayouts | null>(`os_keyboard_layouts`)) ?? null;
export const osKeyboardSet = (layout: string, variant?: string): Promise<void> => invoke(`os_keyboard_set`, { layout, variant: variant ?? null });
/** The touchpad and the mouse, each null while none is plugged in. */
export const osPointerStatus = async (): Promise<IntenticOsPointerStatus | null> =>
    (await invoke<IntenticOsPointerStatus | null>(`os_pointer_status`)) ?? null;
export const osPointerVisibility = async (on: boolean): Promise<IntenticOsPointerStatus | null> =>
    (await invoke<IntenticOsPointerStatus | null>(`os_pointer_visibility`, { on })) ?? null;
/** Both after the change, or null where ic printed none the app could read. */
export const osPointerSet = async (device: IntenticOsPointerDevice, change: IntenticOsPointerChange): Promise<IntenticOsPointerStatus | null> =>
    (await invoke<IntenticOsPointerStatus | null>(`os_pointer_set`, {
        device,
        tap: change.tap ?? null,
        naturalScroll: change.naturalScroll ?? null,
        speed: change.speed ?? null,
        acceleration: change.acceleration ?? null,
    })) ?? null;
/** When the screen goes dark, what the lid does, and the machine's sleep. */
export const osPowerState = async (): Promise<IntenticOsPowerState | null> => (await invoke<IntenticOsPowerState | null>(`os_power_state`)) ?? null;
/** The state after the change, or null where ic printed none the app could read. `null` minutes is never. */
export const osPowerSet = async (change: {
    readonly darkAfterMinutes?: number | null;
    readonly whenLidClosed?: IntenticOsLidClosed;
}): Promise<IntenticOsPowerState | null> =>
    (await invoke<IntenticOsPowerState | null>(`os_power_set`, {
        darkAfter: change.darkAfterMinutes === undefined ? null : (change.darkAfterMinutes ?? 0),
        lidClosed: change.whenLidClosed ?? null,
    })) ?? null;
/** The screen dark, locked first where it has a PIN; everything else goes on. */
export const osPowerRest = (): Promise<void> => invoke(`os_power_rest`);
/** The hardware asleep, and every sandbox with it. */
export const osPowerSleep = (): Promise<void> => invoke(`os_power_sleep`);
export const osClockStatus = async (): Promise<IntenticOsClockStatus | null> =>
    (await invoke<IntenticOsClockStatus | null>(`os_clock_status`)) ?? null;
/** Every zone the system knows, some six hundred: read when the section first opens. */
export const osTimeZones = async (): Promise<IntenticOsTimeZones | null> => (await invoke<IntenticOsTimeZones | null>(`os_time_zones`)) ?? null;
export const osTimeZoneSet = (zone: string): Promise<void> => invoke(`os_time_zone_set`, { zone });

/** What uses this computer from `since` until now, in `steps` equal steps, with the sandboxes' names. Null where this is not
 *  Intentic OS. */
export const osTelemetryShow = async (since: number, steps: number): Promise<IntenticOsUsage | null> =>
    (await invoke<IntenticOsUsage | null>(`os_telemetry_show`, { since, steps })) ?? null;
/** `off` deletes what was kept. */
export const osTelemetrySet = (telemetry: IntenticOsTelemetry): Promise<void> => invoke(`os_telemetry_set`, { telemetry });
/** One closer look the system took, as the text it wrote. */
export const osTelemetryCapture = (at: number): Promise<string> => invoke(`os_telemetry_capture`, { at });

/** Whether the last five minutes of the screen are kept, for agents that may see it. Null where no system here could. */
export const osScreenHistory = async (): Promise<boolean | null> => (await invoke<boolean | null>(`os_screen_history`)) ?? null;
/** `false` lets go of what was kept. */
export const osScreenHistorySet = (on: boolean): Promise<void> => invoke(`os_screen_history_set`, { on });

/** The drives plugged in, and the devices of those plugged in since the reader last looked at the Drives card. */
export interface OsDrivesSeen {
    readonly drives: readonly IntenticOsDrive[];
    readonly fresh: readonly string[];
}

/** A drive's notification in the reader's words: `{name}` is its label, else its model. */
export interface OsDriveWords {
    readonly usbNamed: string;
    readonly usb: string;
    readonly cardNamed: string;
    readonly card: string;
    readonly otherNamed: string;
    readonly other: string;
    readonly body: string;
}

/** How a copy off a drive ended (os_settings.rs `ImportEnd`). */
export interface OsDriveImportEnd {
    readonly device: string;
    readonly sandbox: string;
    /** `noRoom`: it would not fit, and nothing was copied; `stopped`: the reader stopped it; `busy`: another copy was
     *  running, and this one never started. */
    readonly outcome: `done` | `noRoom` | `stopped` | `failed` | `notOs` | `busy`;
    readonly copied: IntenticOsDriveImport | null;
    readonly code: number | null;
    readonly timedOut: boolean;
    /** Why it stopped, in ic's words: for `noRoom`, how much it needs and how much is free. */
    readonly reason: string | null;
    readonly log: string | null;
    readonly ran: boolean;
}

/** One moment of a copy, as every window hears it. */
export type OsDriveImportEvent =
    | { readonly kind: `started`; readonly device: string; readonly sandbox: string }
    | { readonly kind: `progress`; readonly device: string; readonly sandbox: string; readonly bytes: number; readonly total: number }
    | ({ readonly kind: `exit` } & OsDriveImportEnd);

/** The run a copy streams under, which `runStop` stops. */
export const OS_DRIVE_IMPORT_RUN = `os-drive-import`;

/** As the app's watcher last read them; read now where it has not yet. */
export const osDrivesList = async (): Promise<OsDrivesSeen | null> => (await invoke<OsDrivesSeen | null>(`os_drives_list`)) ?? null;
export const osDrivesSeen = (devices: readonly string[]): Promise<void> => invoke(`os_drives_seen`, { devices });
export const osDriveWords = (words: OsDriveWords): Promise<void> => invoke(`os_drive_words`, { words });
// As long as the copy takes, and every ending is an answer; rejects only when it never ran. `from` copies only that folder
// or file on the drive (from its top), not all of it.
export const osDriveImport = (device: string, sandbox: string, path?: string, from?: string): Promise<OsDriveImportEnd> =>
    invoke(`os_drive_import`, { device, sandbox, path: path ?? null, from: from ?? null });
/** One folder of a drive (`path` from its top; none for the top), opened read-only the first time. Rejects with ic's
 *  words when it could not be read. */
export const osDriveFiles = (device: string, path?: string): Promise<IntenticOsDriveFiles> =>
    invoke(`os_drive_files`, { device, path: path ?? null });
export const osDriveEject = (device: string): Promise<void> => invoke(`os_drive_eject`, { device });
export const onOsDrives = (handler: (seen: OsDrivesSeen) => void): Promise<UnlistenFn> =>
    listen<OsDrivesSeen>(`desktop://os-drives`, (event) => handler(event.payload));
export const onOsDriveImport = (handler: (event: OsDriveImportEvent) => void): Promise<UnlistenFn> =>
    listen<OsDriveImportEvent>(`desktop://os-drive-import`, (event) => handler(event.payload));
