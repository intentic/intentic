import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { MachineConfig } from "./machine.js";
import { autoUpgradeDecision, type AutoUpgradeReading, retryAfterMs, startAutoUpgrade, upgradeHeldBy } from "./auto-upgrade.js";

const HOUR = 60 * 60_000;
const NOW = 1_800_000_000_000;

const reading = (overrides: Partial<AutoUpgradeReading> = {}): AutoUpgradeReading => ({
    own: "1.304.0",
    children: ["1.304.0"],
    published: undefined,
    config: {},
    now: NOW,
    ...overrides,
});

const FAILED = { upgradeFailure: { target: "1.305.0", count: 3, at: NOW - 3 * HOUR } };
const SKIPPED = { skippedAgent: { version: "1.305.0", at: NOW - HOUR } };
const OFF = { agentUpdates: false };

it.each<[string, Partial<AutoUpgradeReading>, ReturnType<typeof autoUpgradeDecision>]>([
    ["a newly published release", { published: "1.305.0" }, { level: false, target: "1.305.0" }],
    ["a distro behind, nothing published", { children: ["1.303.0"] }, { level: true, target: "1.304.0" }],
    ["this side behind, nothing published", { own: "1.303.0" }, { level: true, target: "1.304.0" }],
    // Updates off means no release the owner did not take; it never means leaving the PC's sides on two releases.
    ["updates off", { published: "1.305.0", config: OFF }, undefined],
    ["updates off, a distro behind", { published: "1.305.0", children: ["1.303.0"], config: OFF }, { level: true, target: "1.304.0" }],
    ["an agent built from source", { own: "0.0.0", published: "1.305.0", children: ["1.303.0"] }, undefined],
    ["a distro that did not answer", { children: [undefined] }, undefined],
    ["a target that failed, its wait running", { published: "1.305.0", config: FAILED }, undefined],
    ["a target that failed, its wait over", { published: "1.305.0", config: FAILED, now: NOW + 2 * HOUR }, { level: false, target: "1.305.0" }],
    ["a newer release than the one that failed", { published: "1.306.0", config: FAILED }, { level: false, target: "1.306.0" }],
    // The agent that crash-looped here was put back to the one before (agent-trial.ts); going onto it again would loop.
    ["the release rolled back from", { published: "1.305.0", config: SKIPPED }, undefined],
    ["a distro on the release rolled back from", { children: ["1.305.0"], config: SKIPPED }, undefined],
    ["a newer release than the one rolled back from", { published: "1.306.0", config: SKIPPED }, { level: false, target: "1.306.0" }],
])("decides on %s", (_what, overrides, decision) => {
    expect(autoUpgradeDecision(reading(overrides))).toEqual(decision);
});

describe("upgradeHeldBy", () => {
    // Restarting the agent between parking a container and starting its replacement is what left sandboxes down.
    it("names every sandbox ic says is mid-swap, with this process's own flows, once each", () => {
        // ic's verdicts (`ic sandbox swaps`), not the agent's: a cutover whose ic died is interrupted, however recent its start.
        const swaps = [
            { slug: "work", phase: "cutover", at: NOW - 60_000, cutoverInProgress: true },
            { slug: "dead", phase: "cutover", at: NOW - 60_000, cutoverInProgress: false },
            { slug: "proving", phase: "probation", at: NOW - 60_000, cutoverInProgress: false },
        ];
        expect(upgradeHeldBy(new Set(["work", "mine"]), swaps)).toEqual(["work", "mine"]);
        expect(upgradeHeldBy(new Set(), swaps)).toEqual(["work"]);
        expect(upgradeHeldBy(new Set(), [])).toEqual([]);
    });
});

describe("retryAfterMs", () => {
    it("doubles per failure from an hour and never waits longer than a day", () => {
        expect([1, 2, 3, 4, 5, 6, 12].map((count) => retryAfterMs(count) / HOUR)).toEqual([1, 2, 4, 8, 16, 24, 24]);
    });
});

describe("the upgrade scheduler", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    const scheduler = () => {
        const readSwaps = jest.fn(async () => []);
        const readMachineConfig = jest.fn(async (): Promise<MachineConfig> => ({}));
        const publishedVersion = jest.fn(async (): Promise<string | undefined> => "1.305.0");
        const installedChildren = jest.fn(async () => ["1.304.0"]);
        const launchUpgrade = jest.fn(async (_level: boolean) => undefined);
        const log = jest.fn((_line: string) => undefined);
        const upgrade = startAutoUpgrade(log, {
            readSwaps, readMachineConfig, publishedVersion, installedChildren, launchUpgrade,
            installedBuild: () => "1.304.0",
        });
        return { upgrade, readSwaps, readMachineConfig, publishedVersion, installedChildren, launchUpgrade, log };
    };

    it("coalesces nudges during a check into one later pass", async () => {
        const world = scheduler();
        const pending = Promise.withResolvers<string | undefined>();
        world.publishedVersion.mockImplementationOnce(() => pending.promise);
        world.upgrade.nudge();
        await advanceTimersByTimeAsync(30_000);
        expect(world.readSwaps).toHaveBeenCalledTimes(1);
        world.upgrade.nudge();
        world.upgrade.nudge();
        await advanceTimersByTimeAsync(60_000);
        expect(world.readSwaps).toHaveBeenCalledTimes(1);
        pending.resolve("1.305.0");
        await advanceTimersByTimeAsync(0);
        expect(world.launchUpgrade).toHaveBeenCalledTimes(1);
        await advanceTimersByTimeAsync(29_999);
        expect(world.readSwaps).toHaveBeenCalledTimes(1);
        await advanceTimersByTimeAsync(1);
        expect(world.readSwaps).toHaveBeenCalledTimes(2);
        world.upgrade.stop();
    });

    it("does not launch or re-arm after stop during release discovery", async () => {
        const world = scheduler();
        const pending = Promise.withResolvers<string | undefined>();
        world.publishedVersion.mockImplementationOnce(() => pending.promise);
        world.upgrade.nudge();
        await advanceTimersByTimeAsync(30_000);
        world.upgrade.stop();
        world.upgrade.nudge();
        pending.resolve("1.305.0");
        await advanceTimersByTimeAsync(2 * HOUR);
        expect(world.launchUpgrade).not.toHaveBeenCalled();
        expect(world.log).not.toHaveBeenCalled();
        expect(world.readSwaps).toHaveBeenCalledTimes(1);
        expect(jest.getTimerCount()).toBe(0);
    });

    it("does not reach for releases after stop during the config read", async () => {
        const world = scheduler();
        const pending = Promise.withResolvers<MachineConfig>();
        world.readMachineConfig.mockImplementationOnce(() => pending.promise);
        world.upgrade.nudge();
        await advanceTimersByTimeAsync(30_000);
        world.upgrade.stop();
        pending.resolve({});
        await advanceTimersByTimeAsync(0);
        expect(world.publishedVersion).not.toHaveBeenCalled();
        expect(world.installedChildren).not.toHaveBeenCalled();
        expect(jest.getTimerCount()).toBe(0);
    });
});
