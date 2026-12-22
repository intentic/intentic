import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import {
    IntenticOsDisplayListSchema,
    IntenticOsDriveFilesSchema,
    IntenticOsDriveImportProgressSchema,
    IntenticOsDriveImportSchema,
    IntenticOsDrivesSchema,
    IntenticOsKeyboardLayoutsSchema,
    IntenticOsKeyboardStatusSchema,
    IntenticOsNetworkStatusSchema,
    IntenticOsSoundInputsSchema,
    IntenticOsSoundOutputsSchema,
    IntenticOsSoundStatusSchema,
    IntenticOsWifiListSchema,
} from "@intentic/sandbox-contract/schemas/intentic-os";
import { IntenticOsClockStatusSchema, IntenticOsTimeZonesSchema } from "@intentic/sandbox-contract/schemas/intentic-os-clock";
import { IntenticOsPointerStatusSchema } from "@intentic/sandbox-contract/schemas/intentic-os-pointer";

// The contract's examples of what `ic os` prints for this computer's settings (_shared/sandbox-contract/golden/
// intentic-os.json), read through the contract's own schemas: what the app's os_settings.rs reads field for field, and
// what System settings and the bar's panels are tested against.

/** The golden's lists this module reads, each still to be read through its schema. */
interface Golden {
    readonly networkStatus: unknown;
    readonly wifiList: unknown;
    readonly soundStatus: unknown;
    readonly soundOutputs: unknown;
    readonly soundInputs: unknown;
    readonly displayList: unknown;
    readonly keyboardStatus: unknown;
    readonly keyboardLayouts: unknown;
    readonly pointerStatus: unknown;
    readonly clockStatus: unknown;
    readonly timeZones: unknown;
    readonly drives: unknown;
    readonly driveImportProgress: unknown;
    readonly driveImport: unknown;
    readonly driveFiles: unknown;
}

// SAFETY: the golden is this repository's own file; each answer is read through its schema below, which fails on any
// field it lacks.
const raw = JSON.parse(readFileSync(join(repoRoot(import.meta.url), `_shared/sandbox-contract/golden/intentic-os.json`), `utf8`)) as Golden;

export const GOLDEN = {
    networkStatus: IntenticOsNetworkStatusSchema.array().parse(raw.networkStatus),
    wifiList: IntenticOsWifiListSchema.array().parse(raw.wifiList),
    soundStatus: IntenticOsSoundStatusSchema.array().parse(raw.soundStatus),
    soundOutputs: IntenticOsSoundOutputsSchema.array().parse(raw.soundOutputs),
    soundInputs: IntenticOsSoundInputsSchema.array().parse(raw.soundInputs),
    displayList: IntenticOsDisplayListSchema.array().parse(raw.displayList),
    keyboardStatus: IntenticOsKeyboardStatusSchema.array().parse(raw.keyboardStatus),
    keyboardLayouts: IntenticOsKeyboardLayoutsSchema.array().parse(raw.keyboardLayouts),
    pointerStatus: IntenticOsPointerStatusSchema.array().parse(raw.pointerStatus),
    clockStatus: IntenticOsClockStatusSchema.array().parse(raw.clockStatus),
    timeZones: IntenticOsTimeZonesSchema.array().parse(raw.timeZones),
    drives: IntenticOsDrivesSchema.array().parse(raw.drives),
    driveImportProgress: IntenticOsDriveImportProgressSchema.array().parse(raw.driveImportProgress),
    driveImport: IntenticOsDriveImportSchema.array().parse(raw.driveImport),
    driveFiles: IntenticOsDriveFilesSchema.array().parse(raw.driveFiles),
};

/** The one example at `index` of a golden list: a test reading past the end is a test wrong about the golden. */
export const example = <T>(list: readonly T[], index = 0): T => {
    const found = list[index];
    if (found === undefined) {
        throw new Error(`the golden has no example ${index}`);
    }
    return found;
};
