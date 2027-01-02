import { z } from "zod";
import { IntenticOsBarBluetoothSchema } from "./intentic-os-bluetooth.js";
import { IntenticOsBrightnessLevelSchema } from "./intentic-os-brightness.js";
import { IntenticOsBlockDeviceSchema, IntenticOsDrivePathSchema, IntenticOsImportPathSchema } from "./intentic-os-drives.js";

export * from "./intentic-os-drives.js";

// INTENTIC OS (2026-10-13): the Linux that boots straight into Intentic (_hosts/README.md). Everything that changes the OS
// goes through `ic os`, and everything that calls it reads ic's JSON. This is that JSON as the TypeScript side reads it, and
// the argv every caller spells it with: the machine agent's os_* tools run it, and a page that cannot reach the machine can
// print it for a person to type. golden/intentic-os.json holds an example of each answer, for ic to produce field for field.

/** What `ic os status` says the OS is called, and what the machine agent reports in its facts. */
export const INTENTIC_OS_NAME = "intentic-os";

/** Written by the image build; a machine without it is not Intentic OS, and `ic os` refuses there. */
export const INTENTIC_OS_RELEASE_PATH = "/usr/lib/intentic-os/release.json";

/** The socket Intentic Browser lets the machine agent in by, in the session's runtime folder (`$XDG_RUNTIME_DIR`). The app makes
 *  it (the desktop app's browser/engine/by_device.rs), and @intentic/browser's intentic-browser.ts speaks over it. */
export const INTENTIC_BROWSER_SOCKET = "intentic/browser.sock";

/** What the compositor knows the app's windows by there: Intentic Browser's, which draw the screen, and its other ones. */
export const INTENTIC_OS_SHELL_APPS = ["intentic-browser", "intentic-desktop"] as const;

/** The exit code `ic os` refuses with on a machine that is not Intentic OS. */
export const IC_OS_NOT_INTENTIC_OS_EXIT = 3;

// `/usr/lib/intentic-os/release.json`, as the image build writes it. `name` is the human one ("Intentic OS").
// Read loosely: a field a newer image adds is ignored, and only the four the facts carry are required.
export const IntenticOsReleaseSchema = z.object({
    name: z.string(),
    edition: z.string().min(1),
    version: z.string().min(1),
    channel: z.string().min(1),
    repository: z.string().optional(),
});
export type IntenticOsRelease = z.infer<typeof IntenticOsReleaseSchema>;

// What a device on Intentic OS reports in its facts (DeviceFacts.intenticOs), read off release.json at connect. Strings
// on the wire, like every fact, so an edition or channel a newer image names never fails an older daemon's read.
export const IntenticOsFactsSchema = z.object({
    // Always INTENTIC_OS_NAME from a current agent; compared, never trusted to be a literal.
    name: z.string(),
    edition: z.string(),
    version: z.string(),
    channel: z.string(),
});
export type IntenticOsFacts = z.infer<typeof IntenticOsFactsSchema>;

export const intenticOsFactsFrom = (release: IntenticOsRelease): IntenticOsFacts => ({
    name: INTENTIC_OS_NAME,
    edition: release.edition,
    version: release.version,
    channel: release.channel,
});

/** Whether a device's facts say it runs Intentic OS. */
export const isIntenticOs = (facts: { readonly intenticOs?: { readonly name: string } | undefined } | undefined): boolean =>
    facts?.intenticOs?.name === INTENTIC_OS_NAME;

// `ic os channel` takes only these two; `status` says whatever channel the machine follows, so the status field stays a
// string.
export const IntenticOsChannelSchema = z.enum(["stable", "beta"]);
export type IntenticOsChannel = z.infer<typeof IntenticOsChannelSchema>;

// One system on the machine (`status.booted|staged|rollback`), each field `null` where nothing says it.
export const IntenticOsDeploymentSchema = z.object({
    image: z.string().nullable(),
    version: z.string().nullable(),
    digest: z.string().nullable(),
    // ISO 8601 when it was built; null today, since a release does not say.
    timestamp: z.string().nullable(),
});
export type IntenticOsDeployment = z.infer<typeof IntenticOsDeploymentSchema>;

// The boot's health as `ic os health` last wrote it (`/run/intentic-os/health.json`): `unknown` before it ran, and
// `failed` names each failed check.
export const IntenticOsHealthVerdictSchema = z.enum(["green", "red", "unknown"]);
export const IntenticOsHealthSchema = z.object({ verdict: IntenticOsHealthVerdictSchema, failed: z.array(z.string()) });
export type IntenticOsHealth = z.infer<typeof IntenticOsHealthSchema>;

// How sandbox containers run (`/etc/intentic/os.json`): `container` is runc, `vm` a Kata microVM for every sandbox, and
// `auto` a microVM only for a sandbox started privileged.
export const IntenticOsIsolationSchema = z.enum(["auto", "vm", "container"]);
export type IntenticOsIsolation = z.infer<typeof IntenticOsIsolationSchema>;

// An OS image whose first start failed its health checks on this machine, which then went back to the one before: ic never
// stages or offers that digest again, and the channel's next image is offered as usual. `at` (ms) is when the failure was seen.
export const IntenticOsFailedUpdateSchema = z.object({
    version: z.string().nullable(),
    digest: z.string(),
    at: z.number(),
});
export type IntenticOsFailedUpdate = z.infer<typeof IntenticOsFailedUpdateSchema>;

// One thing in the computer that the system cannot use. `kind` is what it is for a person (`wifi`, `touchpad`, `other`; the
// list is in _hosts/os/base/undriven.blood and may grow), `id` what one would search for (`14e4:4331`), `name` empty when it
// has none. `failed`: there is a driver, and it did not get it going.
export const IntenticOsUndrivenSchema = z.object({ kind: z.string(), name: z.string(), id: z.string(), failed: z.boolean() });
export type IntenticOsUndriven = z.infer<typeof IntenticOsUndrivenSchema>;

// An NVIDIA card from before the GTX 16 and RTX 20 (_hosts/os/base/older_card.blood). `driver` is what runs it now (`nvidia`,
// `nouveau` or empty) and `next` what the next start gives it: `nvidia`, or why not (`missing`: not downloaded yet, `failed`:
// it showed no picture here, `off`: the owner's choice, `battery`: a laptop's second card, `none`: NVIDIA has none that works
// here). `version` and `bytes` are of NVIDIA's driver for it, empty and 0 when there is none.
export const IntenticOsGraphicsSchema = z.object({
    card: z.string(),
    id: z.string(),
    driver: z.string(),
    next: z.string(),
    version: z.string(),
    bytes: z.number(),
});
export type IntenticOsGraphics = z.infer<typeof IntenticOsGraphicsSchema>;

// `ic os graphics` takes these two.
export const IntenticOsGraphicsDriverSchema = z.enum(["nvidia", "nouveau"]);
export type IntenticOsGraphicsDriver = z.infer<typeof IntenticOsGraphicsDriverSchema>;

// A DisplayLink dock, whose screens take a program of Synaptics' (_hosts/os/base/displaylink.blood). `dock` is what it calls
// itself, empty when none is plugged in or it has no name. `state`: `asks` for the owner's yes to the agreement at `terms`,
// `missing` (being downloaded), `unfetched` (the last download failed, another follows by itself), `starts`, `runs`, `failed`
// (the program ends each time it is started) or `rests` (no dock plugged in). `licence` is which agreement that is.
export const IntenticOsDisplaylinkSchema = z.object({
    dock: z.string(),
    plugged: z.boolean(),
    state: z.string(),
    version: z.string(),
    bytes: z.number(),
    licence: z.string(),
    terms: z.string(),
});
export type IntenticOsDisplaylink = z.infer<typeof IntenticOsDisplaylinkSchema>;

// `ic os status --json`: one line. A key a newer ic adds is dropped, not refused.
export const IntenticOsStatusSchema = z.object({
    os: z.literal(INTENTIC_OS_NAME),
    edition: z.string(),
    version: z.string(),
    channel: z.string(),
    image: z.string(),
    // Nullable for a system that would not answer; `staged` and `rollback` are null when there is none.
    booted: IntenticOsDeploymentSchema.nullable(),
    staged: IntenticOsDeploymentSchema.nullable(),
    rollback: IntenticOsDeploymentSchema.nullable(),
    rollbackQueued: z.boolean(),
    // `staged != null || rollbackQueued`: the next boot changes what runs.
    rebootRequired: z.boolean(),
    health: IntenticOsHealthSchema,
    isolation: IntenticOsIsolationSchema,
    // Whether dockerd has the `kata` runtime.
    vmRuntime: z.boolean(),
    // The last image that failed here, until a newer one boots green; null when none did.
    failedUpdate: IntenticOsFailedUpdateSchema.nullable(),
    // Whether the owner has kept the disk's recovery key, which they show by typing one group of it back at the machine's
    // own screen; null for a disk that opens by itself.
    keyKept: z.boolean().nullable(),
    // Absent from a system that does not say, as the ones before it was added (2027-01) did not.
    withoutDriver: z.array(IntenticOsUndrivenSchema).optional(),
    // Absent when every graphics card here has the driver its system comes with.
    graphics: IntenticOsGraphicsSchema.optional(),
    // Absent when no such dock is plugged in and its program was never asked for.
    displaylink: IntenticOsDisplaylinkSchema.optional(),
});
export type IntenticOsStatus = z.infer<typeof IntenticOsStatusSchema>;

// `ic os update --check --json`: whether the channel has a newer image, and which. `version` and `digest` are null
// when there is none. When the newest image is one that failed on this machine before, nothing is available and
// `failed` names it.
export const IntenticOsUpdateCheckSchema = z.object({
    available: z.boolean(),
    version: z.string().nullable(),
    digest: z.string().nullable(),
    failed: z.object({ version: z.string().nullable(), digest: z.string() }).nullable(),
});
export type IntenticOsUpdateCheck = z.infer<typeof IntenticOsUpdateCheckSchema>;

// What an update does: `check` asks and changes nothing, `stage` downloads and stages for the next boot and restarts
// nothing, `apply` stages and then reboots the machine into it.
export const IntenticOsUpdateOpSchema = z.enum(["check", "stage", "apply"]);
export type IntenticOsUpdateOp = z.infer<typeof IntenticOsUpdateOpSchema>;

// THE ARGV, the one place any caller spells `ic os`. The verbs that reboot (`update --apply`, `rollback --apply`,
// `reboot`) first leave every running sandbox the daemon's resume ask and record what runs, as every restart ic makes
// does: none of that is the caller's to do.
export const icOsStatusArgs = (): string[] => ["os", "status", "--json"];

export const icOsUpdateArgs = (op: IntenticOsUpdateOp): string[] => {
    if (op === "check") {
        return ["os", "update", "--check", "--json"];
    }
    return op === "apply" ? ["os", "update", "--apply"] : ["os", "update"];
};

export const icOsRollbackArgs = (apply: boolean): string[] => (apply ? ["os", "rollback", "--apply"] : ["os", "rollback"]);

/** The program that lends the machine agent a keyboard, a pointer and a quick look at the screen, for as long as its stdin is
 *  open: JSON lines each way (@intentic/desktop-automation's linux/hands.ts speaks them). */
export const icOsHandsArgs = (): string[] => ["os", "hands"];

/** The program that keeps the last five minutes of the screen in its memory, for as long as its stdin is open, where the owner
 *  turned that on (@intentic/desktop-automation's history/kept.ts reads them from it). */
export const icOsPastKeepArgs = (): string[] => ["os", "past", "keep"];

/** What the image says of this PC, and the owner's own settings, which win key by key. */
export const INTENTIC_OS_DEFAULT_SETTINGS_PATH = "/usr/lib/intentic-os/os.json";
export const INTENTIC_OS_OWNER_SETTINGS_PATH = "/etc/intentic/os.json";
/** In both: whether the last five minutes of the screen are kept. */
export const IntenticOsScreenHistorySchema = z.object({ screenHistory: z.boolean().optional() });

export const icOsRebootArgs = (): string[] => ["os", "reboot"];

// Checked here too, not only by a caller's schema: a channel is a positional, and one beginning with a hyphen would
// reach ic as a flag.
export const icOsChannelArgs = (channel: IntenticOsChannel): string[] => ["os", "channel", IntenticOsChannelSchema.parse(channel)];

// THE MACHINE'S OWN SETTINGS (2026-10-16): the network, the sound, the screen, the keyboard and the drives a person plugs
// in, each a verb of `ic os`. The pointer, the clock, the screen's rest, Bluetooth, the printers and scanners, the brightness and what
// a game gets are in files beside this one (intentic-os-pointer.ts, intentic-os-clock.ts, intentic-os-power.ts,
// intentic-os-bluetooth.ts, intentic-os-printers.ts, intentic-os-brightness.ts, intentic-os-games.ts). The desktop app's System settings, its status bar and the machine agent's tools all read
// these shapes, so a person and the agent in the machine's own sandbox change the same things the same way ("connect to
// the guest Wi-Fi"). ic asks the system itself, WirePlumber and sway for them: nothing that calls ic speaks to those.

/** Exit code of the screen verbs (display, keyboard) on an edition with no screen (the server edition). */
export const IC_OS_NO_SCREEN_EXIT = 4;

/** Exit code of `ic os network wifi connect` when the network needs a password it was not given, or refused the one it
 *  was: ask the person for it and try again with `--password-stdin`. */
export const IC_OS_WIFI_PASSWORD_EXIT = 5;

/** Exit code of `ic os drives import` when what is on the drive would not fit in the sandbox: nothing was copied. */
export const IC_OS_DRIVE_NO_ROOM_EXIT = 6;

// `ic os network status --json`: how this machine is online right now. `name` is the Wi-Fi network's name or the wired
// port's (`eth0`), `signal` the Wi-Fi strength 0-100 (null on a wire and offline). The status bar reads exactly this.
export const IntenticOsNetworkKindSchema = z.enum(["wifi", "ethernet", "none"]);
export type IntenticOsNetworkKind = z.infer<typeof IntenticOsNetworkKindSchema>;

const percent = z.number().int().min(0).max(100);

export const IntenticOsNetworkStatusSchema = z.object({
    connected: z.boolean(),
    kind: IntenticOsNetworkKindSchema,
    name: z.string().nullable(),
    signal: percent.nullable(),
});
export type IntenticOsNetworkStatus = z.infer<typeof IntenticOsNetworkStatusSchema>;

// One Wi-Fi network in reach, once however many access points broadcast it: the strongest signal, `secured` when it
// asks for a password, `known` when this machine has joined it before (it rejoins without asking), `active` when it is
// the one in use.
export const IntenticOsWifiNetworkSchema = z.object({
    ssid: z.string(),
    signal: percent,
    secured: z.boolean(),
    known: z.boolean(),
    active: z.boolean(),
});
export type IntenticOsWifiNetwork = z.infer<typeof IntenticOsWifiNetworkSchema>;

// `ic os network wifi list --json`: `adapter` false on a machine with no Wi-Fi, `enabled` false while Wi-Fi is turned
// off (then `networks` is empty), the networks strongest first.
export const IntenticOsWifiListSchema = z.object({
    adapter: z.boolean(),
    enabled: z.boolean(),
    networks: z.array(IntenticOsWifiNetworkSchema),
});
export type IntenticOsWifiList = z.infer<typeof IntenticOsWifiListSchema>;

// `ic os sound status --json`: the volume of what plays now, 0-100, whether it is muted, and the speaker or headphones it
// plays on (null when this machine has none). The status bar reads exactly this.
export const IntenticOsSoundStatusSchema = z.object({
    volume: percent,
    muted: z.boolean(),
    output: z.string().nullable(),
});
export type IntenticOsSoundStatus = z.infer<typeof IntenticOsSoundStatusSchema>;

// `ic os sound outputs --json`: every speaker, headphone and screen that plays sound, `default` on the one in use.
// `id` is what `ic os sound output <id>` takes; it can change when a device is plugged in again.
export const IntenticOsSoundOutputSchema = z.object({
    id: z.number().int().nonnegative(),
    name: z.string(),
    default: z.boolean(),
});
export type IntenticOsSoundOutput = z.infer<typeof IntenticOsSoundOutputSchema>;
export const IntenticOsSoundOutputsSchema = z.object({ outputs: z.array(IntenticOsSoundOutputSchema) });
export type IntenticOsSoundOutputs = z.infer<typeof IntenticOsSoundOutputsSchema>;

// `ic os sound inputs --json` (2026-12-22): every microphone, `default` on the one in use, and how loud that one is taken,
// 0-100, and whether it is muted (0 and not muted when this machine has none). `id` is what `ic os sound input <id>`
// takes. Apart from the status above, which the status bar reads and which says nothing of a microphone.
export const IntenticOsSoundInputsSchema = z.object({
    volume: percent,
    muted: z.boolean(),
    inputs: z.array(IntenticOsSoundOutputSchema),
});
export type IntenticOsSoundInputs = z.infer<typeof IntenticOsSoundInputsSchema>;

// `ic os sound effects --json` (2026-12-31): what is done to the sound before it plays, each on or off. `fuller` has the
// computer's own speakers play low notes by their overtones, `even` brings quiet speech and loud scenes closer together on
// every output, and `surround` plays all of a film's or a game's channels: around the head on headphones, and over HDMI to
// a TV or a receiver that takes them. With all of them off the sound is what was sent.
export const IntenticOsSoundEffectsSchema = z.object({ fuller: z.boolean(), even: z.boolean(), surround: z.boolean() });
export type IntenticOsSoundEffects = z.infer<typeof IntenticOsSoundEffectsSchema>;
// Those named are turned on or off, and the others stay.
export type IntenticOsSoundEffectsChange = { readonly [effect in keyof IntenticOsSoundEffects]?: boolean | undefined };

// `ic os power status --json`: whether this machine has a battery of its own (a mouse's or a headset's is not one), how
// full it is, 0-100, and whether it charges: true while it charges or sits full on the charger, false while it runs down
// or is held at a charge limit. `percent` and `charging` are null where the battery does not say, and with no battery.
// The status bar reads exactly this.
export const IntenticOsPowerStatusSchema = z.object({
    battery: z.boolean(),
    percent: percent.nullable(),
    charging: z.boolean().nullable(),
});
export type IntenticOsPowerStatus = z.infer<typeof IntenticOsPowerStatusSchema>;

// THE MICROPHONE AND THE CAMERA IN A SANDBOX (2027-01-01, ic's os/recording.blood). One row of `recording` in `ic os watch`:
// a sandbox in which a program hears or sees the person now (`open`), or wants to and the owner has not said yet (`asks`,
// which the system's shell answers with a question of its own). Null for the sense nobody there uses. A sandbox told no is
// not listed: its programs hear silence and see a dark picture.
export const IntenticOsRecordingSchema = z.object({
    slug: z.string(),
    name: z.string(),
    microphone: z.enum(["open", "asks"]).nullable(),
    camera: z.enum(["open", "asks"]).nullable(),
});
export type IntenticOsRecording = z.infer<typeof IntenticOsRecordingSchema>;

// What the desktop app hands the pages on Intentic OS's screen as the DOM event `intentic-os-status` (its
// shell/status.rs): the network, the sound and the battery as the system bar reads them, each null where its read failed,
// and whether an OS update waits for the next restart. The bar (the web's shell/os/osStatus.ts) and the panels under
// its signs (the desktop app's src/systemPanel) read exactly this.
export const IntenticOsBarStatusSchema = z.object({
    network: IntenticOsNetworkStatusSchema.nullable(),
    sound: IntenticOsSoundStatusSchema.nullable(),
    power: IntenticOsPowerStatusSchema.nullable(),
    updateStaged: z.boolean(),
    // Null on a machine without an adapter.
    bluetooth: IntenticOsBarBluetoothSchema.nullable(),
    // The built-in screen's level: null without one.
    brightness: IntenticOsBrightnessLevelSchema.nullable(),
    // None from an app from before there were any: the page that draws the bar comes without it.
    recording: z.array(IntenticOsRecordingSchema).default([]),
});
export type IntenticOsBarStatus = z.infer<typeof IntenticOsBarStatusSchema>;

// What the small panel under the bar shows (the web's shell/os/OsSigns.vue): `update` under a sign of its own, and under the
// system's one sign `system`, with the way from there to `network`, `bluetooth`, `sound` and `power`, the ways this computer
// stops. `brightness` and `battery` had panels of their own until 2027-01-01: both are in `system`.
export const IntenticOsPanelSchema = z.enum(["network", "sound", "power", "update", "bluetooth", "brightness", "battery", "system"]);
export type IntenticOsPanel = z.infer<typeof IntenticOsPanelSchema>;

// A screen's mode: pixels across and down, and how many times a second it redraws (Hz, to three decimals).
export const IntenticOsDisplayModeSchema = z.object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    refresh: z.number().nonnegative(),
});
export type IntenticOsDisplayMode = z.infer<typeof IntenticOsDisplayModeSchema>;

// One screen as `ic os display list --json` says it: `name` is the connector (`HDMI-A-1`, `eDP-1`) every other verb
// names it by, `make` and `model` what the screen says it is (null where it does not), `current` the mode it shows now
// (null while it is off), `modes` every mode it offers, `scale` how much bigger everything is drawn (null while off).
// Two say that its cable or its port does not carry the mode it was set to, and are there only while that is so:
// `halfColours` that it shows that mode with the colours of four pixels sent as one (YCbCr 4:2:0), `loweredFrom` that it
// shows a slower one, and which it was set to. `unseen` is there on a screen in use that nobody has said they see a picture
// on, and `safer` beside it with the mode to try when they do not, while there is a slower one (2027-01). `asked` is there
// beside it while the screen itself may still say that it gets its picture, and nobody else need be asked. `place` is where a
// screen in use stands beside the others, in points (its pixels divided by its scale): the pointer goes over where two of
// them touch.
export const IntenticOsDisplayPlaceSchema = z.object({
    x: z.number().int(),
    y: z.number().int(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
});
export type IntenticOsDisplayPlace = z.infer<typeof IntenticOsDisplayPlaceSchema>;
export const IntenticOsDisplaySchema = z.object({
    name: z.string(),
    make: z.string().nullable(),
    model: z.string().nullable(),
    enabled: z.boolean(),
    current: IntenticOsDisplayModeSchema.nullable(),
    modes: z.array(IntenticOsDisplayModeSchema),
    scale: z.number().positive().nullable(),
    halfColours: z.boolean().optional(),
    loweredFrom: IntenticOsDisplayModeSchema.optional(),
    unseen: z.boolean().optional(),
    asked: z.boolean().optional(),
    safer: IntenticOsDisplayModeSchema.optional(),
    place: IntenticOsDisplayPlaceSchema.optional(),
});
export type IntenticOsDisplay = z.infer<typeof IntenticOsDisplaySchema>;
export const IntenticOsDisplayListSchema = z.object({ outputs: z.array(IntenticOsDisplaySchema) });
export type IntenticOsDisplayList = z.infer<typeof IntenticOsDisplayListSchema>;

// `ic os keyboard status --json`: the layout in use as xkb names it (`us`, `de`), its variant (`nodeadkeys`, null for
// the layout's own), and its name for a person ("German (no dead keys)"), null when xkb has none for it.
export const IntenticOsKeyboardStatusSchema = z.object({
    layout: z.string(),
    variant: z.string().nullable(),
    name: z.string().nullable(),
});
export type IntenticOsKeyboardStatus = z.infer<typeof IntenticOsKeyboardStatusSchema>;

export const IntenticOsKeyboardVariantSchema = z.object({ variant: z.string(), name: z.string() });
export const IntenticOsKeyboardLayoutSchema = z.object({
    layout: z.string(),
    name: z.string(),
    variants: z.array(IntenticOsKeyboardVariantSchema),
});
export type IntenticOsKeyboardLayout = z.infer<typeof IntenticOsKeyboardLayoutSchema>;
// `ic os keyboard layouts --json`: every layout xkb knows, in its own order, each with its variants.
export const IntenticOsKeyboardLayoutsSchema = z.object({ layouts: z.array(IntenticOsKeyboardLayoutSchema) });
export type IntenticOsKeyboardLayouts = z.infer<typeof IntenticOsKeyboardLayoutsSchema>;

// THE SECTIONS OF SYSTEM SETTINGS (2026-12-22), Intentic OS's own settings window (the desktop app's windows/system_settings.rs),
// by the word a link opens it at (`intentic://shell?open=settings&at=sound`, the app's setup_link.rs). `windows` is which
// sandboxes may open windows on this screen, `sandboxes` the ones on this computer and their verbs, and `usage`
// what uses the computer (intentic-os-usage.ts).
export const IntenticOsSettingsSectionSchema = z.enum([
    "network",
    "bluetooth",
    "sound",
    "displays",
    "input",
    "printers",
    "clock",
    "power",
    "games",
    "lock",
    "sandboxes",
    "windows",
    "drives",
    "usage",
    "system",
]);
export type IntenticOsSettingsSection = z.infer<typeof IntenticOsSettingsSectionSchema>;

// The pieces a caller hands ic as positionals and flag values, checked here before they reach its command line: none may
// begin with a hyphen (it would be a flag), and none is a path out of where it belongs. An SSID is anything a network
// broadcasts, so it goes after `--` instead.
const OUTPUT_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const XKB_NAME = /^[A-Za-z0-9][A-Za-z0-9_+-]{0,63}$/;
const SANDBOX_SLUG = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

// An SSID is at most 32 bytes, in whatever characters the network broadcasts.
export const IntenticOsSsidSchema = z
    .string()
    .min(1)
    .refine((ssid) => new TextEncoder().encode(ssid).length <= 32, "a Wi-Fi network's name, at most 32 bytes");
export const IntenticOsDisplayNameSchema = z.string().regex(OUTPUT_NAME, "a screen's connector name, like HDMI-A-1");
/** Where a screen is to stand: its top left corner, in points, no farther than any row of screens reaches. */
export const IntenticOsDisplaySpotSchema = z.object({
    output: IntenticOsDisplayNameSchema,
    x: z.number().int().min(-100_000).max(100_000),
    y: z.number().int().min(-100_000).max(100_000),
});
export type IntenticOsDisplaySpot = z.infer<typeof IntenticOsDisplaySpotSchema>;
export const IntenticOsXkbNameSchema = z.string().regex(XKB_NAME, "an xkb layout or variant name, like de or nodeadkeys");
export const IntenticOsSandboxSlugSchema = z
    .string()
    .regex(SANDBOX_SLUG, "a sandbox's slug")
    .refine((slug) => !slug.includes(".."), "a sandbox's slug");
export const IntenticOsScaleSchema = z.number().min(0.5).max(4);

// THE SANDBOXES THAT MAY DRAW ON THIS SCREEN (desktop edition, ic's os/screen.blood). `ic os screen status --json`: whether
// the screen service runs (`available`, and in words why not), and every sandbox on the machine: whether its owner lets
// it draw (`allowed`), whether they trust it with their own apps (`trusted`, 2026-12-07: its windows open with the
// keyboard, may go fullscreen and have no amber frame; never true without `allowed`), whether it is the one this computer
// came with (`own`), and whether it has a live socket to draw through now (`socket`). System settings' Sandbox windows
// reads exactly this (the desktop app's shell/screen.rs). Only the owner sets `trusted`: no agent's tool runs the
// verb that does (policy/sandbox-power.ts `screenTrustCommands`). Each row also carries the sandbox's device grants
// (2026-12-07, `controllers` and `kvm`, as IntenticOsDevicesSandboxSchema below says them), so the section's one
// read shows its switches too, and the owner's word on the microphone and the camera (2027-01-01, `microphone` and
// `camera`, likewise). `microvm` is whether it runs in a microVM, which no window, microphone or camera of this computer's
// reaches: false while it does not run.
//
// THE SCREEN'S SHARE OF GRAPHICS MEMORY (2026-12-07, ic's os/devices/gpu_memory.blood). `gpuMemory` beside `sandboxes`:
// whether the machine keeps graphics memory for the screen through the kernel's device memory controller (`available`,
// and in words why not: no controller, no graphics card that reports its memory, the service not running), and for each
// region of a card's memory (`drm/0000:03:00.0/vram`) its size, what the screen keeps of it (`reserve`) and what the
// screen's session holds there now (`used`, null when unread), all in bytes. On a row, `gpuMemory` is that sandbox's cap
// (`max`, null where none holds now) and use per region while it draws, and null when it is held to none (it does not
// draw, or does not run).
export const IntenticOsGpuRegionSchema = z.object({
    region: z.string().min(1),
    capacity: z.number().int().nonnegative(),
    reserve: z.number().int().nonnegative(),
    used: z.number().int().nonnegative().nullable(),
});
export const IntenticOsGpuMemorySchema = z.object({
    available: z.boolean(),
    reason: z.string().nullable(),
    regions: z.array(IntenticOsGpuRegionSchema),
});
export type IntenticOsGpuMemory = z.infer<typeof IntenticOsGpuMemorySchema>;
export const IntenticOsSandboxGpuMemorySchema = z.object({
    region: z.string().min(1),
    max: z.number().int().nonnegative().nullable(),
    used: z.number().int().nonnegative().nullable(),
});
// The owner's word on a sandbox and the microphone, or the camera: said yes, said no, or not asked yet, which happens the
// first time a program in it wants one.
export const IntenticOsLeaveSchema = z.enum(["allowed", "refused", "asks"]);
export type IntenticOsLeave = z.infer<typeof IntenticOsLeaveSchema>;
export const IntenticOsScreenSandboxSchema = z.object({
    slug: IntenticOsSandboxSlugSchema,
    allowed: z.boolean(),
    trusted: z.boolean(),
    controllers: z.boolean(),
    kvm: z.boolean(),
    microphone: IntenticOsLeaveSchema,
    camera: IntenticOsLeaveSchema,
    microvm: z.boolean(),
    socket: z.boolean(),
    /** The one this computer came with (ic's os/own_sandbox.blood). */
    own: z.boolean(),
    gpuMemory: z.array(IntenticOsSandboxGpuMemorySchema).nullable(),
});
export type IntenticOsScreenSandbox = z.infer<typeof IntenticOsScreenSandboxSchema>;
export const IntenticOsScreenStatusSchema = z.object({
    available: z.boolean(),
    reason: z.string().nullable(),
    sandboxes: z.array(IntenticOsScreenSandboxSchema),
    gpuMemory: IntenticOsGpuMemorySchema,
});
export type IntenticOsScreenStatus = z.infer<typeof IntenticOsScreenStatusSchema>;

// THE DEVICES THE OWNER HANDS A SANDBOX (2026-12-07, ic's os/devices.blood; either edition). `ic os devices status --json`:
// for each power, whether this machine can give it now (`available`, and in words why not), and every sandbox on the
// machine with whether its owner grants it game controllers (`controllers`: the gamepads and joysticks plugged in, never
// a keyboard or mouse) and hardware virtualization (`kvm`: /dev/kvm, whole virtual machines at full speed). Either
// reaches a sandbox's container when it is next created. Only the owner grants them: no agent's tool runs the verb
// that does (policy/sandbox-power.ts `deviceGrantCommands`). `ntsync` (2026-12-07) is whether this machine has
// /dev/ntsync, Wine's fast Windows synchronization, which a sandbox granted controllers gets with them, as one that
// may show windows does. `microphone` and `camera` on a row (2027-01-01) are the owner's word on those two, which hold at
// once, and `camera` beside `kvm` whether this machine can make cameras for its sandboxes.
export const IntenticOsDevicesSandboxSchema = z.object({
    slug: IntenticOsSandboxSlugSchema,
    controllers: z.boolean(),
    kvm: z.boolean(),
    microphone: IntenticOsLeaveSchema,
    camera: IntenticOsLeaveSchema,
});
export type IntenticOsDevicesSandbox = z.infer<typeof IntenticOsDevicesSandboxSchema>;
export const IntenticOsDevicePowerSchema = z.object({
    available: z.boolean(),
    reason: z.string().nullable(),
});
export const IntenticOsDevicesStatusSchema = z.object({
    controllers: IntenticOsDevicePowerSchema,
    kvm: IntenticOsDevicePowerSchema,
    ntsync: IntenticOsDevicePowerSchema,
    camera: IntenticOsDevicePowerSchema,
    sandboxes: z.array(IntenticOsDevicesSandboxSchema),
});
export type IntenticOsDevicesStatus = z.infer<typeof IntenticOsDevicesStatusSchema>;

/** A mode the way `ic os display set --mode` takes it: `1920x1080@60`, the rate to three decimals at most. */
export const displayModeArg = (mode: IntenticOsDisplayMode): string => `${mode.width}x${mode.height}@${Number(mode.refresh.toFixed(3))}`;

export const icOsNetworkStatusArgs = (): string[] => ["os", "network", "status", "--json"];
export const icOsWifiListArgs = (): string[] => ["os", "network", "wifi", "list", "--json"];
// The password never: it goes on ic's stdin with `--password-stdin`, since a command line is readable by anyone on the
// machine (`ps`). Without one, ic joins a known network or one that asks for none, and exits IC_OS_WIFI_PASSWORD_EXIT
// for one that needs a password.
export const icOsWifiConnectArgs = (ssid: string, withPassword: boolean): string[] => [
    "os",
    "network",
    "wifi",
    "connect",
    ...(withPassword ? ["--password-stdin"] : []),
    "--",
    IntenticOsSsidSchema.parse(ssid),
];
export const icOsWifiForgetArgs = (ssid: string): string[] => ["os", "network", "wifi", "forget", "--", IntenticOsSsidSchema.parse(ssid)];
export const icOsWifiRadioArgs = (on: boolean): string[] => ["os", "network", "wifi", on ? "on" : "off"];

export const icOsSoundStatusArgs = (): string[] => ["os", "sound", "status", "--json"];
// At least one of the two: a volume 0-100, and muted or not. Answers with the status after (`--json`).
export const icOsSoundSetArgs = (change: { readonly volume?: number; readonly muted?: boolean }): string[] => {
    const args = ["os", "sound", "set"];
    if (change.volume !== undefined) {
        args.push("--volume", String(percent.parse(Math.round(change.volume))));
    }
    if (change.muted !== undefined) {
        args.push(change.muted ? "--mute" : "--unmute");
    }
    if (args.length === 3) {
        throw new Error("a sound change names a volume, muted, or both");
    }
    return [...args, "--json"];
};
export const icOsSoundOutputsArgs = (): string[] => ["os", "sound", "outputs", "--json"];
export const icOsSoundOutputArgs = (id: number): string[] => ["os", "sound", "output", String(z.number().int().nonnegative().parse(id))];
export const icOsSoundInputsArgs = (): string[] => ["os", "sound", "inputs", "--json"];
export const icOsSoundInputArgs = (id: number): string[] => ["os", "sound", "input", String(z.number().int().nonnegative().parse(id))];
// The microphone's own level and mute, as `sound set` is the speaker's. Answers with `sound inputs` after.
export const icOsSoundSetInputArgs = (change: { readonly volume?: number; readonly muted?: boolean }): string[] => {
    const [os, sound, , ...flags] = icOsSoundSetArgs(change);
    return [String(os), String(sound), "set-input", ...flags];
};
export const icOsSoundEffectsArgs = (): string[] => ["os", "sound", "effects", "--json"];
// At least one of the three. Answers with all of them after.
export const icOsSoundSetEffectsArgs = (change: IntenticOsSoundEffectsChange): string[] => {
    const flags = (["fuller", "even", "surround"] as const).flatMap((effect) =>
        change[effect] === undefined ? [] : [`--${effect}`, change[effect] ? "on" : "off"],
    );
    if (flags.length === 0) {
        throw new Error("a change of the sound's effects names one of them");
    }
    return ["os", "sound", "set-effects", ...flags, "--json"];
};

export const icOsDisplayListArgs = (): string[] => ["os", "display", "list", "--json"];
export const icOsDisplaySetArgs = (output: string, change: { readonly mode?: IntenticOsDisplayMode; readonly scale?: number }): string[] => {
    const args = ["os", "display", "set", IntenticOsDisplayNameSchema.parse(output)];
    if (change.mode !== undefined) {
        args.push("--mode", displayModeArg(IntenticOsDisplayModeSchema.parse(change.mode)));
    }
    if (change.scale !== undefined) {
        args.push("--scale", String(IntenticOsScaleSchema.parse(change.scale)));
    }
    if (args.length === 4) {
        throw new Error("a display change names a mode, a scale, or both");
    }
    return args;
};

/** `ic os display arrange`: ic puts screens that lie over each other or apart edge to edge. */
export const icOsDisplayArrangeArgs = (spots: readonly IntenticOsDisplaySpot[]): string[] => {
    if (spots.length === 0) {
        throw new Error("an arrangement names a screen and where it stands");
    }
    return ["os", "display", "arrange", ...spots.map((spot) => IntenticOsDisplaySpotSchema.parse(spot)).map(({ output, x, y }) => `${output}:${x},${y}`)];
};

export const icOsKeyboardStatusArgs = (): string[] => ["os", "keyboard", "status", "--json"];
export const icOsKeyboardLayoutsArgs = (): string[] => ["os", "keyboard", "layouts", "--json"];
export const icOsKeyboardSetArgs = (layout: string, variant?: string): string[] => [
    "os",
    "keyboard",
    "set",
    IntenticOsXkbNameSchema.parse(layout),
    ...(variant === undefined ? [] : ["--variant", IntenticOsXkbNameSchema.parse(variant)]),
];

export const icOsDrivesListArgs = (): string[] => ["os", "drives", "list", "--json"];
/** Copy a drive into a sandbox: everything on it, or only the folder or file `from` names (from the drive's top); into
 *  `path` inside the sandbox's /work, else a new folder in /work/Imports. */
export const icOsDriveImportArgs = (device: string, sandbox: string, path?: string, from?: string): string[] => [
    "os",
    "drives",
    "import",
    IntenticOsBlockDeviceSchema.parse(device),
    "--to",
    IntenticOsSandboxSlugSchema.parse(sandbox),
    ...(path === undefined ? [] : ["--path", IntenticOsImportPathSchema.parse(path)]),
    ...(from === undefined ? [] : ["--from", IntenticOsDrivePathSchema.parse(from)]),
    "--json",
];
/** One folder of a drive: its top, or `path` inside it. */
export const icOsDriveFilesArgs = (device: string, path?: string): string[] => [
    "os",
    "drives",
    "files",
    IntenticOsBlockDeviceSchema.parse(device),
    ...(path === undefined ? [] : ["--path", IntenticOsDrivePathSchema.parse(path)]),
    "--json",
];
export const icOsDriveEjectArgs = (device: string): string[] => ["os", "drives", "eject", IntenticOsBlockDeviceSchema.parse(device)];

// THE DISK'S RECOVERY KEY (2026-12-07). An encrypted install makes a key that opens the disk without this machine, and
// keeps it for the owner. `ic os recovery show --json` reads it for root; anyone else is shown it on the machine's own
// screen, and is answered with no JSON. `recoveryKeys` is empty where the disk is not encrypted. `volume` is the partition
// it opens.
export const IntenticOsRecoveryKeySchema = z.object({
    volume: z.string().nullable(),
    // Eight groups of eight modhex letters.
    key: z.string().regex(/^[a-z]{8}(-[a-z]{8}){7}$/),
});
export const IntenticOsRecoverySchema = z.object({ recoveryKeys: z.array(IntenticOsRecoveryKeySchema) });
export type IntenticOsRecovery = z.infer<typeof IntenticOsRecoverySchema>;
