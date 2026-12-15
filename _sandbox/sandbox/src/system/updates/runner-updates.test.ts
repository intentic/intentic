import type { DeviceFlowLine } from "@intentic/sandbox-contract/schemas/devices";
import {
    judgeRunnerUpdate,
    newRunnerUpdateState,
    type RunnerUpdateDeps,
    type RunnerUpdateVerdict,
    type RunnerUpdateView,
    type RunnerUpdateWatch,
    RUNNER_BACK_MS,
    runnerUpdateRetryMs,
    runRunnerUpdates,
} from "./runner-updates.js";

// A runner brought up to its parent's release, and every reason it is left alone instead: the omen case first (the
// runner set up on 1.406.0 under a 1.408.0 parent), then the guards that keep an update from cutting work or looping.

const OMEN: RunnerUpdateView = { id: "omen-runner", host: "radarsu-omen", online: true, version: "1.406.0" };
const IDLE_BEFORE: RunnerUpdateWatch = { idleAtLastLook: true, tries: 0, retryAt: 0 };

test("a runner on an older release than its parent, idle for two looks, is updated", () => {
    expect(judgeRunnerUpdate("1.408.0", OMEN, true, false, IDLE_BEFORE, 0)).toEqual({ kind: "update" });
});

test("a runner is left alone whenever an update would not help or would cut work", () => {
    const leave = (why: Extract<RunnerUpdateVerdict, { kind: "leave" }>["why"]): RunnerUpdateVerdict => ({ kind: "leave", why });
    expect(judgeRunnerUpdate("1.408.0", { ...OMEN, version: "0.0.0" }, true, false, IDLE_BEFORE, 0)).toEqual(leave("dev-build"));
    expect(judgeRunnerUpdate("1.408.0", { ...OMEN, version: undefined }, true, false, IDLE_BEFORE, 0)).toEqual(leave("dev-build"));
    expect(judgeRunnerUpdate("1.408.0", { ...OMEN, version: "1.408.0" }, true, false, IDLE_BEFORE, 0)).toEqual(leave("current"));
    expect(judgeRunnerUpdate("1.408.0", { ...OMEN, version: "1.409.0" }, true, false, IDLE_BEFORE, 0)).toEqual(leave("current"));
    expect(judgeRunnerUpdate("1.408.0", { ...OMEN, online: false }, true, false, IDLE_BEFORE, 0)).toEqual(leave("offline"));
    expect(judgeRunnerUpdate("1.408.0", { ...OMEN, host: undefined }, false, false, IDLE_BEFORE, 0)).toEqual(leave("no-host"));
    expect(judgeRunnerUpdate("1.408.0", OMEN, false, false, IDLE_BEFORE, 0)).toEqual(leave("host-offline"));
    expect(judgeRunnerUpdate("1.408.0", OMEN, true, true, IDLE_BEFORE, 0)).toEqual(leave("busy"));
    expect(judgeRunnerUpdate("1.408.0", OMEN, true, false, { ...IDLE_BEFORE, idleAtLastLook: false }, 0)).toEqual(leave("settling"));
    expect(judgeRunnerUpdate("1.408.0", OMEN, true, false, { ...IDLE_BEFORE, retryAt: 10 }, 5)).toEqual(leave("backing-off"));
});

test("a runner this sandbox would refuse is updated even between checkout builds, under the same guards", () => {
    // The 2026-12-02 omen case: a dev parent, and a runner built from a checkout before it said `sync-keeps-work`.
    const stale: RunnerUpdateView = { ...OMEN, id: "omen", version: "0.0.0", refused: true };
    expect(judgeRunnerUpdate("0.0.0", stale, true, false, IDLE_BEFORE, 0)).toEqual({ kind: "update" });
    expect(judgeRunnerUpdate("1.408.0", { ...stale, version: "1.408.0" }, true, false, IDLE_BEFORE, 0)).toEqual({ kind: "update" });
    expect(judgeRunnerUpdate("0.0.0", { ...stale, version: undefined }, true, false, IDLE_BEFORE, 0)).toEqual({ kind: "update" });
    // Work and reach still come first.
    expect(judgeRunnerUpdate("0.0.0", stale, true, true, IDLE_BEFORE, 0)).toEqual({ kind: "leave", why: "busy" });
    expect(judgeRunnerUpdate("0.0.0", { ...stale, online: false }, true, false, IDLE_BEFORE, 0)).toEqual({ kind: "leave", why: "offline" });
    expect(judgeRunnerUpdate("0.0.0", stale, false, false, IDLE_BEFORE, 0)).toEqual({ kind: "leave", why: "host-offline" });
    expect(judgeRunnerUpdate("0.0.0", stale, true, false, { ...IDLE_BEFORE, retryAt: 10 }, 5)).toEqual({ kind: "leave", why: "backing-off" });
    // Once it says the guarantee, a runner that is itself a checkout build is left alone again.
    expect(judgeRunnerUpdate("0.0.0", { ...stale, refused: false }, true, false, IDLE_BEFORE, 0)).toEqual({ kind: "leave", why: "dev-build" });
});

test("a checkout-built sandbox keeps a published runner on its channel's newest, under the same guards", () => {
    expect(judgeRunnerUpdate("0.0.0", OMEN, true, false, IDLE_BEFORE, 0)).toEqual({ kind: "update" });
    expect(judgeRunnerUpdate("0.0.0", OMEN, true, true, IDLE_BEFORE, 0)).toEqual({ kind: "leave", why: "busy" });
    expect(judgeRunnerUpdate("0.0.0", OMEN, true, false, { ...IDLE_BEFORE, retryAt: 10 }, 5)).toEqual({ kind: "leave", why: "backing-off" });
});

test("an update that did not bring the runner level waits longer each time, up to a day", () => {
    expect([0, 1, 2, 3, 4, 9].map(runnerUpdateRetryMs)).toEqual([0, 3_600_000, 10_800_000, 21_600_000, 86_400_000, 86_400_000]);
});

interface Harness {
    readonly deps: RunnerUpdateDeps;
    readonly asked: string[];
    readonly warned: unknown[];
    runner: RunnerUpdateView;
    busy: boolean;
    now: number;
    answer: DeviceFlowLine[];
}

const harness = (): Harness => {
    const h: Harness = {
        asked: [],
        warned: [],
        runner: OMEN,
        busy: false,
        now: 0,
        answer: [{ kind: "result", message: "Updated sandbox runner-omen-runner." }],
        deps: {
            own: "1.408.0",
            runners: async () => [h.runner],
            hostConnected: (host) => host === "radarsu-omen",
            busy: () => h.busy,
            async *update (host, slug) {
                h.asked.push(`${host}:${slug}`);
                yield* h.answer;
            },
            logger: { info: () => undefined, warn: (entry: unknown) => void h.warned.push(entry) },
            now: () => h.now,
        },
    };
    return h;
};

test("the first look only watches; the second, still idle, asks the runner's own machine to update it", async () => {
    const h = harness();
    const state = newRunnerUpdateState();
    await runRunnerUpdates(state, h.deps);
    expect(h.asked).toEqual([]);
    h.now = 600_000;
    await runRunnerUpdates(state, h.deps);
    expect(h.asked).toEqual(["radarsu-omen:runner-omen-runner"]);
    expect(h.warned).toEqual([]);
});

test("a turn on the runner at either look holds the update until two idle looks in a row", async () => {
    const h = harness();
    const state = newRunnerUpdateState();
    await runRunnerUpdates(state, h.deps);
    h.busy = true;
    await runRunnerUpdates(state, h.deps);
    h.busy = false;
    await runRunnerUpdates(state, h.deps);
    expect(h.asked).toEqual([]);
    await runRunnerUpdates(state, h.deps);
    expect(h.asked).toHaveLength(1);
});

test("an update that left the runner behind is asked again only after the back-off, and a level runner starts over", async () => {
    const h = harness();
    h.answer = [{ kind: "error", message: "low disk" }];
    const state = newRunnerUpdateState();
    await runRunnerUpdates(state, h.deps);
    await runRunnerUpdates(state, h.deps);
    expect(h.asked).toHaveLength(1);
    expect(h.warned).toHaveLength(1);
    // Idle again, but inside the hour.
    h.now = 10 * 60_000;
    await runRunnerUpdates(state, h.deps);
    h.now = 20 * 60_000;
    await runRunnerUpdates(state, h.deps);
    expect(h.asked).toHaveLength(1);
    h.now = 61 * 60_000;
    await runRunnerUpdates(state, h.deps);
    expect(h.asked).toHaveLength(2);
    // Brought level by somebody's button: the ladder is spent no more.
    h.runner = { ...OMEN, version: "1.408.0" };
    await runRunnerUpdates(state, h.deps);
    expect(state.watches.get("omen-runner")).toEqual({ idleAtLastLook: true, tries: 0, retryAt: 0 });
});

test("a removed runner is forgotten", async () => {
    const h = harness();
    const state = newRunnerUpdateState();
    await runRunnerUpdates(state, h.deps);
    expect(state.watches.has("omen-runner")).toBe(true);
    const gone: RunnerUpdateDeps = { ...h.deps, runners: async () => [] };
    await runRunnerUpdates(state, gone);
    expect(state.watches.size).toBe(0);
});

/* THE DRAIN (2026-12-14: omen's update was asked at 16:19:33, a turn was sent there at 16:21:03, and the container
   restarted under it at 16:23:35). From the ask until the runner is back on a new socket, no new work goes there. */

describe("a runner being updated takes no new work", () => {
    // The runners kept from new work, as the drain the daemon wires in (runners/fleet/runner-drain.ts) would hold them.
    const draining = new Set<string>();
    const drain = (runnerId: string): (() => void) => {
        draining.add(runnerId);
        return () => draining.delete(runnerId);
    };
    const runnerDraining = (runnerId: string): boolean => draining.has(runnerId);
    afterEach(() => draining.clear());

    // Two looks, the second asking for the update; `back` is what the runner's restart does while it is drained.
    const updated = async (h: Harness, back: (timeoutMs: number) => Promise<boolean>): Promise<{ readonly during: boolean[]; readonly bound: number[] }> => {
        const during: boolean[] = [];
        const bound: number[] = [];
        const deps: RunnerUpdateDeps = {
            ...h.deps,
            drain,
            async *update(host, slug) {
                during.push(runnerDraining("omen-runner"));
                yield* h.deps.update(host, slug);
            },
            watchRestart: () => async (timeoutMs) => {
                bound.push(timeoutMs);
                during.push(runnerDraining("omen-runner"));
                return await back(timeoutMs);
            },
        };
        const state = newRunnerUpdateState();
        await runRunnerUpdates(state, deps);
        await runRunnerUpdates(state, deps);
        return { during, bound };
    };

    test("from the ask until it is back on a new socket", async () => {
        const h = harness();
        const { during, bound } = await updated(h, async () => true);
        expect(h.asked).toHaveLength(1);
        expect(during).toEqual([true, true]);
        expect(bound).toEqual([RUNNER_BACK_MS]);
        expect(runnerDraining("omen-runner")).toBe(false);
    });

    test("and no longer than its bound when it does not come back", async () => {
        const h = harness();
        await updated(h, async () => false);
        expect(runnerDraining("omen-runner")).toBe(false);
    });

    test("not past the machine refusing the update, nor past an answer that nothing newer was there", async () => {
        for (const answer of [
            [{ kind: "error", message: "low disk" }],
            // The machine's own words for it (swapResult), and ic's that an older machine passed on as they were.
            [
                { kind: "line", text: "no newer sandbox image is available yet — your sandbox is already on the latest :stable it can pull." },
                { kind: "result", message: 'Sandbox "runner-omen-runner" is already up to date. Nothing was restarted.' },
            ],
            [{ kind: "result", message: "no newer sandbox image is available yet — your sandbox is already on the latest :stable it can pull." }],
        ] satisfies DeviceFlowLine[][]) {
            const h = harness();
            h.answer = answer;
            const { during, bound } = await updated(h, async () => true);
            expect(during).toEqual([true]);
            expect(bound).toEqual([]);
            expect(runnerDraining("omen-runner")).toBe(false);
        }
    });

    test("nor past an update that threw", async () => {
        const h = harness();
        const deps: RunnerUpdateDeps = {
            ...h.deps,
            drain,
            // An update that fails before its first line.
            update: () => ({
                [Symbol.asyncIterator]: () => ({
                    next: async (): Promise<IteratorResult<DeviceFlowLine>> => {
                        throw new Error("the machine dropped");
                    },
                }),
            }),
        };
        const state = newRunnerUpdateState();
        await runRunnerUpdates(state, deps);
        await runRunnerUpdates(state, deps);
        expect(h.warned).toHaveLength(1);
        expect(runnerDraining("omen-runner")).toBe(false);
    });
});
