import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import {
    type IntenticOsStatus,
    IntenticOsDisplayListSchema,
    IntenticOsDriveFilesSchema,
    IntenticOsDriveImportSchema,
    IntenticOsDrivesSchema,
    IntenticOsKeyboardLayoutsSchema,
    IntenticOsKeyboardStatusSchema,
    IntenticOsNetworkStatusSchema,
    IntenticOsSoundEffectsSchema,
    IntenticOsSoundInputsSchema,
    IntenticOsSoundOutputsSchema,
    IntenticOsSoundStatusSchema,
    IntenticOsWifiListSchema,
} from "@intentic/sandbox-contract/schemas/intentic-os";
import { IntenticOsTimeZonesSchema } from "@intentic/sandbox-contract/schemas/intentic-os-clock";
import { IntenticOsGamesSchema } from "@intentic/sandbox-contract/schemas/intentic-os-games";
import { IntenticOsPowerStateSchema } from "@intentic/sandbox-contract/schemas/intentic-os-power";
import { IntenticOsPointerStatusSchema } from "@intentic/sandbox-contract/schemas/intentic-os-pointer";
import {
    IntenticOsNearbyPrintersSchema,
    IntenticOsPrintedSchema,
    IntenticOsPrintersSchema,
} from "@intentic/sandbox-contract/schemas/intentic-os-printers";
import { IntenticOsNearbyScannersSchema, IntenticOsScannerSchema } from "@intentic/sandbox-contract/schemas/intentic-os-scanners";
import { IntenticOsUsageSchema } from "@intentic/sandbox-contract/schemas/intentic-os-usage";
import type { ZodType } from "zod";

// The contract's examples of what `ic os` prints for this computer's settings (_shared/sandbox-contract/golden/
// intentic-os.json), read through the contract's own schemas: what the app's os_settings.rs reads field for field, and
// what System settings and the bar's panels are tested against.

// SAFETY: the golden is this repository's own file; each answer is read through its schema below, which fails on any
// field it lacks.
const raw = JSON.parse(readFileSync(join(repoRoot(import.meta.url), `_shared/sandbox-contract/golden/intentic-os.json`), `utf8`)) as Record<
    string,
    unknown
>;
const read = <T>(key: string, schema: ZodType<T>): T[] => schema.array().parse(raw[key]);

export const GOLDEN = {
    networkStatus: read(`networkStatus`, IntenticOsNetworkStatusSchema),
    wifiList: read(`wifiList`, IntenticOsWifiListSchema),
    soundStatus: read(`soundStatus`, IntenticOsSoundStatusSchema),
    soundOutputs: read(`soundOutputs`, IntenticOsSoundOutputsSchema),
    soundEffects: read(`soundEffects`, IntenticOsSoundEffectsSchema),
    soundInputs: read(`soundInputs`, IntenticOsSoundInputsSchema),
    displayList: read(`displayList`, IntenticOsDisplayListSchema),
    keyboardStatus: read(`keyboardStatus`, IntenticOsKeyboardStatusSchema),
    keyboardLayouts: read(`keyboardLayouts`, IntenticOsKeyboardLayoutsSchema),
    pointerStatus: read(`pointerStatus`, IntenticOsPointerStatusSchema),
    gamesStatus: read(`gamesStatus`, IntenticOsGamesSchema),
    printers: read(`printers`, IntenticOsPrintersSchema),
    nearbyPrinters: read(`nearbyPrinters`, IntenticOsNearbyPrintersSchema),
    printed: read(`printed`, IntenticOsPrintedSchema),
    nearbyScanners: read(`nearbyScanners`, IntenticOsNearbyScannersSchema),
    scanner: read(`scanner`, IntenticOsScannerSchema),
    powerState: read(`powerState`, IntenticOsPowerStateSchema),
    timeZones: read(`timeZones`, IntenticOsTimeZonesSchema),
    usage: read(`usage`, IntenticOsUsageSchema),
    drives: read(`drives`, IntenticOsDrivesSchema),
    driveImport: read(`driveImport`, IntenticOsDriveImportSchema),
    driveFiles: read(`driveFiles`, IntenticOsDriveFilesSchema),
};

/** The one example at `index` of a golden list: a test reading past the end is a test wrong about the golden. */
export const example = <T>(list: readonly T[], index = 0): T => {
    const found = list[index];
    if (found === undefined) {
        throw new Error(`the golden has no example ${index}`);
    }
    return found;
};

/** What `ic os status --json` prints for a computer that booted what it runs, a version kept to go back to. */
export const BOOTED: IntenticOsStatus = {
    os: `intentic-os`,
    edition: `desktop`,
    version: `2026.10.13.0`,
    channel: `stable`,
    image: `https://intentic.dev/os/system:stable`,
    booted: { image: `https://intentic.dev/os/system:stable`, version: `2026.10.13.0`, digest: `sha256:a`, timestamp: null },
    staged: null,
    rollback: { image: `https://intentic.dev/os/system:stable`, version: `2026.10.06.0`, digest: `sha256:b`, timestamp: null },
    rollbackQueued: false,
    rebootRequired: false,
    health: { verdict: `green`, failed: [] },
    isolation: `auto`,
    vmRuntime: true,
    failedUpdate: null,
    keyKept: true,
};

/** The same with a newer version downloaded, waiting for the restart. */
export const STAGED: IntenticOsStatus = {
    ...BOOTED,
    staged: { image: `https://intentic.dev/os/system:stable`, version: `2026.10.20.0`, digest: `sha256:c`, timestamp: null },
    rebootRequired: true,
};
