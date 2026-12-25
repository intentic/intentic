import { SETTLES, waitFor } from "@intentic/testing/bun";
import { existsSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEV_VERSION } from "@intentic/sandbox-contract/state/versions";
import { beginTrial, CRASH_LOOP_STARTS } from "../agent-trial.js";
import { realUpgradeExec } from "../upgrade.js";
import { fakeSys, tempDir, testConfig, testContext } from "./ci-fleet-testing.js";
import { createUpdater, fleetTrial } from "./update.js";

/* The service following the releases by itself. On omen it sat at 1.441.1 for nine days because the only thing that moved
   it was the person's agent saying `hello`, and with nobody signed in no agent did. Its files are real, in a temp folder;
   what a release's binary says of itself, where it came from and its signature are the test's. */

const DAY = 86_400_000;

const nobody = async (): Promise<undefined> => await Promise.resolve(undefined);

const setUp = async (own: string, options: { published?: string; answers?: string; updates?: boolean; installedDaysAgo?: number; skipped?: string } = {}) => {
    const binary = join(tempDir("ci-update-"), "intentic-machine");
    writeFileSync(binary, `v${own}`);
    const installed = (Date.now() - (options.installedDaysAgo ?? 0) * DAY) / 1000;
    utimesSync(binary, installed, installed);
    const computer = { now: Date.parse("2026-12-22T12:00:00Z") };
    const { context, lines } = await testContext(fakeSys(computer), testConfig({ updates: options.updates ?? true }));
    const fetched: string[] = [];
    let exits = 0;
    const updater = createUpdater(context, own, () => (exits += 1), {
        published: async () => await Promise.resolve(options.published),
        skipped: async () => await Promise.resolve(options.skipped),
        exec: {
            ...realUpgradeExec(nobody, nobody, () => undefined, binary),
            fetchTo: async (url, path) => {
                const version = /\d+\.\d+\.\d+/u.exec(url)?.[0] ?? "";
                fetched.push(version);
                writeFileSync(path, `v${version}`);
                await Promise.resolve();
            },
            verify: nobody,
            probe: (path) => options.answers ?? readFileSync(path, "utf8").slice(1),
        },
    });
    return { updater, binary, fetched, lines, computer, context, exits: () => exits };
};

test("a newer release is taken with nobody asking, and the copy it replaced is kept beside it", async () => {
    const { updater, binary, fetched, exits } = await setUp("1.441.1", { published: "1.469.0" });
    await updater.check();
    await Promise.resolve();
    expect(fetched).toEqual(["1.469.0"]);
    expect(readFileSync(binary, "utf8")).toBe("v1.469.0");
    expect(readFileSync(`${binary}.previous`, "utf8")).toBe("v1.441.1");
    expect(exits()).toBe(1);
});

test("the restart waits for the pass under way", async () => {
    const { updater, context, exits } = await setUp("1.441.1", { published: "1.469.0" });
    const release = context.busy.hold();
    await updater.check();
    await Promise.resolve();
    expect(exits()).toBe(0);
    release();
    await waitFor(() => expect(exits()).toBe(1), SETTLES);
});

// What systemd does with a service that keeps stopping, start by start: the process it starts is the one asking here.
test("a release that keeps stopping is put back to the copy kept, and never taken again until a newer one", async () => {
    const { updater, binary } = await setUp("1.441.1", { published: "1.469.0" });
    await updater.check();
    const dir = tempDir("ci-trial-");
    const subject = { ...fleetTrial(binary, dir), runsHere: () => true };
    const lines: string[] = [];
    const started = async () => await beginTrial((line) => lines.push(line), subject, "1.469.0");
    for (let start = 1; start < CRASH_LOOP_STARTS; start += 1) {
        expect(await started()).not.toBe("restored");
        // each start's own process, which left without saying it was asked to
        const starts = readFileSync(join(dir, "agent-starts.json"), "utf8");
        writeFileSync(join(dir, "agent-starts.json"), starts.replaceAll(`"pid":${process.pid}`, `"pid":${start}`));
    }
    expect(await started()).toBe("restored");
    expect(readFileSync(binary, "utf8")).toBe("v1.441.1");
    expect(lines.at(-1)).toMatch(/1\.469\.0 is skipped here until a newer release is published/u);
    const { version: skipped } = JSON.parse(readFileSync(join(dir, "agent-skipped.json"), "utf8")) as { version: string };
    const again = await setUp("1.441.1", { published: "1.469.0", skipped });
    await again.updater.check();
    expect(again.fetched).toEqual([]);
    again.updater.heard("1.470.0");
    await waitFor(() => expect(readFileSync(again.binary, "utf8")).toBe("v1.470.0"), SETTLES);
});

test("a service systemd stopped three times is no crash", async () => {
    const { binary } = await setUp("1.469.0");
    writeFileSync(`${binary}.previous`, "v1.441.1");
    const subject = { ...fleetTrial(binary, tempDir("ci-trial-")), runsHere: () => true };
    for (let start = 0; start <= CRASH_LOOP_STARTS; start += 1) {
        const trial = await beginTrial(() => undefined, subject, "1.469.0");
        expect(trial).not.toBe("restored");
        if (trial !== "restored") {
            await trial.clean();
        }
    }
    expect(readFileSync(binary, "utf8")).toBe("v1.469.0");
});

test("an agent older than the service does not pull it back", async () => {
    const { updater, fetched } = await setUp("1.469.0", { published: "1.469.0" });
    updater.heard("1.444.0");
    await updater.check();
    expect(fetched).toEqual([]);
});

test("a binary that does not run here is not installed, and is not tried again for an hour", async () => {
    const { updater, binary, fetched, lines, computer, exits } = await setUp("1.441.1", { published: "1.469.0", answers: "" });
    await updater.check();
    expect(readFileSync(binary, "utf8")).toBe("v1.441.1");
    expect(existsSync(`${binary}.new-1.469.0`)).toBe(false);
    expect(lines.at(-1)).toMatch(/could not take v1\.469\.0, staying on v1\.441\.1/u);
    await updater.check();
    expect(fetched).toEqual(["1.469.0"]);
    computer.now += 61 * 60_000;
    await updater.check();
    expect(fetched).toEqual(["1.469.0", "1.469.0"]);
    expect(exits()).toBe(0);
});

test("a build from source holds the host for a week, then gives way to the release", async () => {
    const young = await setUp(DEV_VERSION, { published: "1.469.0", installedDaysAgo: 6 });
    await young.updater.check();
    expect(young.fetched).toEqual([]);
    const old = await setUp(DEV_VERSION, { published: "1.469.0", installedDaysAgo: 8 });
    await old.updater.check();
    expect(old.fetched).toEqual(["1.469.0"]);
    // Another build from source, which an agent beside it says it is, is no release to move to.
    old.updater.heard(DEV_VERSION);
    expect(old.fetched).toEqual(["1.469.0"]);
});

test("a host told not to follow releases asks for none", async () => {
    const { updater, fetched } = await setUp("1.441.1", { published: "1.469.0", updates: false });
    await updater.check();
    expect(fetched).toEqual([]);
});
