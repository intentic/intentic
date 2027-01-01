import type { IntenticOsNearbyScanner, IntenticOsScanner } from "@intentic/sandbox-contract/schemas/intentic-os-scanners";
import { t } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import {
    onOsScanned,
    type OsLogin,
    type OsScanEnd,
    type OsScanTable,
    osScannersLook,
    osScannersLookEnd,
    osScannersOpen,
    osScannersSave,
    osScannersScan,
    osScannersShow,
    osScannersStop,
    osScannersTable,
    osScannersThrow,
} from "../../../osSettings";
import { agreed } from "../system";
import { fileName, type How, howFor } from "./scannerCard";

// SCANNERS (src-tauri/src/os_settings/scanners.rs runs `ic os scanners`), in the printers' section of System settings
// (../../../systemSettings/PrintersPane.vue): what is near, looked for while that section is open; the one that is open,
// with how it is to scan; and the pages that were scanned. The pages are the app's, which keeps them until they are saved or
// thrown away, so closing System settings on them loses nothing.

/** What did not work, in ic's words. */
export const scannerError = ref<{ readonly what: `look` | `show` | `scan` | `save` | `open`; readonly name: string; readonly reason: string } | undefined>(
    undefined,
);
const attempt = async (what: NonNullable<typeof scannerError.value>[`what`], name: string, make: () => Promise<unknown>): Promise<void> => {
    scannerError.value = undefined;
    try {
        await make();
    } catch (error) {
        scannerError.value = { what, name, reason: String(error) };
    }
};

/* LOOKING. */

export const nearbyScanners = ref<readonly IntenticOsNearbyScanner[]>([]);
export const lookingForScanners = ref(false);
let lookedFor = 0;

/** Shows what is near from now on, until the reader is done or some minutes are over. */
export const lookForScanners = async (): Promise<void> => {
    lookedFor += 1;
    const mine = lookedFor;
    const isMine = (): boolean => mine === lookedFor;
    lookingForScanners.value = true;
    let seen: number | null = null;
    await attempt(`look`, ``, async () => {
        while (isMine()) {
            // Answered when the list is another than the one seen.
            const near = await osScannersLook(seen);
            if (!isMine()) {
                return;
            }
            nearbyScanners.value = near.scanners ?? nearbyScanners.value;
            seen = near.turn;
            if (!near.looking) {
                return;
            }
        }
    });
    if (isMine()) {
        lookingForScanners.value = false;
    }
};

export const stopLookingForScanners = (): void => {
    lookedFor += 1;
    lookingForScanners.value = false;
    nearbyScanners.value = [];
    void osScannersLookEnd();
};

/* THE ONE THAT IS OPEN. */

/** `asks`: it wants a name and a password; `can` once it said what it can do. */
export interface OpenScanner {
    readonly address: string;
    readonly name: string;
    readonly busy: boolean;
    readonly asks?: { readonly wrong: boolean } | undefined;
    readonly can?: IntenticOsScanner | undefined;
}
export const openScanner = ref<OpenScanner | undefined>(undefined);
/** How it is to scan, which the reader changes. */
export const how = ref<How>({ source: `glass`, color: true, dpi: 300, paper: `` });
/** What ended the last scan early. */
export const scanEnded = ref<OsScanEnd | undefined>(undefined);
// For as long as this window is: every request of such a scanner's wants them.
const logins = new Map<string, OsLogin>();

/** Asks it what it can do, with a name and a password where it wanted them. */
export const openTo = async ({ address, name }: Pick<IntenticOsNearbyScanner, `address` | `name`>, login = logins.get(address)): Promise<void> => {
    const asked: OpenScanner = { address, name, busy: true, asks: openScanner.value?.address === address ? openScanner.value.asks : undefined };
    openScanner.value = asked;
    scanEnded.value = undefined;
    await attempt(`show`, name, async () => {
        const can = await osScannersShow(address, login);
        if (openScanner.value?.address !== address) {
            return;
        }
        if (can === null) {
            logins.delete(address);
            openScanner.value = { address, name, busy: false, asks: { wrong: login !== undefined } };
            return;
        }
        if (login !== undefined) {
            logins.set(address, login);
        }
        how.value = howFor(can);
        openScanner.value = { address, name, busy: false, can };
    });
    // It did not answer.
    if (openScanner.value?.address === address && openScanner.value.busy) {
        openScanner.value = undefined;
    }
};
export const closeScanner = (): void => {
    openScanner.value = undefined;
    scanEnded.value = undefined;
};

/* THE PAGES. */

const NOTHING: OsScanTable = { pages: [], scanning: false, saved: [] };
export const table = ref<OsScanTable>(NOTHING);
/** How many would be lost with the app. */
export const unsaved = computed(() => (table.value.saved.length === 0 ? table.value.pages.length : 0));

let heard: Promise<unknown> | undefined;
/** Reads what lies there, and hears of every change from then on. */
export const followTable = async (): Promise<void> => {
    heard ??= onOsScanned((now) => (table.value = now));
    await heard;
    table.value = (await osScannersTable()) ?? NOTHING;
};

export const scanNow = async (): Promise<void> => {
    const open = openScanner.value;
    if (open?.can === undefined || table.value.scanning) {
        return;
    }
    const { address, name } = open;
    scanEnded.value = undefined;
    await attempt(`scan`, name, async () => {
        const end = await osScannersScan(address, { ...how.value }, logins.get(address));
        if (end.problem === `sign-in`) {
            // It took them a moment ago.
            logins.delete(address);
            openScanner.value = { address, name, busy: false, asks: { wrong: true } };
        } else if (end.problem !== `stopped`) {
            scanEnded.value = end;
        }
    });
};
export const stopScan = (): Promise<void> => attempt(`scan`, openScanner.value?.name ?? ``, osScannersStop);

export const throwPage = (id: number): Promise<void> => osScannersThrow(id);
/** Asked about first while they are in no file. */
export const throwPages = async (): Promise<void> => {
    const count = unsaved.value;
    const question = {
        title: t(`desktop.os.scanners.throwTitle`, { count }, count),
        body: t(`desktop.os.scanners.throwBody`),
        ok: t(`desktop.os.scanners.throw`),
        destructive: true,
    };
    if (count === 0 || (await agreed(question))) {
        await osScannersThrow();
    }
};

/** What they are being saved as. */
export const saving = ref<`pdf` | `pictures` | undefined>(undefined);
export const savePages = async (kind: `pdf` | `pictures`): Promise<void> => {
    if (saving.value !== undefined) {
        return;
    }
    saving.value = kind;
    await attempt(`save`, ``, () => osScannersSave(fileName(new Date()), kind));
    saving.value = undefined;
};
export const openSaved = (): Promise<void> => attempt(`open`, table.value.saved[0] ?? ``, osScannersOpen);
