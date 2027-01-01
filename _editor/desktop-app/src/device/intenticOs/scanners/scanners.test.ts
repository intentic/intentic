import "@intentic/testing/dom";
import { freshImport, waitFor } from "@intentic/testing/bun";
import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { registerDesktopCatalog } from "../../../i18n";
import type { OsLogin, OsNearbyScanners, OsScanEnd, OsScanTable } from "../../../osSettings";
import { example, GOLDEN } from "../golden.testing";
import { osQuestion } from "../system";

// What is near comes as the list changes, one that knows its people is asked again with a name and a password, and the
// pages are the app's: what lies there is what it says, whoever scanned it. The app is Tauri's own IPC mock.

const near = example(GOLDEN.nearbyScanners).scanners;
const office = example(GOLDEN.scanner);
const page = (id: number): OsScanTable[`pages`][number] => ({ id, width: 2480, height: 3508, dpi: 300 });
const EMPTY: OsScanTable = { pages: [], scanning: false, saved: [] };
const MARTA: OsLogin = { user: `marta`, password: `harbor` };

let calls: [string, unknown][] = [];
let looks: { readonly seen: unknown; readonly answer: (near: OsNearbyScanners) => void }[] = [];
let lying: OsScanTable = EMPTY;
let ended: OsScanEnd = { problem: null, reason: null };
let refuse: string | undefined;
/** The password the scanner asks for. */
let wants: string | undefined;

beforeAll(registerDesktopCatalog);
beforeEach(() => {
    calls = [];
    looks = [];
    lying = EMPTY;
    ended = { problem: null, reason: null };
    refuse = undefined;
    wants = undefined;
    mockIPC(
        (command, args) => {
            calls.push([command, args]);
            if (command === `os_scanners_look`) {
                // SAFETY: what osSettings.ts sends with this command.
                const { seen } = args as { seen: number | null };
                return new Promise((answer) => looks.push({ seen, answer }));
            }
            if (command === `os_scanners_table`) {
                return lying;
            }
            if (refuse !== undefined) {
                return Promise.reject(refuse);
            }
            if (command === `os_scanners_show`) {
                // SAFETY: as above.
                const { login } = args as { login: OsLogin | null };
                return wants === undefined || login?.password === wants ? office : null;
            }
            return command === `os_scanners_scan` ? ended : null;
        },
        { shouldMockEvents: true },
    );
});
afterEach(() => clearMocks());

const load = () => freshImport<typeof import("./scanners")>("./scanners", import.meta.url);
const asked = (command: string): unknown[] => calls.filter(([each]) => each === command).map(([, args]) => args);

it(`shows what is near as the list changes, asks no more once it is closed, and says so to the app`, async () => {
    const { lookForScanners, lookingForScanners, nearbyScanners, stopLookingForScanners } = await load();
    const looking = lookForScanners();
    await waitFor(() => expect(looks).toHaveLength(1));
    looks[0]?.answer({ turn: 1, scanners: near.slice(0, 1), looking: true });
    await waitFor(() => expect(looks.map((look) => look.seen)).toEqual([null, 1]));
    // Nothing new: what is there stays.
    looks[1]?.answer({ turn: 1, scanners: null, looking: true });
    await waitFor(() => expect(looks).toHaveLength(3));
    expect(nearbyScanners.value).toEqual(near.slice(0, 1));
    looks[2]?.answer({ turn: 2, scanners: near, looking: true });
    await waitFor(() => expect(nearbyScanners.value).toEqual(near));
    expect(lookingForScanners.value).toBe(true);
    await waitFor(() => expect(looks).toHaveLength(4));
    stopLookingForScanners();
    looks[3]?.answer({ turn: 3, scanners: near, looking: true });
    await looking;
    expect(nearbyScanners.value).toEqual([]);
    expect(lookingForScanners.value).toBe(false);
    expect(looks).toHaveLength(4);
    expect(asked(`os_scanners_look_end`)).toHaveLength(1);
});

it(`keeps what it found when the looking is over`, async () => {
    const { lookForScanners, lookingForScanners, nearbyScanners } = await load();
    const looking = lookForScanners();
    await waitFor(() => expect(looks).toHaveLength(1));
    looks[0]?.answer({ turn: 1, scanners: near, looking: false });
    await looking;
    expect(nearbyScanners.value).toEqual(near);
    expect(lookingForScanners.value).toBe(false);
});

it(`asks for a name and a password where a scanner wants them, and does not ask twice`, async () => {
    const { closeScanner, openScanner, openTo, scanNow } = await load();
    const scanner = example(near, 2);
    const { address, name } = scanner;
    wants = MARTA.password;
    await openTo(scanner);
    expect(openScanner.value).toEqual({ address, name, busy: false, asks: { wrong: false } });
    await openTo(scanner, { user: `marta`, password: `pier` });
    expect(openScanner.value).toEqual({ address, name, busy: false, asks: { wrong: true } });
    await openTo(scanner, MARTA);
    expect(openScanner.value).toEqual({ address, name, busy: false, can: office });
    await scanNow();
    expect(asked(`os_scanners_scan`)).toEqual([{ address, options: { source: `feeder`, color: true, dpi: 300, paper: `iso_a4_210x297mm` }, login: MARTA }]);
    closeScanner();
    await openTo(scanner);
    expect(openScanner.value?.can).toEqual(office);

    // They were changed meanwhile.
    ended = { problem: `sign-in`, reason: null };
    await scanNow();
    expect(openScanner.value).toEqual({ address, name, busy: false, asks: { wrong: true } });
});

it(`closes one that does not answer, and says why`, async () => {
    const { openScanner, openTo, scannerError } = await load();
    const scanner = example(near);
    refuse = `HP ENVY 5530 does not answer.`;
    await openTo(scanner);
    expect(openScanner.value).toBeUndefined();
    expect(scannerError.value).toEqual({ what: `show`, name: scanner.name, reason: refuse });
});

it(`says what ended a scan early, but nothing of one the reader stopped`, async () => {
    const { openTo, scanEnded, scanNow } = await load();
    await openTo(example(near));
    ended = { problem: `jam`, reason: null };
    await scanNow();
    expect(scanEnded.value).toEqual(ended);
    ended = { problem: `stopped`, reason: null };
    await scanNow();
    expect(scanEnded.value).toBeUndefined();
});

it(`follows what lies on the table from before this window was open, and counts what is in no file`, async () => {
    const { followTable, scanNow, table, unsaved, openTo } = await load();
    lying = { ...EMPTY, pages: [page(4)] };
    await followTable();
    expect(table.value.pages).toEqual([page(4)]);
    expect(unsaved.value).toBe(1);
    await openTo(example(near));
    await emit(`desktop://os-scanned`, { pages: [page(4), page(5)], scanning: true, saved: [] });
    await waitFor(() => expect(unsaved.value).toBe(2));
    // One at a time.
    await scanNow();
    expect(asked(`os_scanners_scan`)).toEqual([]);
    await emit(`desktop://os-scanned`, { pages: [page(4), page(5)], scanning: false, saved: [`Scan.pdf`] });
    await waitFor(() => expect(unsaved.value).toBe(0));
});

it(`asks before it throws away pages that are in no file, and not about ones that are`, async () => {
    const { followTable, throwPages } = await load();
    lying = { ...EMPTY, pages: [page(1), page(2)] };
    await followTable();
    const throwing = throwPages();
    await waitFor(() => expect(osQuestion.value?.title).toBe(`Discard 2 pages?`));
    osQuestion.value?.answer(false);
    await throwing;
    expect(asked(`os_scanners_throw`)).toEqual([]);
    lying = { ...lying, saved: [`Scan.pdf`] };
    await followTable();
    await throwPages();
    expect(asked(`os_scanners_throw`)).toEqual([{ id: null }]);
});

it(`saves under the time, and says why it could not`, async () => {
    const { savePages, saving, scannerError } = await load();
    const first = savePages(`pdf`);
    expect(saving.value).toBe(`pdf`);
    // Pressed twice.
    await savePages(`pictures`);
    await first;
    expect(saving.value).toBeUndefined();
    expect(asked(`os_scanners_save`)).toEqual([{ name: expect.stringMatching(/^Scan \d{4}-\d\d-\d\d \d\d\.\d\d$/), kind: `pdf` }]);
    refuse = `No space left on device`;
    await savePages(`pictures`);
    expect(scannerError.value).toEqual({ what: `save`, name: ``, reason: refuse });
});
