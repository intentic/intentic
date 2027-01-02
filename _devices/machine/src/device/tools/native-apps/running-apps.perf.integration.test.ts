import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { onPath, type PlatformApp, type RunningPrograms } from "./app-reading.js";
import { createNativeApps, type AppsPlatform } from "./native-apps.js";

test("matching 300 apps with under directories against 400 running processes and probing duplicate PATH dirs stays linear", async () => {
    const dir = fs.mkdtempSync(join(tmpdir(), "machine-running-apps-"));
    const targetDir = join(dir, "last-bin");
    fs.mkdirSync(targetDir, { recursive: true });
    const toolPath = join(targetDir, "my-tool");
    fs.writeFileSync(toolPath, "#!/bin/sh\n", { mode: 0o755 });

    // 40-entry PATH containing 20 duplicate directories plus targetDir last.
    const dupDirs = Array.from({ length: 10 }, (_, i) => join(dir, `missing-${i}`));
    const envPath = [...dupDirs, ...dupDirs, ...dupDirs, targetDir].join(delimiter);

    // 400 running process paths wrapped so Set iteration is counted directly.
    const rawPaths = Array.from({ length: 400 }, (_, i) => (i < 20 ? `/opt/vendor-${i}/app-${i}/bin/helper` : `/usr/libexec/svc-${i}`));
    let pathIterations = 0;
    const underlying = new Set(rawPaths);
    const trackedPaths: ReadonlySet<string> = {
        get size() {
            return underlying.size;
        },
        has: (value) => underlying.has(value),
        forEach: (cb, thisArg) => {
            for (const item of underlying) {
                pathIterations += 1;
                cb.call(thisArg, item, item, trackedPaths);
            }
        },
        entries: () => underlying.entries(),
        keys: () => underlying.keys(),
        values: () => underlying.values(),
        *[Symbol.iterator](): SetIterator<string> {
            for (const item of underlying) {
                pathIterations += 1;
                yield item;
            }
            return undefined;
        },
    };
    const running: RunningPrograms = { paths: trackedPaths, names: new Set(), flatpaks: new Set() };

    const apps: PlatformApp[] = Array.from({ length: 300 }, (_, i) => ({
        id: `app-${i}`,
        name: `App ${i}`,
        launch: { kind: "bundle", path: `/opt/vendor-${i}/app-${i}` },
        running: {
            paths: [`/opt/vendor-${i}/app-${i}/main`],
            names: [],
            under: `/opt/vendor-${i}/app-${i}/`,
        },
    }));

    const platform: AppsPlatform = {
        os: "linux",
        read: async () => apps,
        running: async () => running,
        launch: async () => undefined,
        managers: async () => ["winget"],
        installPlan: async () => async () => undefined,
        removePlan: () => undefined,
    };

    const accessSpy = jest.spyOn(fsp, "access");
    try {
        const nativeApps = createNativeApps({
            platform,
            ledger: {
                read: async () => new Map(),
                remember: async () => undefined,
                forget: async () => undefined,
            },
        });
        const listed = await nativeApps.installed();
        const found = await onPath("my-tool", { PATH: envPath });
        const missing = await onPath("never-there", { PATH: envPath });

        const accessCalls = accessSpy.mock.calls.length;
        const measured = pathIterations + accessCalls;

        const runningCount = listed.apps.filter((app) => app.running).length;
        expect(listed.apps).toHaveLength(300);
        expect(runningCount).toBe(20);
        expect(found).toBe(toolPath);
        expect(missing).toBeUndefined();

        const result = `${listed.apps.length}/${runningCount}/${found === toolPath}/${missing === undefined}`;
        if (process.env["INTENTIC_PERF_PROBE"]) {
            process.stdout.write(`PERF machine-running-apps ${measured} ${result}\n`);
        } else {
            expect(measured).toBeLessThanOrEqual(422);
        }
    } finally {
        accessSpy.mockRestore();
        fs.rmSync(dir, { force: true, recursive: true });
    }
});
