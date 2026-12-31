import "@intentic/testing/dom";
import { freshImport, waitFor } from "@intentic/testing/bun";
import type { IntenticOsNearbyPrinters, IntenticOsPrinters } from "@intentic/sandbox-contract/schemas/intentic-os-printers";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { registerDesktopCatalog } from "../../../i18n";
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

beforeAll(registerDesktopCatalog);
beforeEach(() => {
    calls = [];
    status = added;
    looks = [];
    refuse = undefined;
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
    // Two of the three are added already.
    expect(nearbyPrinters.value.map((printer) => printer.name)).toEqual([`Kyocera FS-1040`]);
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
    await waitFor(() => expect(nearbyPrinters.value).toHaveLength(3));
    const adding = addPrinter(laser.address, laser.name);
    expect(addingPrinter.value).toBe(laser.address);
    // One at a time.
    expect(await addPrinter(`192.168.1.9`, `192.168.1.9`)).toBe(false);
    expect(await adding).toBe(true);
    expect(addingPrinter.value).toBeUndefined();
    expect(asked(`os_printers_add`)).toEqual([{ address: laser.address }]);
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
