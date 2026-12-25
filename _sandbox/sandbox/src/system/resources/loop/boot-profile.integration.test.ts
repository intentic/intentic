import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { Logger } from "pino";
import { startBootProfile } from "./boot-profile.js";

// Named so the profile can be searched for it: the function a stall is blamed on.
const stallTheLoop = (ms: number): void => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        // Burning the loop on purpose.
    }
};

// The real profiler and delay monitor, which are the point. A wake is a start somebody waits for, and starting the
// profiler holds the loop for as long as the daemon is big.
test("a build's first start and the one after a stall are sampled, the profile names what held the loop, and only the newest three are kept", async () => {
    const dir = mkdtempSync(join(tmpdir(), "boot-profile-"));
    const record = join(dir, "boot-profile.json");
    const profiles = (): string[] => readdirSync(dir).filter((name) => name.endsWith(".cpuprofile"));
    // One whole start whose loop stalled; answers the warning it logged.
    const stalledStart = async (build: string): Promise<{ readonly file?: string }> => {
        const warned: { readonly file?: string }[] = [];
        const boot = startBootProfile({ warn: (fields: { readonly file?: string }) => warned.push(fields) } as unknown as Logger, dir, { build, windowMs: 200, stallMs: 100 });
        // Sampling starts over three inspector round-trips, and the delay monitor (20 ms resolution) with its first timer.
        await boot.ready;
        await new Promise((resolve) => setTimeout(resolve, 50));
        stallTheLoop(250);
        return waitFor(() => {
            const [first] = warned;
            if (first === undefined) {
                throw new Error("no stall was reported yet");
            }
            return first;
        }, SETTLES);
    };
    for (const day of ["01", "02", "03"]) {
        writeFileSync(join(dir, `boot-2026-01-${day}T00-00-00.000Z.cpuprofile`), "{}");
    }

    const first = await stalledStart("1");
    // SAFETY: what V8's profiler writes: nodes, each with the function it stands for.
    const { nodes } = JSON.parse(readFileSync(first.file ?? "", "utf8")) as { nodes: { callFrame: { functionName: string } }[] };
    expect(nodes.map((node) => node.callFrame.functionName)).toContain("stallTheLoop");
    expect(profiles()).toHaveLength(3);
    expect(profiles()).not.toContain("boot-2026-01-01T00-00-00.000Z.cpuprofile");

    // The last start of this build passed without one: a stall is timed and logged, with no profile of it.
    writeFileSync(record, JSON.stringify({ build: "1", stalled: false }));
    expect(await stalledStart("1")).not.toHaveProperty("file");
    expect(JSON.parse(readFileSync(record, "utf8"))).toEqual({ build: "1", stalled: true });
    // Which has the next one sampled, as an update's first start is however well the last build did.
    expect(existsSync((await stalledStart("1")).file ?? "")).toBe(true);
    writeFileSync(record, JSON.stringify({ build: "1", stalled: false }));
    expect(existsSync((await stalledStart("2")).file ?? "")).toBe(true);
});
