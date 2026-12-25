import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pinFiles } from "./hermetic.js";

// The app's own files on a runner that is also somebody's PC: pinned for the run, and every one put back as it was.

let parent: string;
beforeEach(async () => {
    parent = await mkdtemp(join(tmpdir(), `smoke-pin-`));
});
afterEach(() => rm(parent, { recursive: true, force: true }));

test.each([false, true])(`pinned files are put back exactly as they were, absent ones included (the uninstall took their directory: %p)`, async (uninstalled) => {
    const at = (name: string): string => join(parent, name);
    await writeFile(at(`hosts.json`), `true`);
    await writeFile(at(`handed.json`), `{"args":{}}`);
    const restore = await pinFiles(parent, new Map([[`hosts.json`, `false`], [`handed.json`, undefined], [`face.json`, `"workspace"`]]));
    expect([await readFile(at(`hosts.json`), `utf8`), existsSync(at(`handed.json`)), await readFile(at(`face.json`), `utf8`)]).toEqual([`false`, false, `"workspace"`]);
    // The app writes its own state while the tier runs.
    await writeFile(at(`face.json`), `"home"`);
    if (uninstalled) {
        await rm(parent, { recursive: true });
    }
    await restore();
    expect([await readFile(at(`hosts.json`), `utf8`), await readFile(at(`handed.json`), `utf8`), existsSync(at(`face.json`))]).toEqual([`true`, `{"args":{}}`, false]);
});

test(`files absent before and after leave no directory behind`, async () => {
    const never = join(parent, `never`);
    await (await pinFiles(never, new Map([[`handed.json`, undefined]])))();
    expect(existsSync(never)).toBe(false);
});
