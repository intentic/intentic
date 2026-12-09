import "@intentic/testing/dom";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { IntenticOsDriveFiles } from "@intentic/sandbox-contract/schemas/intentic-os";
import { childOf, copyable, crumbsOf, driveBrowser, entryIconOf, hiddenCount, lastPartOf, parentOf, shownEntries } from "./driveFiles";
import { example, GOLDEN } from "../golden.testing";

// A drive looked through folder by folder, as the Drives card shows it: the way from its top, the way back up, which
// entries show and which can be copied on their own, and the reads, the newest of which is the one shown. ic's answers
// are the contract's examples of `ic os drives files`: a stick's top with Windows' and macOS' own folders on it, a
// camera card's photos beside a link, and a folder of more than ic lists.

const top = example(GOLDEN.driveFiles, 0);
const photos = example(GOLDEN.driveFiles, 1);

describe(`the way through a drive`, () => {
    it(`goes in by name and back up to the top`, () => {
        expect(childOf(``, `DCIM`)).toBe(`DCIM`);
        expect(childOf(`DCIM`, `100CANON`)).toBe(`DCIM/100CANON`);
        expect(parentOf(`DCIM/100CANON`)).toBe(`DCIM`);
        expect(parentOf(`DCIM`)).toBe(``);
        expect(parentOf(``)).toBeUndefined();
    });

    it(`is each step from the drive's own name, every one a press away`, () => {
        expect(crumbsOf(``, `KINGSTON`)).toEqual([{ name: `KINGSTON`, path: `` }]);
        expect(crumbsOf(photos.path, `CANON_DC`)).toEqual([
            { name: `CANON_DC`, path: `` },
            { name: `DCIM`, path: `DCIM` },
            { name: `100CANON`, path: `DCIM/100CANON` },
        ]);
        expect(lastPartOf(photos.path, `CANON_DC`)).toBe(`100CANON`);
        expect(lastPartOf(``, `CANON_DC`)).toBe(`CANON_DC`);
    });
});

describe(`a folder's entries`, () => {
    it(`hide what Windows and macOS keep on a stick until asked, in ic's order`, () => {
        expect(shownEntries(top.entries, false).map((entry) => entry.name)).toEqual([`DCIM`, `Documents`, `budget 2026.xlsx`, `README.txt`]);
        expect(shownEntries(top.entries, true)).toEqual(top.entries);
        expect(hiddenCount(top.entries)).toBe(2);
        expect(hiddenCount(photos.entries)).toBe(0);
    });

    it(`copy a folder or a file on its own, never a link, and look like what they are`, () => {
        expect(photos.entries.map(copyable)).toEqual([true, true, false]);
        expect(top.entries.map(entryIconOf)).toEqual([`folder`, `folder`, `folder`, `folder`, `file`, `file`]);
        expect(photos.entries.map(entryIconOf)).toEqual([`file`, `file`, `link`]);
    });
});

describe(`looking through a drive`, () => {
    let calls: Record<string, unknown>[] = [];
    let answer: () => IntenticOsDriveFiles | Promise<IntenticOsDriveFiles> = () => top;

    beforeEach(() => {
        calls = [];
        answer = () => top;
        mockIPC((command, args) => {
            // SAFETY: os_drive_files is invoked with a plain object of named arguments.
            const sent = (args ?? {}) as Record<string, unknown>;
            if (command !== `os_drive_files`) {
                return null;
            }
            calls.push(sent);
            return answer();
        });
    });
    afterEach(() => clearMocks());

    it(`asks ic for the top with no path, and a folder by its path from the top`, async () => {
        const browser = driveBrowser(`/dev/sda1`);
        expect(await browser.go(``)).toBe(true);
        expect(browser.listing.value).toEqual(top);
        expect(browser.entries.value).toHaveLength(4);
        browser.showHidden.value = true;
        expect(browser.entries.value).toHaveLength(6);
        answer = () => photos;
        await browser.go(`DCIM/100CANON`);
        expect(calls).toEqual([
            { device: `/dev/sda1`, path: null },
            { device: `/dev/sda1`, path: `DCIM/100CANON` },
        ]);
        expect(browser.loading.value).toBe(false);
    });

    it(`keeps the folder it showed when the next cannot be read, and says why in ic's words`, async () => {
        const browser = driveBrowser(`/dev/sda1`);
        await browser.go(``);
        answer = () => {
            throw new Error(`DCIM/x leads off the drive`);
        };
        expect(await browser.go(`DCIM/x`)).toBe(false);
        expect(browser.listing.value).toEqual(top);
        expect(browser.trouble.value).toContain(`leads off the drive`);
        answer = () => photos;
        await browser.go(`DCIM/100CANON`);
        expect(browser.trouble.value).toBeUndefined();
    });

    it(`shows the folder asked for last, whichever answers first`, async () => {
        const browser = driveBrowser(`/dev/mmcblk0p1`);
        let release: (files: IntenticOsDriveFiles) => void = () => undefined;
        answer = () => new Promise((resolve) => (release = resolve));
        const slow = browser.go(`DCIM`);
        const slowRelease = release;
        answer = () => photos;
        await browser.go(`DCIM/100CANON`);
        slowRelease(top);
        expect(await slow).toBe(false);
        expect(browser.listing.value).toEqual(photos);
        expect(browser.loading.value).toBe(false);
    });
});
