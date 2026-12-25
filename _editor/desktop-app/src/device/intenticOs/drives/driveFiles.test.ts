import "@intentic/testing/dom";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { IntenticOsDriveFiles } from "@intentic/sandbox-contract/schemas/intentic-os";
import { childOf, crumbsOf, driveBrowser, hiddenCount, parentOf, shownEntries } from "./driveFiles";
import { example, GOLDEN } from "../golden.testing";

// The contract's examples of `ic os drives files`: a stick's top with Windows' and macOS' own folders on it, and a
// camera card's photos beside a link.
const top = example(GOLDEN.driveFiles, 0);
const photos = example(GOLDEN.driveFiles, 1);

it(`goes in by name and back up to the top, each step a press away`, () => {
    expect([childOf(``, `DCIM`), childOf(`DCIM`, `100CANON`)]).toEqual([`DCIM`, `DCIM/100CANON`]);
    expect([`DCIM/100CANON`, `DCIM`, ``].map(parentOf)).toEqual([`DCIM`, ``, undefined]);
    expect(crumbsOf(`DCIM/100CANON`, `CANON_DC`)).toEqual([
        { name: `CANON_DC`, path: `` },
        { name: `DCIM`, path: `DCIM` },
        { name: `100CANON`, path: `DCIM/100CANON` },
    ]);
});

it(`hides what Windows and macOS keep on a stick until asked`, () => {
    expect(shownEntries(top.entries, false).map((entry) => entry.name)).toEqual([`DCIM`, `Documents`, `budget 2026.xlsx`, `README.txt`]);
    expect([shownEntries(top.entries, true).length, hiddenCount(top.entries)]).toEqual([6, 2]);
});

describe(`looking through a drive`, () => {
    let paths: unknown[] = [];
    let answer: () => IntenticOsDriveFiles | Promise<IntenticOsDriveFiles> = () => top;

    beforeEach(() => {
        paths = [];
        answer = () => top;
        mockIPC((_command, args) => {
            // SAFETY: os_drive_files is the one command invoked, with a plain object of named arguments.
            paths.push((args as { path: unknown }).path);
            return answer();
        });
    });
    afterEach(() => clearMocks());

    it(`keeps the folder it showed when the next cannot be read, and says why in ic's words`, async () => {
        const browser = driveBrowser(`/dev/sda1`);
        expect(await browser.go(``)).toBe(true);
        answer = () => {
            throw new Error(`DCIM/x leads off the drive`);
        };
        expect(await browser.go(`DCIM/x`)).toBe(false);
        expect(browser.listing.value).toEqual(top);
        expect(browser.trouble.value).toContain(`leads off the drive`);
        answer = () => photos;
        await browser.go(`DCIM/100CANON`);
        expect([browser.listing.value, browser.trouble.value, browser.loading.value]).toEqual([photos, undefined, false]);
        // The top is asked for with no path.
        expect(paths).toEqual([null, `DCIM/x`, `DCIM/100CANON`]);
    });

    it(`shows the folder asked for last, whichever answers first`, async () => {
        const browser = driveBrowser(`/dev/mmcblk0p1`);
        const first = Promise.withResolvers<IntenticOsDriveFiles>();
        answer = () => first.promise;
        const slow = browser.go(`DCIM`);
        answer = () => photos;
        await browser.go(`DCIM/100CANON`);
        first.resolve(top);
        expect(await slow).toBe(false);
        expect([browser.listing.value, browser.loading.value]).toEqual([photos, false]);
    });
});
