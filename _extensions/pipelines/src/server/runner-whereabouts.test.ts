import { unstubbed } from "@intentic/testing";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { CiFleet, CiRunner, Device, PipelinesDaemon } from "./daemon.js";
import { resetRunnerWhereabouts, runnerWhereabouts } from "./runner-whereabouts.js";

// Which connected computer has a runner, for the notice a fleet failure sends: who is asked, what is remembered, and
// that a computer that cannot answer is one that does not have it, never a failure. Asked through the daemon's device
// routes (GET /system/devices, GET /system/devices/{id}/ci-runners).

interface Door {
    readonly features?: readonly string[];
    readonly distro?: string;
    readonly answer: () => Promise<string>;
}

const RUNNER: CiRunner = {
    name: "radarsu-worker-3",
    unit: "actions.runner.acme-web.radarsu-worker-3.service",
    dir: "/home/radarsu/actions-runner-3",
    user: "radarsu",
    url: "https://github.com/acme/web",
    version: "2.329.0",
    light: false,
    state: "active",
    busy: false,
    draining: false,
};

const FLEET: CiFleet = {
    service: { running: true, installed: true, version: "0.42.0" },
    runners: [RUNNER],
    cacheRoot: "/ci-cache",
    caches: [{ name: "pnpm-store", bytes: 4_000_000_000 }],
};

const hub = (doors: Readonly<Record<string, Door>>) => {
    const asked: string[] = [];
    const daemon = unstubbed<PipelinesDaemon>("daemon", {
        devices: async () =>
            Object.entries(doors).map(([id, door]): Device =>
                unstubbed<Device>("device", {
                    hostId: id,
                    online: true,
                    facts: unstubbed<NonNullable<Device["facts"]>>("facts", {
                        features: [...(door.features ?? ["ci-runners"])],
                        wsl: door.distro === undefined ? undefined : { distro: door.distro },
                    }),
                }),
            ),
        ciFleet: async (id) => {
            asked.push(id);
            // SAFETY: what the machine answered, as the daemon's relay parses it; a test hands only fleets or nonsense.
            return JSON.parse(await (doors[id]?.answer ?? (async () => ""))()) as CiFleet;
        },
    });
    return { daemon, asked };
};

const holding = (fleet: CiFleet) => async () => JSON.stringify(fleet);
const OTHER: CiFleet = { ...FLEET, runners: [{ ...RUNNER, name: "z440-worker-1", unit: "actions.runner.acme-web.z440-worker-1.service" }] };

beforeEach(() => resetRunnerWhereabouts());

afterEach(() => {
    jest.useRealTimers();
});

it("names the computer that has the runner, and never asks one that does not read its runners", async () => {
    const { daemon, asked } = hub({
        z440: { answer: holding(OTHER) },
        rog: { features: ["stacks"], answer: holding(FLEET) },
        omen: { distro: "archlinux", answer: holding(FLEET) },
    });
    expect(await runnerWhereabouts(daemon, RUNNER.name)).toEqual({ device: "omen (archlinux)", runner: RUNNER });
    expect(asked.toSorted()).toEqual(["omen", "z440"]);
});

// A fleet notice waits on this, so a computer that fails, answers nonsense or hangs is one that does not have the runner.
it("gives up on computers that fail, answer something else or never answer", async () => {
    jest.useFakeTimers();
    const { daemon } = hub({
        omen: { answer: () => Promise.reject(new Error("WebSocket is not open")) },
        z440: { answer: async () => "systemctl: command not found" },
        inwin: { answer: () => new Promise(() => undefined) },
    });
    const found = runnerWhereabouts(daemon, RUNNER.name);
    await advanceTimersByTimeAsync(10_000);
    expect(await found).toBeUndefined();
});

it("asks a computer once for every job judged in the next few minutes", async () => {
    jest.useFakeTimers();
    const { daemon, asked } = hub({ omen: { answer: holding(FLEET) } });
    await Promise.all([runnerWhereabouts(daemon, RUNNER.name), runnerWhereabouts(daemon, "z440-worker-1")]);
    jest.setSystemTime(Date.now() + 60_000);
    await runnerWhereabouts(daemon, RUNNER.name);
    expect(asked).toEqual(["omen"]);
    jest.setSystemTime(Date.now() + 3 * 60_000);
    await runnerWhereabouts(daemon, RUNNER.name);
    expect(asked).toEqual(["omen", "omen"]);
});
