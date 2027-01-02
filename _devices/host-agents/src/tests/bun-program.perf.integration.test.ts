import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunHere } from "../bun.js";

const CALLS = 100;
const VERSION = `9.8.7`;

test(`bun.program does not scan the engines directory when the pinned Bun binary is already present`, async () => {
    const root = join(await fsp.mkdtemp(join(tmpdir(), `host-agents-bun-perf-`)), `bun`);
    const pinned = join(root, VERSION, `bun`);
    const older = join(root, `9.8.5`, `bun`);
    await fsp.mkdir(join(root, VERSION), { recursive: true });
    await fsp.mkdir(join(root, `9.8.5`), { recursive: true });
    await fsp.writeFile(pinned, `pinned`);
    await fsp.writeFile(older, `older`);

    const bun = bunHere({
        root,
        platform: `linux`,
        arch: `x64`,
        compiled: true,
        version: VERSION,
        builds: { "linux-x64": { pkg: `bun-linux-x64`, integrity: `sha512-unused` } },
    });
    expect(bun?.program).toEqual(expect.any(Function));
    const readdirSpy = jest.spyOn(fsp, `readdir`);
    try {
        const found: (string | undefined)[] = [];
        for (let index = 0; index < CALLS; index += 1) {
            found.push(await bun!.program());
        }
        const measured = readdirSpy.mock.calls.length;
        expect(found.every((path) => path === pinned)).toBe(true);

        // Outside the measured count: removing the pinned binary still falls back to the newest older version.
        readdirSpy.mockRestore();
        await fsp.rm(join(root, VERSION), { recursive: true, force: true });
        expect(await bun!.program()).toBe(older);

        const result = `${found.length} pinned, fallback=9.8.5`;
        if (process.env[`INTENTIC_PERF_PROBE`]) {
            process.stdout.write(`PERF host-agents-bun-program ${measured} ${result}\n`);
        } else {
            expect(measured).toBe(0);
        }
    } finally {
        readdirSpy.mockRestore();
        await fsp.rm(join(root, `..`), { recursive: true, force: true });
    }
});
