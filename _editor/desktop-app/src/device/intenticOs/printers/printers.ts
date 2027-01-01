import type {
    IntenticOsNearbyPrinter,
    IntenticOsPrinter,
    IntenticOsPrinters,
    IntenticOsPrintJob,
} from "@intentic/sandbox-contract/schemas/intentic-os-printers";
import { t } from "@intentic/ui/i18n";
import { computed, reactive, ref } from "vue";
import {
    osPrintersAdd,
    osPrintersCancel,
    osPrintersLook,
    osPrintersPrefer,
    osPrintersRemove,
    osPrintersSignIn,
    osPrintersStatus,
    osPrintersTestPage,
    type OsLogin,
} from "../../../osSettings";
import { readInto } from "../reading";
import { agreed } from "../system";
import { foundOf, waitingOf } from "./printerCard";
import { drawTestPage } from "./testPage";

// PRINTERS (src-tauri/src/os_settings/printers.rs runs `ic os printers`), a section of System settings
// (../../../systemSettings/PrintersPane.vue): the ones added here and what waits on each, and what else is on the network
// and plugged in, looked for while that section is open and only then.

export const printers = ref<IntenticOsPrinters | undefined>(undefined);
export const printersError = ref<string | undefined>(undefined);
/** What did not work, in ic's words: with which printer, or for a cancel with which job. */
export const printerError = ref<
    { readonly what: `add` | `remove` | `prefer` | `cancel` | `test` | `signIn`; readonly name: string; readonly reason: string } | undefined
>(undefined);

/** Finds added since: a look that began before says otherwise. */
const addedHere = reactive(new Set<string>());

export const loadPrinters = async (): Promise<void> => {
    await readInto(`printers`, osPrintersStatus, printers, printersError);
    if (printers.value !== undefined) {
        printersError.value = undefined;
    }
};

const attempt = async (what: NonNullable<typeof printerError.value>[`what`], name: string, make: () => Promise<unknown>): Promise<boolean> => {
    printerError.value = undefined;
    try {
        await make();
        return true;
    } catch (error) {
        printerError.value = { what, name, reason: String(error) };
        return false;
    } finally {
        await loadPrinters();
    }
};

export const preferPrinter = ({ id, name }: IntenticOsPrinter): Promise<boolean> => attempt(`prefer`, name, () => osPrintersPrefer(id));

/** Asked about first where something still waits to be printed, which goes with it. */
export const removePrinter = async (printer: IntenticOsPrinter): Promise<void> => {
    const { id, name } = printer;
    const waiting = waitingOf(printer).length;
    const question = {
        title: t(`desktop.os.printers.removeTitle`, { name }),
        body: t(`desktop.os.printers.removeWaiting`, { count: waiting }, waiting),
        ok: t(`desktop.os.printers.remove`),
        destructive: true,
    };
    if (waiting > 0 && !(await agreed(question))) {
        return;
    }
    if (await attempt(`remove`, name, () => osPrintersRemove(id))) {
        // One that is still there is a find again.
        addedHere.clear();
    }
};

/** One that failed has nothing left to cancel: it is taken off the list. */
export const cancelPrint = ({ id, name, failed }: IntenticOsPrintJob): Promise<boolean> =>
    attempt(failed === null ? `cancel` : `remove`, name, () => osPrintersCancel(id));

export const printTestPage = (printer: IntenticOsPrinter): Promise<boolean> =>
    attempt(`test`, printer.name, async () => osPrintersTestPage(await drawTestPage(printer), { printer: printer.id, title: t(`desktop.os.printers.test.title`) }));

/* SIGNING IN. Some print only for those they know: one that is added asks then, one that was added asks when it forgets. */

/** Whose name and password are asked for: a find's or a typed address, or an added printer's id. `wrong`: it refused the last ones. */
export const signingIn = ref<{ readonly to: string; readonly wrong: boolean } | undefined>(undefined);
export const askToSignIn = (to: string): void => {
    signingIn.value = { to, wrong: false };
};
export const stopSigningIn = (): void => {
    signingIn.value = undefined;
};

/** Done where the printer let it in; else its name and password are asked for. */
const letIn = async (to: string, login: OsLogin | undefined, ask: () => Promise<boolean>): Promise<boolean> => {
    if (await ask()) {
        signingIn.value = undefined;
        return true;
    }
    signingIn.value = { to, wrong: login !== undefined };
    return false;
};

/** The printer that is being signed in to. */
export const signingInTo = ref<string | undefined>(undefined);
export const signInTo = async ({ id, name }: IntenticOsPrinter, login: OsLogin): Promise<void> => {
    if (signingInTo.value !== undefined) {
        return;
    }
    signingInTo.value = id;
    try {
        await attempt(`signIn`, name, () => letIn(id, login, () => osPrintersSignIn(id, login)));
    } finally {
        signingInTo.value = undefined;
    }
};

/* ADDING ONE. */

/** The address being added. */
export const addingPrinter = ref<string | undefined>(undefined);
/** `address` is a find's, or a host or an IP address the reader typed; whether it was added. */
export const addPrinter = async (address: string, name: string, login?: OsLogin): Promise<boolean> => {
    if (addingPrinter.value !== undefined) {
        return false;
    }
    addingPrinter.value = address;
    let added = false;
    try {
        await attempt(`add`, name, async () => {
            added = await letIn(address, login, () => osPrintersAdd(address, login));
            if (added) {
                addedHere.add(address);
            }
        });
        return added;
    } finally {
        addingPrinter.value = undefined;
    }
};

/* LOOKING. One look answers when its seconds are over, so the first is a short one, and what it missed comes with the next. */
const FIRST_LOOK_SECONDS = 4;
const LOOK_SECONDS = 10;
/** Some five minutes: a section left open asks the whole network no longer than that. */
const MOST_LOOKS = 30;

export const lookingForPrinters = ref(false);
export const lookError = ref<string | undefined>(undefined);
const found = ref<readonly IntenticOsNearbyPrinter[]>([]);
/** What is near and not added yet. */
export const nearbyPrinters = computed(() => found.value.filter((printer) => !printer.added && !addedHere.has(printer.address)));

let lookedFor = 0;

export const lookForPrinters = async (): Promise<void> => {
    lookedFor += 1;
    const mine = lookedFor;
    const isMine = (): boolean => mine === lookedFor;
    lookingForPrinters.value = true;
    lookError.value = undefined;
    let before: readonly IntenticOsNearbyPrinter[] = [];
    try {
        for (let looks = 0; looks < MOST_LOOKS && isMine(); looks += 1) {
            const { printers: now } = await osPrintersLook(looks === 0 ? FIRST_LOOK_SECONDS : LOOK_SECONDS);
            if (!isMine()) {
                return;
            }
            found.value = foundOf(found.value, before, now);
            before = now;
            // One plugged in meanwhile has added itself.
            await loadPrinters();
        }
    } catch (error) {
        if (isMine()) {
            lookError.value = String(error);
        }
    }
    if (isMine()) {
        lookingForPrinters.value = false;
    }
};

export const stopLookingForPrinters = (): void => {
    lookedFor += 1;
    lookingForPrinters.value = false;
    lookError.value = undefined;
    found.value = [];
};
