import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as timersPromises from "node:timers/promises";
import { spawnThroughStub } from "./detached.js";

const FAILURES = 5;

test("spawnThroughStub rejects as soon as stderr closes instead of sleeping STUB_DRAIN_MS on every failure", async () => {
    if (process.platform === "win32") {
        if (process.env["INTENTIC_PERF_PROBE"]) {
            process.stdout.write(`PERF local-agent-stub-fail 0 skipped-win32\n`);
        }
        return;
    }
    const dir = mkdtempSync(join(tmpdir(), "stub-fail-perf-"));
    const stub = join(dir, "launch.sh");
    const log = join(dir, "agent.log");
    writeFileSync(stub, "#!/bin/sh\necho 'no such program' >&2\nexit 1\n");
    chmodSync(stub, 0o755);

    const sleepSpy = jest.spyOn(timersPromises, "setTimeout");
    try {
        let matched = 0;
        for (let i = 0; i < FAILURES; i += 1) {
            try {
                await spawnThroughStub(stub, log, [process.execPath], ["-e", "process.exit(0)"]);
            } catch (error) {
                if (error instanceof Error && error.message.includes("no such program")) {
                    matched += 1;
                }
            }
        }
        const drainSleeps = sleepSpy.mock.calls.length;
        expect(matched).toBe(FAILURES);

        const result = `failed=${matched}`;
        if (process.env["INTENTIC_PERF_PROBE"]) {
            process.stdout.write(`PERF local-agent-stub-fail ${drainSleeps} ${result}\n`);
        } else {
            expect(drainSleeps).toBe(0);
        }
    } finally {
        sleepSpy.mockRestore();
        rmSync(dir, { force: true, recursive: true });
    }
});
