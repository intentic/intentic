import "@intentic/testing/dom";
import { freshImport, waitFor } from "@intentic/testing/bun";
import type { IntenticOsNearbyPrinters, IntenticOsPrinters } from "@intentic/sandbox-contract/schemas/intentic-os-printers";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { registerDesktopCatalog } from "../../../i18n";
import type { OsLogin } from "../../../osSettings";
import { example, GOLDEN } from "../golden.testing";
import { absent } from "../reading";
import { osQuestion } from "../system";

// What is added and what is near are read apart: a find that was added is no find any more, whatever a look that began
// before says. The app is Tauri's own IPC mock; a look answers when the test says its seconds are over.

const added = example(GOLDEN.printers);
const near = example(GOLDEN.nearbyPrinters);

let calls: [string, unknown][] = [];
let status: IntenticOsPrinters | null = added;
let looks: { readonly end: (found: IntenticOsNearbyPrinters) => void; readonly fail: (reason: string) => void }[] = [];
let refuse: string | undefined;
/** The password every printer here asks for; none asks for one without it. */
let wants: string | undefined;

beforeAll(registerDesktopCatalog);
beforeEach(() => {
    calls = [];
    status = added;
    looks = [];
    refuse = undefined;
    wants = undefined;
    mockIPC((command, args) => {
        calls.push([command, args]);
        if (command === `os_printers_status`) {
            return status;
        }
        if (command === `os_printers_look`) {
            return new Promise((end, fail) => looks.push({ end, fail }));
        }
        if (refuse !== undefined) {
            return Promise.reject(refuse);
        }
        if (command === `os_printers_add` || command === `os_printers_sign_in`) {
            // SAFETY: what osSettings.ts sends with these two commands.
            const { login } = args as { login: OsLogin | null };
            return wants === undefined || login?.password === wants;
        }
        return command === `os_printers_test_page` ? example(GOLDEN.printed) : null;
    });
});
afterEach(() => clearMocks());

const load = () => freshImport<typeof import("./printers")>("./printers", import.meta.url);
const asked = (command: string): unknown[] => calls.filter(([each]) => each === command).map(([, args]) => args);
const unadded = { printers: near.printers.map((printer) => ({ ...printer, added: false })) };

it(`looks again and again while the section is open, a short look first, and no more once it is closed`, async () => {
    const { lookForPrinters, lookingForPrinters, nearbyPrinters, stopLookingForPrinters } = await load();
    const looking = lookForPrinters();
    expect(lookingForPrinters.value).toBe(true);
    await waitFor(() => expect(looks).toHaveLength(1));
    looks[0]?.end(near);
    await waitFor(() => expect(asked(`os_printers_look`)).toEqual([{ seconds: 4 }, { seconds: 10 }]));
    // Two of the four are added already.
    expect(nearbyPrinters.value.map((printer) => printer.name)).toEqual([`Ricoh IM C3000`, `Kyocera FS-1040`]);
    stopLookingForPrinters();
    expect(nearbyPrinters.value).toEqual([]);
    looks[1]?.end(near);
    await looking;
    expect(looks).toHaveLength(2);
    expect(nearbyPrinters.value).toEqual([]);
    expect(lookingForPrinters.value).toBe(false);
});

it(`says why it could not look, and stops`, async () => {
    const { lookError, lookForPrinters, lookingForPrinters } = await load();
    const looking = lookForPrinters();
    await waitFor(() => expect(looks).toHaveLength(1));
    looks[0]?.fail(`the printing service is not running`);
    await looking;
    expect(lookError.value).toBe(`the printing service is not running`);
    expect(lookingForPrinters.value).toBe(false);
});

it(`takes a find off the list once it is added, though the look under way does not know, until it is removed`, async () => {
    const { addingPrinter, addPrinter, lookForPrinters, nearbyPrinters, printers, removePrinter, stopLookingForPrinters } = await load();
    const laser = example(unadded.printers);
    const looking = lookForPrinters();
    await waitFor(() => expect(looks).toHaveLength(1));
    looks[0]?.end(unadded);
    await waitFor(() => expect(nearbyPrinters.value).toHaveLength(4));
    const adding = addPrinter(laser.address, laser.name);
    expect(addingPrinter.value).toBe(laser.address);
    // One at a time.
    expect(await addPrinter(`192.168.1.9`, `192.168.1.9`)).toBe(false);
    expect(await adding).toBe(true);
    expect(addingPrinter.value).toBeUndefined();
    expect(asked(`os_printers_add`)).toEqual([{ address: laser.address, login: null }]);
    expect(printers.value).toEqual(added);
    looks[1]?.end(unadded);
    await waitFor(() => expect(looks).toHaveLength(3));
    expect(nearbyPrinters.value.map((printer) => printer.name)).not.toContain(laser.name);
    await removePrinter(example(added.printers, 1));
    expect(asked(`os_printers_remove`)).toEqual([{ id: `brother-hl-2030` }]);
    expect(nearbyPrinters.value.map((printer) => printer.name)).toContain(laser.name);
    stopLookingForPrinters();
    looks[2]?.end(unadded);
    await looking;
});

it(`says a refusal in ic's words, and reads the printers again either way`, async () => {
    const { loadPrinters, preferPrinter, printerError, printers, removePrinter } = await load();
    await loadPrinters();
    expect(printers.value).toEqual(added);
    const laser = example(added.printers, 1);
    refuse = `Brother HL-2030 is plugged in. Unplug it first.`;
    await removePrinter(laser);
    expect(printerError.value).toEqual({ what: `remove`, name: `Brother HL-2030`, reason: refuse });
    refuse = undefined;
    await preferPrinter(laser);
    expect(printerError.value).toBeUndefined();
    expect(asked(`os_printers_prefer`)).toEqual([{ id: `brother-hl-2030` }]);
    expect(asked(`os_printers_status`)).toHaveLength(3);
});

it(`asks before it removes one that something still waits for, and counts nothing that failed`, async () => {
    const { removePrinter } = await load();
    const office = example(added.printers);
    const removing = removePrinter(office);
    await waitFor(() => expect(osQuestion.value?.title).toBe(`Remove HP OfficeJet Pro 9010?`));
    expect(osQuestion.value?.body).toBe(`2 documents still wait for it and won't be printed.`);
    osQuestion.value?.answer(false);
    await removing;
    expect(asked(`os_printers_remove`)).toEqual([]);
    await removePrinter({ ...office, jobs: office.jobs.filter((job) => job.failed !== null) });
    expect(asked(`os_printers_remove`)).toEqual([{ id: office.id }]);
});

it(`says that one that failed could not be taken off the list, where one that waits could not be cancelled`, async () => {
    const { cancelPrint, printerError } = await load();
    refuse = `The printing service is not running.`;
    const said: unknown[] = [];
    for (const job of example(added.printers).jobs.slice(1)) {
        await cancelPrint(job);
        said.push(printerError.value);
    }
    expect(said).toEqual([
        { what: `cancel`, name: `Boarding pass`, reason: refuse },
        { what: `remove`, name: `Lease.pdf`, reason: refuse },
    ]);
    expect(asked(`os_printers_cancel`)).toEqual([{ job: 13 }, { job: 14 }]);
});

it(`asks for a name and a password where a printer wants them, again after wrong ones, and adds it with the right ones`, async () => {
    const { addPrinter, lookForPrinters, nearbyPrinters, printerError, signingIn, stopLookingForPrinters, stopSigningIn } = await load();
    const office = example(near.printers, 3);
    const looking = lookForPrinters();
    await waitFor(() => expect(looks).toHaveLength(1));
    looks[0]?.end(near);
    await waitFor(() => expect(nearbyPrinters.value).toContainEqual(office));
    wants = `harbor`;
    expect(await addPrinter(office.address, office.name)).toBe(false);
    expect(signingIn.value).toEqual({ to: office.address, wrong: false });
    // Not a failure: it is still to be answered, and still a find.
    expect(printerError.value).toBeUndefined();
    expect(nearbyPrinters.value).toContainEqual(office);
    expect(await addPrinter(office.address, office.name, { user: `marta`, password: `pier` })).toBe(false);
    expect(signingIn.value).toEqual({ to: office.address, wrong: true });
    expect(await addPrinter(office.address, office.name, { user: `marta`, password: `harbor` })).toBe(true);
    expect(signingIn.value).toBeUndefined();
    expect(nearbyPrinters.value).not.toContainEqual(office);
    expect(asked(`os_printers_add`)).toHaveLength(3);
    stopSigningIn();
    stopLookingForPrinters();
    looks[1]?.end(near);
    await looking;
});

it(`signs in to one that is added, and keeps asking while it refuses`, async () => {
    const { askToSignIn, printerError, signingIn, signingInTo, signInTo } = await load();
    const office = example(added.printers);
    wants = `harbor`;
    askToSignIn(office.id);
    expect(signingIn.value).toEqual({ to: office.id, wrong: false });
    const signing = signInTo(office, { user: `marta`, password: `pier` });
    expect(signingInTo.value).toBe(office.id);
    await signing;
    expect(signingInTo.value).toBeUndefined();
    expect(signingIn.value).toEqual({ to: office.id, wrong: true });
    await signInTo(office, { user: `marta`, password: `harbor` });
    expect(signingIn.value).toBeUndefined();
    expect(asked(`os_printers_sign_in`)).toEqual([
        { id: office.id, login: { user: `marta`, password: `pier` } },
        { id: office.id, login: { user: `marta`, password: `harbor` } },
    ]);
    // What did not work at all is said, and the form stays.
    refuse = `HP OfficeJet Pro 9010 does not answer.`;
    askToSignIn(office.id);
    await signInTo(office, { user: `marta`, password: `harbor` });
    expect(printerError.value).toEqual({ what: `signIn`, name: office.name, reason: refuse });
    expect(signingIn.value).toEqual({ to: office.id, wrong: false });
});

it(`has none on a system from before printers, which hides the section`, async () => {
    const { loadPrinters, printers } = await load();
    status = null;
    await loadPrinters();
    expect(printers.value).toBeUndefined();
    expect(absent.has(`printers`)).toBe(true);
    status = added;
    await loadPrinters();
    expect(absent.has(`printers`)).toBe(false);
});
