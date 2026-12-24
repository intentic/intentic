import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtAtMs } from "./built-at.js";

// A compiled tree with one file per name, each last written at its own second.
const tree = (files: Readonly<Record<string, number>>): string => {
    const dir = mkdtempSync(join(tmpdir(), "built-at-"));
    for (const [name, seconds] of Object.entries(files)) {
        const path = join(dir, name);
        mkdirSync(join(path, ".."), { recursive: true });
        writeFileSync(path, "");
        utimesSync(path, seconds, seconds);
    }
    return dir;
};

describe(`when a build was made`, () => {
    it(`tells a checkout's build by its newest code, wherever it is in the tree, and never by a declaration or a map`, () => {
        const dir = tree({ "main.js": 100, "deep/er/route.js": 300, "deep/er/route.d.ts": 900, "deep/er/route.js.map": 900, "page.html": 200 });
        expect(builtAtMs(dir, true)).toBe(300_000);
    });

    it(`tells a release by its one bundled file, without reading the files beside it`, () => {
        expect(builtAtMs(tree({ "main.js": 100, "worker.js": 300 }), false)).toBe(100_000);
    });

    it(`falls back to the files of a release that has no bundled entrypoint`, () => {
        expect(builtAtMs(tree({ "worker.js": 300 }), false)).toBe(300_000);
    });
});
