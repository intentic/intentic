import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Displays of the test file's own. A display is found again by its key's claim in the temp folder (display.ts), and the
// files of one run share that folder: two on the same key, run side by side, would adopt one display, click on each
// other's screen and have it end under them when the one that started it lets go.
export const ownDisplays = (): void => {
    const before = process.env["TMPDIR"];
    beforeAll(() => {
        process.env["TMPDIR"] = mkdtempSync(join(tmpdir(), "displays-"));
    });
    afterAll(() => {
        if (before === undefined) {
            delete process.env["TMPDIR"];
        } else {
            process.env["TMPDIR"] = before;
        }
    });
};
