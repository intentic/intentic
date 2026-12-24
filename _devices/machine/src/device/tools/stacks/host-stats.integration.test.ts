import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostStatsSchema } from "@intentic/sandbox-contract/schemas/device-stacks";
import { dockerAnswered, fakeDocker, grantWith } from "../../device-testing.js";
import { ScopeError } from "../../policy.js";
import { hostStats } from "./host-stats.js";
import { stacksRoot } from "./stacks.js";

// host_stats on this machine's real disks, memory and load, Docker a fake: `suites` gives the run a throwaway HOME, whose
// stacks root no deploy has made yet, so its disk is its nearest folder's.
test("host_stats needs 'Run commands', and a Docker that is down or keeps its data elsewhere costs only the docker disk", async () => {
    await expect(hostStats(grantWith(), fakeDocker().docker)).rejects.toBeInstanceOf(ScopeError);
    const dockerRoot = mkdtempSync(join(tmpdir(), "docker-root-"));
    const read = async (answer: ReturnType<typeof dockerAnswered>) =>
        HostStatsSchema.parse(JSON.parse(await hostStats(grantWith(["shell"]), fakeDocker({ respond: () => answer }).docker)));

    const stats = await read(dockerAnswered(`${JSON.stringify(dockerRoot)}\n`));
    expect(stats.disks.map((disk) => disk.path)).toEqual([dockerRoot, stacksRoot()]);
    expect(stats.disks.every((disk) => disk.totalBytes > 0 && disk.freeBytes <= disk.totalBytes)).toBe(true);
    expect(stats.memory.availableBytes).toBeGreaterThan(0);
    expect(stats.memory.availableBytes).toBeLessThanOrEqual(stats.memory.totalBytes);

    for (const answer of [{ status: 1, stdout: "", stderr: "Cannot connect to the Docker daemon\n" }, dockerAnswered('"/var/lib/docker-inside-a-vm-that-is-not-here"\n')]) {
        expect((await read(answer)).disks.map((disk) => disk.role)).toEqual(["stacks"]);
    }
});
