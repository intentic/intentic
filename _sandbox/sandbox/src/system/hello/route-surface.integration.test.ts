import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RouteSurface } from "@intentic/sandbox-contract";
import { keptRouteSurface } from "./route-surface.js";

const SURFACE: RouteSurface = {
    fingerprints: { "agents.list": "a1" },
    rawFingerprints: { "GET /health": "b2" },
    prints: { "agents.list": ["c3", "d4"] },
};

let historyRoot: string;
const warn = jest.fn();
beforeEach(async () => {
    historyRoot = await mkdtemp(join(tmpdir(), "route-surface-"));
    warn.mockClear();
});
afterEach(async () => rm(historyRoot, { recursive: true, force: true }));

const asked = (build: string) => {
    const work = jest.fn(async () => SURFACE);
    return { work, read: () => keptRouteSurface({ historyRoot, logger: { warn }, build: () => build, work }) };
};
const file = () => join(historyRoot, "route-surface.json");
const kept = async (build: string): Promise<void> => {
    await asked(build).read();
    // The write is not waited for by the reader.
    for (let look = 0; look < 200; look += 1) {
        if ((await readFile(file(), "utf8").catch(() => "")).includes(build)) {
            return;
        }
        await new Promise((resolve) => {
            setTimeout(resolve, 5);
        });
    }
    throw new Error("the surface was never kept");
};

test("the same build's next start reads what the last one worked out", async () => {
    await kept("1.2.0:1");
    const next = asked("1.2.0:1");
    expect(await next.read()).toEqual(SURFACE);
    expect(next.work).not.toHaveBeenCalled();
});

test("another build works out its own, over what the last one kept", async () => {
    await kept("1.2.0:1");
    const next = asked("1.3.0:1");
    expect(await next.read()).toEqual(SURFACE);
    expect(next.work).toHaveBeenCalledTimes(1);
});

test("a file that does not read is worked out again, not served", async () => {
    await kept("1.2.0:1");
    await writeFile(file(), `{"build":"1.2.0:1","surface":{"fingerprints":[]}}`);
    const next = asked("1.2.0:1");
    expect(await next.read()).toEqual(SURFACE);
    expect(next.work).toHaveBeenCalledTimes(1);
});
