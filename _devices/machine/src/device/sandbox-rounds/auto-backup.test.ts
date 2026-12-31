import type { DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import { icInFlight } from "../tools/sandboxes.js";
import { newRoundState, runRound } from "./ic-rounds.js";
import { backupNews, backupTargets, checkNews, outsideNews, tidyNews } from "./auto-backup.js";

/* The daily round's DECISIONS, without timers or an ic: which sandboxes it copies, and what each answer is logged as. */

const box = (slug: string, overrides: Partial<DeviceSandbox> = {}): DeviceSandbox => ({
    slug,
    container: `intentic-sandbox-${slug}`,
    running: true,
    image: "ghcr.io/intentic/sandbox:1",
    ...overrides,
});

// A stopped one is asked too, ic skipping it when it was backed up since it stopped; a parked one is mid-swap. On Windows,
// ic on Windows and ic in WSL list every sandbox on their one Docker engine; each side backs up its own.
test("this side's person-owned sandboxes are backed up, asleep ones included, never a runner or one mid-swap", () => {
    const boxes = [box("work"), box("asleep", { running: false }), box("runner-abc123"), box("mid", { running: false, parked: true }), box("theirs", { keptElsewhere: "windows" })];
    expect(backupTargets(boxes)).toEqual(["work", "asleep"]);
});

test("a backup is logged as ic answered it: the snapshot it wrote, why it did not, or its last words when it spoke prose", () => {
    expect(backupNews("work", 'backing up…\n{"slug":"work","result":"done","snapshot":"5f2a","repo":"/r"}\n')).toBe("auto-backup work: done (5f2a)");
    expect(backupNews("work", '{"slug":"work","result":"skipped","reason":"one ran 3 hours ago"}')).toBe("auto-backup work: skipped (one ran 3 hours ago)");
    expect(backupNews("work", "intentic: backed up\n")).toBe("auto-backup work: intentic: backed up");
});

test("the copy outside is said as a backup is, and a machine with no place for one says nothing every day", () => {
    expect(outsideNews("work", '{"slug":"work","result":"done","snapshot":"5f2a","repo":"/mnt/nas/r"}')).toBe("auto-backup-outside work: done (5f2a)");
    expect(outsideNews("work", '{"slug":"work","result":"none"}')).toBeUndefined();
});

test("a look at the backups says what it found or why it gave way, and nothing when none was due", () => {
    expect(checkNews("work", '{"slug":"work","result":"damaged","found":["pack aa contains 2 errors","51 files restored"]}')).toBe(
        "backup-check work: damaged (pack aa contains 2 errors; 51 files restored)",
    );
    expect(checkNews("work", '{"slug":"work","result":"postponed","found":[],"reason":"this computer is busy"}')).toBe("backup-check work: postponed (this computer is busy)");
    expect(checkNews("work", '{"slug":"work","result":"none","found":[],"reason":"its last check is less than a week old"}')).toBeUndefined();
    expect(checkNews("theirs", '{"slug":"theirs","result":"elsewhere","found":[]}')).toBeUndefined();
    expect(checkNews("work", "docker is not running\n")).toBe("backup-check work: docker is not running");
});

test("a look gives way to every other run: it is not itself in flight, and waits out a backup round", async () => {
    const seen: boolean[] = [];
    const run = async (slug: string) => {
        seen.push(icInFlight.has(slug));
        return { code: 0, output: "" };
    };
    const job = { name: "backup-check", run, said: () => undefined, givesWay: true };
    await runRound(newRoundState(), ["work"], job, () => undefined);
    await runRound(newRoundState(), ["work"], { ...job, givesWay: false }, () => undefined);
    await runRound(newRoundState(), ["work"], job, () => undefined, { has: () => true });
    expect(seen).toEqual([false, true]);
});

// A volume is never deleted by the tidy, so its line names the ones nobody claims: that is the owner's decision.
test("a tidy names the volumes nobody claims, once, whether ic moved them to its trash or only lists them", () => {
    const listed = JSON.stringify({ images: ["img:1", "img:2"], orphanVolumes: ["intentic-old-work"] });
    expect(tidyNews({ code: 0, output: listed })).toBe("auto-tidy: cleared 2 images; volumes no sandbox claims, kept for you to decide: intentic-old-work");
    const moved = JSON.stringify({ orphanVolumes: ["intentic-workspace-sandbox-fc55412d2c28"], trashedVolumeSets: ["sandbox-fc55412d2c28"] });
    expect(tidyNews({ code: 0, output: moved })).toBe("auto-tidy: nothing to clear; volumes no sandbox claims moved to the trash for a week: sandbox-fc55412d2c28");
    expect(tidyNews({ code: 1, output: "docker is not running\n" })).toBe("auto-tidy: failed — docker is not running");
});
