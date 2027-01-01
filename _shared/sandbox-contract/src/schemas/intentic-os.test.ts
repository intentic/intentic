import { readFileSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { DeviceFactsSchema } from "./hosts.js";
import {
    displayModeArg,
    icOsChannelArgs,
    icOsDisplayArrangeArgs,
    icOsDisplaySetArgs,
    icOsDriveEjectArgs,
    icOsDriveFilesArgs,
    icOsDriveImportArgs,
    icOsKeyboardSetArgs,
    icOsSoundSetInputArgs,
    icOsSoundOutputArgs,
    icOsSoundSetArgs,
    icOsSoundSetEffectsArgs,
    icOsWifiConnectArgs,
    icOsWifiForgetArgs,
    IntenticOsDisplayListSchema,
    IntenticOsDriveFilesSchema,
    IntenticOsDriveImportProgressSchema,
    IntenticOsDriveImportSchema,
    IntenticOsDrivesSchema,
    IntenticOsKeyboardLayoutsSchema,
    IntenticOsKeyboardStatusSchema,
    IntenticOsNetworkStatusSchema,
    IntenticOsPowerStatusSchema,
    IntenticOsRecordingSchema,
    IntenticOsSoundEffectsSchema,
    IntenticOsSoundInputsSchema,
    IntenticOsSoundOutputsSchema,
    IntenticOsSoundStatusSchema,
    IntenticOsWifiListSchema,
    IntenticOsScreenSandboxSchema,
    IntenticOsScreenStatusSchema,
    IntenticOsRecoverySchema,
    type IntenticOsChannel,
    intenticOsFactsFrom,
    IntenticOsReleaseSchema,
    IntenticOsDevicesStatusSchema,
    IntenticOsStatusSchema,
    IntenticOsUpdateCheckSchema,
    isIntenticOs,
} from "./intentic-os.js";
import { IntenticOsClockStatusSchema, IntenticOsTimeZoneSchema, IntenticOsTimeZonesSchema } from "./intentic-os-clock.js";
import {
    icOsBluetoothPairArgs,
    icOsBluetoothScanArgs,
    IntenticOsBarBluetoothSchema,
    IntenticOsBluetoothPairingSchema,
    IntenticOsBluetoothSchema,
} from "./intentic-os-bluetooth.js";
import {
    icOsPrintersAddArgs,
    icOsPrintersCancelArgs,
    icOsPrintersLookArgs,
    icOsPrintersPreferArgs,
    icOsPrintersPrintArgs,
    icOsPrintersSignInArgs,
    IntenticOsNearbyPrintersSchema,
    IntenticOsPrintedSchema,
    IntenticOsPrintersSchema,
} from "./intentic-os-printers.js";
import {
    icOsScannersLookArgs,
    icOsScannersScanArgs,
    icOsScannersShowArgs,
    IntenticOsNearbyScannersSchema,
    IntenticOsScannedSchema,
    IntenticOsScannerSchema,
} from "./intentic-os-scanners.js";
import { icOsBrightnessArgs, IntenticOsBrightnessSchema } from "./intentic-os-brightness.js";
import { icOsGamesSetArgs, IntenticOsGamesSchema } from "./intentic-os-games.js";
import { icOsPointerSetArgs, icOsPointerVisibilityArgs, IntenticOsPointerStatusSchema } from "./intentic-os-pointer.js";
import { icOsPowerSetArgs, icOsPowerSleepArgs, IntenticOsLockStatusSchema, IntenticOsPowerStateSchema } from "./intentic-os-power.js";
import { icOsTelemetryArgs, icOsTelemetrySetArgs, IntenticOsUsageSchema, type IntenticOsTelemetry } from "./intentic-os-usage.js";

// What `ic os` answers, as examples: golden/intentic-os.json holds a release.json, the shapes `ic os status --json`
// gives (a quiet box, one with an update staged and a failed boot, one going back at its next start, one whose system did
// not answer) and the answers of `ic os update --check --json`. This is the TS half: what ic gives is what the contract reads, to the field.

// SAFETY: the golden is this package's own file; the assertions below fail on any field it lacks.
const GOLDEN = JSON.parse(readFileSync(join(packageRoot(import.meta.url), "golden", "intentic-os.json"), "utf8")) as {
    readonly release: unknown;
    readonly status: readonly Readonly<Record<string, unknown>>[];
    readonly updateCheck: readonly Readonly<Record<string, unknown>>[];
    readonly [settings: string]: unknown;
};

test("every status and update check in the golden reads back field for field", () => {
    expect(GOLDEN.status.length).toBe(4);
    for (const status of GOLDEN.status) {
        const read: unknown = IntenticOsStatusSchema.parse(status);
        expect(read).toEqual(status);
    }
    for (const check of GOLDEN.updateCheck) {
        const read: unknown = IntenticOsUpdateCheckSchema.parse(check);
        expect(read).toEqual(check);
    }
});

test("a status from a newer ic keeps what this side reads, and only a wrong verdict, isolation or OS is no status", () => {
    const [quiet] = GOLDEN.status;
    const read: unknown = IntenticOsStatusSchema.parse({ ...quiet, pinned: true });
    expect(read).toEqual(quiet);
    expect(IntenticOsStatusSchema.safeParse({ ...quiet, health: { verdict: "amber", failed: [] } }).success).toBe(false);
    expect(IntenticOsStatusSchema.safeParse({ ...quiet, isolation: "gvisor" }).success).toBe(false);
    expect(IntenticOsStatusSchema.safeParse({ ...quiet, os: "debian" }).success).toBe(false);
});

test("the facts a device reports are release.json's edition, version and channel, under the OS's own name", () => {
    const release = IntenticOsReleaseSchema.parse(GOLDEN.release);
    const facts = intenticOsFactsFrom(release);
    expect(facts).toEqual({ name: "intentic-os", edition: "server", version: "2026.10.13.0", channel: "stable" });
    expect(isIntenticOs({ intenticOs: facts })).toBe(true);
    expect(isIntenticOs({})).toBe(false);
    expect(isIntenticOs(undefined)).toBe(false);
    expect(isIntenticOs({ intenticOs: { name: "Intentic OS" } })).toBe(false);
    // An optional fact: a device on any other OS says nothing, and an older daemon's read of a newer one is unharmed.
    const device = { os: "Intentic OS 2026.10.13.0 (kernel 6.11)", arch: "x64", shell: "/bin/bash", home: "/var/home/intentic", roots: [] };
    expect(DeviceFactsSchema.parse({ ...device, intenticOs: facts }).intenticOs).toEqual(facts);
    expect(DeviceFactsSchema.parse(device).intenticOs).toBeUndefined();
});

test("a channel ic does not have never reaches it, even past the type", () => {
    for (const channel of ["--apply", "nightly"]) {
        // SAFETY: deliberately not a channel: what a caller that skipped its own schema would pass.
        expect(() => icOsChannelArgs(channel as IntenticOsChannel), channel).toThrow();
    }
});

test("every settings answer in the golden reads back field for field", () => {
    const readers = {
        networkStatus: IntenticOsNetworkStatusSchema,
        wifiList: IntenticOsWifiListSchema,
        soundStatus: IntenticOsSoundStatusSchema,
        soundOutputs: IntenticOsSoundOutputsSchema,
        soundInputs: IntenticOsSoundInputsSchema,
        soundEffects: IntenticOsSoundEffectsSchema,
        powerStatus: IntenticOsPowerStatusSchema,
        powerState: IntenticOsPowerStateSchema,
        lockStatus: IntenticOsLockStatusSchema,
        displayList: IntenticOsDisplayListSchema,
        keyboardStatus: IntenticOsKeyboardStatusSchema,
        keyboardLayouts: IntenticOsKeyboardLayoutsSchema,
        pointerStatus: IntenticOsPointerStatusSchema,
        brightness: IntenticOsBrightnessSchema,
        bluetooth: IntenticOsBluetoothSchema,
        bluetoothPairing: IntenticOsBluetoothPairingSchema,
        barBluetooth: IntenticOsBarBluetoothSchema,
        printers: IntenticOsPrintersSchema,
        nearbyPrinters: IntenticOsNearbyPrintersSchema,
        printed: IntenticOsPrintedSchema,
        nearbyScanners: IntenticOsNearbyScannersSchema,
        scanner: IntenticOsScannerSchema,
        scanned: IntenticOsScannedSchema,
        clockStatus: IntenticOsClockStatusSchema,
        timeZones: IntenticOsTimeZonesSchema,
        drives: IntenticOsDrivesSchema,
        driveImportProgress: IntenticOsDriveImportProgressSchema,
        driveImport: IntenticOsDriveImportSchema,
        driveFiles: IntenticOsDriveFilesSchema,
        screenStatus: IntenticOsScreenStatusSchema,
        gamesStatus: IntenticOsGamesSchema,
        devicesStatus: IntenticOsDevicesStatusSchema,
        recording: IntenticOsRecordingSchema,
        recovery: IntenticOsRecoverySchema,
        usage: IntenticOsUsageSchema,
    } as const;
    for (const [key, schema] of Object.entries(readers)) {
        const examples = GOLDEN[key];
        expect(Array.isArray(examples), key).toBe(true);
        // SAFETY: checked to be an array just above.
        for (const example of examples as unknown[]) {
            const read: unknown = schema.parse(example);
            expect(read, key).toEqual(example);
        }
    }
});

test("a question about usage reaches ic as moments and a count of steps, and nothing else does", () => {
    expect(icOsTelemetryArgs({ since: 1000 })).toEqual(["os", "telemetry", "show", "--since", "1000", "--json"]);
    expect(icOsTelemetryArgs({ since: 1000, until: 61_000, steps: 60, names: true })).toEqual(["os", "telemetry", "show", "--since", "1000", "--until", "61000", "--steps", "60", "--names", "--json"]);
    for (const ask of [{ since: -1 }, { since: 0.5 }, { since: 0, steps: 0 }, { since: 0, steps: 121 }]) {
        expect(() => icOsTelemetryArgs(ask), JSON.stringify(ask)).toThrow();
    }
    // SAFETY: deliberately not a setting: what a caller that skipped its own schema would pass.
    expect(() => icOsTelemetrySetArgs("everywhere" as IntenticOsTelemetry)).toThrow();
});

test("the pointer theme applies to the whole seat", () => {
    expect(icOsPointerVisibilityArgs(true)).toEqual(["os", "pointer", "high-visibility", "on", "--json"]);
    expect(icOsPointerVisibilityArgs(false)).toEqual(["os", "pointer", "high-visibility", "off", "--json"]);
});

test("a screen row reads only a real slug", () => {
    const row = { slug: "home", allowed: true, trusted: true, controllers: false, kvm: false, socket: true, own: false, gpuMemory: null };
    for (const bad of [
        { ...row, slug: "../home" },
        { ...row, trusted: "yes" },
        { ...row, allowed: undefined },
    ]) {
        expect(IntenticOsScreenSandboxSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
});

// What a person typed comes after `--` or in one word with its flag, and a password goes over stdin: argv is world-readable.
test("a typed name or a negative number never reads as a flag, and a password never rides on the argv", () => {
    expect(icOsWifiConnectArgs("-guest", true)).toEqual(["os", "network", "wifi", "connect", "--password-stdin", "--", "-guest"]);
    expect(icOsWifiForgetArgs("-guest")).toEqual(["os", "network", "wifi", "forget", "--", "-guest"]);
    expect(icOsPointerSetArgs("mouse", { speed: -40 })).toEqual(["os", "pointer", "set", "mouse", "--speed=-40", "--json"]);
    expect(icOsPointerSetArgs("mouse", { acceleration: false })).toEqual(["os", "pointer", "set", "mouse", "--acceleration", "off", "--json"]);
    expect(icOsDriveFilesArgs("/dev/sda1", "Zdjęcia 2026/wakacje: Hel")).toEqual([
        "os",
        "drives",
        "files",
        "/dev/sda1",
        "--path",
        "Zdjęcia 2026/wakacje: Hel",
        "--json",
    ]);
});

test("a file to print keeps its own name past the flags, and only what was chosen is said", () => {
    expect(icOsPrintersPrintArgs("-draft.pdf", {})).toEqual(["os", "printers", "print", "--json", "--", "-draft.pdf"]);
    expect(
        icOsPrintersPrintArgs("/tmp/a.pdf", { printer: "brother-hl-2030", copies: 2, pages: "1-3,5", color: false, sides: "long", paper: "iso_a4_210x297mm", title: "-A" }),
    ).toEqual(['os', 'printers', 'print', '--json', '--printer', 'brother-hl-2030', '--copies', '2', '--pages', '1-3,5', '--color', 'off', '--sides', 'long', '--paper', 'iso_a4_210x297mm', '--title=-A', '--', '/tmp/a.pdf']);
});

test("a name to sign in with goes on the command line, and its password only ever to stdin", () => {
    expect(icOsPrintersAddArgs("192.168.1.40")).toEqual(["os", "printers", "add", "192.168.1.40", "--json"]);
    expect(icOsPrintersAddArgs("192.168.1.40", "-ann")).toEqual(["os", "printers", "add", "192.168.1.40", "--user=-ann", "--password-stdin", "--json"]);
    expect(icOsPrintersSignInArgs("ricoh", "ann")).toEqual(["os", "printers", "sign-in", "ricoh", "--user=ann", "--password-stdin", "--json"]);
    expect(icOsScannersShowArgs("sane:genesys:libusb:001:004", "ann")).toEqual(["os", "scanners", "show", "sane:genesys:libusb:001:004", "--user=ann", "--password-stdin", "--json"]);
});

test("a scan says where its file goes, and of the rest only what was chosen", () => {
    expect(icOsScannersScanArgs(undefined, {}, "/tmp/Lease.pdf")).toEqual(["os", "scanners", "scan", "--json", "--to=/tmp/Lease.pdf"]);
    expect(icOsScannersScanArgs("desk", { source: "both-sides", color: false, dpi: 600, paper: "iso_a4_210x297mm" }, "-a.JPG", "ann")).toEqual(['os', 'scanners', 'scan', 'desk', '--json', '--source', 'both-sides', '--color', 'off', '--dpi', '600', '--paper', 'iso_a4_210x297mm', '--to=-a.JPG', '--user=ann', '--password-stdin']);
});

test("numbers reach ic as it takes them: a whole volume, a refresh rate to three places and no trailing zeros", () => {
    expect(icOsSoundSetEffectsArgs({ even: true, surround: false })).toEqual(["os", "sound", "set-effects", "--even", "on", "--surround", "off", "--json"]);
    expect(icOsSoundSetArgs({ volume: 39.6, muted: false })).toEqual(["os", "sound", "set", "--volume", "40", "--unmute", "--json"]);
    expect(displayModeArg({ width: 2256, height: 1504, refresh: 59.9994 })).toBe("2256x1504@59.999");
    expect(displayModeArg({ width: 3840, height: 2160, refresh: 60 })).toBe("3840x2160@60");
    expect(
        icOsDisplayArrangeArgs([
            { output: "eDP-1", x: 0, y: 40 },
            { output: "HDMI-A-1", x: -1920, y: 0 },
        ]),
    ).toEqual(["os", "display", "arrange", "eDP-1:0,40", "HDMI-A-1:-1920,0"]);
});

test("a screen that never goes dark is said in a word, and an agent's sleep waits for the agents", () => {
    expect(icOsPowerSetArgs({ darkAfterMinutes: null })).toEqual(["os", "power", "set", "--dark-after", "never", "--json"]);
    expect(icOsPowerSetArgs({ darkAfterMinutes: 15, whenLidClosed: "sleep" })).toEqual([
        "os",
        "power",
        "set",
        "--dark-after",
        "15",
        "--lid-closed",
        "sleep",
        "--json",
    ]);
    expect(icOsPowerSleepArgs(true)).toEqual(["os", "power", "sleep", "--when-quiet"]);
    expect(icOsGamesSetArgs({ relaxSplitLocks: false, stopHung: true, hdmiAwake: false, fastBluetooth: true, disableErtm: false })).toEqual([
        "os", "games", "set", "--relax-split-locks", "off", "--stop-hung", "on", "--hdmi-awake", "off",
        "--fast-bluetooth", "on", "--disable-ertm", "off", "--json",
    ]);
    expect(icOsGamesSetArgs({ first: "front", fullPower: true })).toEqual(["os", "games", "set", "--first", "front", "--full-power", "on", "--json"]);
    expect(icOsGamesSetArgs({ screen: "DP-1", adaptiveSync: true, tearing: false })).toEqual([
        "os",
        "games",
        "set",
        "--screen",
        "DP-1",
        "--adaptive-sync",
        "on",
        "--tearing",
        "off",
        "--json",
    ]);
});

test("a value that would reach ic as a flag, a path out, or nothing to change never does", () => {
    const refused: (() => readonly string[])[] = [
        () => icOsWifiConnectArgs("", false),
        () => icOsWifiConnectArgs("x".repeat(33), false),
        // 11 two-byte letters is 22 characters' worth of bytes past 32, though only 17 characters.
        () => icOsWifiForgetArgs("ü".repeat(17)),
        () => icOsSoundSetArgs({}),
        () => icOsSoundSetArgs({ volume: 101 }),
        () => icOsSoundOutputArgs(-1),
        () => icOsDisplaySetArgs("--all", { scale: 1 }),
        () => icOsDisplaySetArgs("DP-2", {}),
        () => icOsDisplaySetArgs("DP-2", { scale: 9 }),
        () => icOsDisplayArrangeArgs([]),
        () => icOsDisplayArrangeArgs([{ output: "--all", x: 0, y: 0 }]),
        () => icOsDisplayArrangeArgs([{ output: "DP-2", x: 0.5, y: 0 }]),
        () => icOsKeyboardSetArgs("-de"),
        () => icOsKeyboardSetArgs("de", "x y"),
        () => icOsDriveImportArgs("/etc/passwd", "work"),
        () => icOsDriveImportArgs("/dev/../etc", "work"),
        () => icOsDriveImportArgs("/dev/sda1", "--rm"),
        () => icOsDriveImportArgs("/dev/sda1", "a..b"),
        () => icOsDriveImportArgs("/dev/sda1", "work", "../history"),
        () => icOsDriveImportArgs("/dev/sda1", "work", "/etc"),
        () => icOsDriveImportArgs("/dev/sda1", "work", "a//b"),
        () => icOsDriveImportArgs("/dev/sda1", "work", undefined, "../../etc"),
        () => icOsDriveImportArgs("/dev/sda1", "work", undefined, "-rf"),
        () => icOsDriveEjectArgs("sda"),
        () => icOsDriveFilesArgs("/etc/passwd"),
        () => icOsDriveFilesArgs("/dev/sda1", ""),
        () => icOsDriveFilesArgs("/dev/sda1", "/etc"),
        () => icOsDriveFilesArgs("/dev/sda1", "DCIM/../.."),
        () => icOsDriveFilesArgs("/dev/sda1", "DCIM/./x"),
        () => icOsDriveFilesArgs("/dev/sda1", "DCIM/"),
        () => icOsDriveFilesArgs("/dev/sda1", "--hidden"),
        () => icOsDriveFilesArgs("/dev/sda1", "a\0b"),
        () => icOsSoundSetInputArgs({}),
        () => icOsSoundSetEffectsArgs({}),
        () => icOsPointerSetArgs("mouse", { tap: true }),
        () => icOsPointerSetArgs("touchpad", { acceleration: false }),
        () => icOsPointerSetArgs("mouse", {}),
        () => icOsPointerSetArgs("mouse", { speed: 140 }),
        () => icOsBrightnessArgs(0),
        () => icOsBrightnessArgs(101),
        () => icOsBluetoothPairArgs("--json"),
        () => icOsBluetoothPairArgs("ac:de:48:00:11:22"),
        () => icOsBluetoothScanArgs(0),
        () => icOsPrintersLookArgs(0),
        () => icOsPrintersAddArgs("--json"),
        () => icOsPrintersAddArgs("my printer"),
        () => icOsPrintersAddArgs("desk", "ann:secret"),
        () => icOsPrintersSignInArgs("desk", ""),
        () => icOsScannersLookArgs(0),
        () => icOsScannersShowArgs("--json"),
        () => icOsScannersScanArgs("desk", {}, "/a.png"),
        () => icOsScannersScanArgs("desk", { dpi: 5 }, "/a.pdf"),
        () => icOsPrintersPreferArgs("../spool"),
        () => icOsPrintersCancelArgs(0),
        () => icOsPrintersPrintArgs("", {}),
        () => icOsPrintersPrintArgs("/a.pdf", { pages: "3-" }),
        () => icOsPrintersPrintArgs("/a.pdf", { copies: 0 }),
        () => icOsPrintersPrintArgs("/a.pdf", { paper: "--all" }),
        () => icOsGamesSetArgs({}),
        () => icOsGamesSetArgs({ tearing: true }),
        () => icOsGamesSetArgs({ screen: "DP-1", first: "off" }),
        () => icOsGamesSetArgs({ screen: "--json", tearing: true }),
        () => icOsPowerSetArgs({}),
        () => icOsPowerSetArgs({ darkAfterMinutes: 0 }),
        () => icOsPowerSetArgs({ darkAfterMinutes: 241 }),
    ];
    for (const [index, call] of refused.entries()) {
        expect(call, String(index)).toThrow();
    }
    expect(icOsWifiForgetArgs("ü".repeat(16))).toHaveLength(6);
});

test("a time zone is a tz database name, never a flag or a path out of it", () => {
    for (const zone of ["UTC", "Europe/Warsaw", "America/Argentina/Buenos_Aires", "Etc/GMT+5", "America/Port-au-Prince"]) {
        expect(IntenticOsTimeZoneSchema.safeParse(zone).success, zone).toBe(true);
    }
    for (const zone of ["", "--help", "../../etc/passwd", "Europe/../UTC", "/etc/localtime", "Europe/", "Europe Warsaw"]) {
        expect(IntenticOsTimeZoneSchema.safeParse(zone).success, zone).toBe(false);
    }
});
