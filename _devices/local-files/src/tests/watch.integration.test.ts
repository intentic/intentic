import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { Watches } from "../watch.js";

let dir: string;
beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), `local-files-watch-`)));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// Writes a file until it is told: a watch starts a while after it is asked for, on a new folder too.
const told = (batches: readonly (readonly string[])[], path: string): Promise<void> =>
    waitFor(() => {
        writeFileSync(join(dir, path), String(Math.random()));
        expect(batches.flat()).toContain(path);
    }, SETTLES);

const watching = async () => {
    const batches: (readonly string[])[] = [];
    const unsubscribe = new Watches(() => undefined).subscribe(dir, (paths) => batches.push(paths));
    await told(batches, `probe.txt`);
    return { batches, unsubscribe };
};

describe(`Watches`, () => {
    it(`reports a change as a root-relative path, in a folder made since, and in one deleted and made again`, async () => {
        const { batches, unsubscribe } = await watching();
        mkdirSync(join(dir, `docs`));
        await told(batches, `docs/a.md`);
        rmSync(join(dir, `docs`), { recursive: true });
        mkdirSync(join(dir, `docs`));
        await told(batches, `docs/b.md`);
        unsubscribe();
        expect(batches.flat()).toContain(`docs/b.md`);
    });

    it(`reports nothing once the last window lets go`, async () => {
        const { batches, unsubscribe } = await watching();
        unsubscribe();
        batches.length = 0;
        // A watch of its own hears the same change, so by then the first has had its chance.
        const witness = await watching();
        witness.unsubscribe();
        expect(batches).toEqual([]);
    });

    // An unpacked archive or a checkout: cheaper to refetch than to walk path by path, as the daemon does.
    it(`sends a burst of more than 200 paths as "everything moved"`, async () => {
        const { batches, unsubscribe } = await watching();
        for (let index = 0; index < 250; index++) {
            writeFileSync(join(dir, `file-${index}.txt`), `x`);
        }
        await waitFor(() => expect(batches).toContainEqual([]), SETTLES);
        unsubscribe();
        expect(batches.filter((paths) => paths.length > 200)).toEqual([]);
    });
});
