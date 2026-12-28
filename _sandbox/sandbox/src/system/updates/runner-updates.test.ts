import type { DeviceFlowLine } from "@intentic/sandbox-contract/schemas/devices";
import {
    heldRunnerUpdate,
    judgeRunnerUpdate,
    newRunnerUpdateState,
    type RunnerUpdateDeps,
    type RunnerUpdateView,
    type RunnerUpdateWatch,
    RUNNER_BACK_MS,
    runnerUpdateRetryMs,
    runRunnerUpdates,
    updateForTurn,
    updateHeldUp,
} from "./runner-updates.js";

// A runner brought up to its parent's release, and every reason it is left alone instead: the omen case first (the
// runner set up on 1.406.0 under a 1.408.0 parent), then the guards that keep an update from cutting work or looping.

const OMEN: RunnerUpdateView = { id: "omen-runner", host: "radarsu-omen", online: true, version: "1.406.0" };
const IDLE_BEFORE: RunnerUpdateWatch = { idleAtLastLook: true, tries: 0, retryAt: 0 };

// The 2026-12-02 omen case: a dev parent, and a runner built from a checkout before it said `sync-keeps-work`.
const STALE: RunnerUpdateView = { ...OMEN, id: "omen", version: "0.0.0", refused: true };
interface Look {
    readonly own?: string;
    readonly runner?: RunnerUpdateView;
    readonly hostConnected?: boolean;
    readonly busy?: boolean;
    readonly watch?: Partial<RunnerUpdateWatch>;
}
test.each<[string, Look, string]>([
    ["older than its parent, idle for two looks", {}, "update"],
    ["a checkout build", { runner: { ...OMEN, version: "0.0.0" } }, "dev-build"],
    ["of no known version", { runner: { ...OMEN, version: undefined } }, "dev-build"],
    ["level", { runner: { ...OMEN, version: "1.408.0" } }, "current"],
    ["ahead", { runner: { ...OMEN, version: "1.409.0" } }, "current"],
    ["offline", { runner: { ...OMEN, online: false } }, "offline"],
    ["of no known machine", { runner: { ...OMEN, host: undefined }, hostConnected: false }, "no-host"],
    ["on a machine not connected here", { hostConnected: false }, "host-offline"],
    ["running a turn", { busy: true }, "busy"],
    ["busy at the last look", { watch: { idleAtLastLook: false } }, "settling"],
    ["asked a while ago", { watch: { retryAt: 10 } }, "backing-off"],
    ["one its checkout-built parent would refuse", { own: "0.0.0", runner: STALE }, "update"],
    ["level, but one its parent would refuse", { runner: { ...STALE, version: "1.408.0" } }, "update"],
    ["refused and running a turn", { own: "0.0.0", runner: STALE, busy: true }, "busy"],
    ["refused and asked a while ago", { own: "0.0.0", runner: STALE, watch: { retryAt: 10 } }, "backing-off"],
    ["a published one under a checkout-built parent", { own: "0.0.0" }, "update"],
])("a runner %s", (_which, { own = "1.408.0", runner = OMEN, hostConnected = true, busy = false, watch }, says) => {
    const verdict = judgeRunnerUpdate(own, runner, hostConnected, busy, { ...IDLE_BEFORE, ...watch }, 5);
    expect<string>(verdict.kind === "leave" ? verdict.why : verdict.kind).toBe(says);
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
    expect(state.watches.get("omen-runner")).toEqual({ idleAtLastLook: true, tries: 0, retryAt: 0, version: "1.408.0" });
});

// 2026-12-27: omen took 1.480.0, had nothing newer to take two hours later, and was left alone for three more, the hours
// 1.481.0 came out in.
test("a checkout-built parent's runner is asked again each hour while its channel has nothing newer, and at once after it moved", async () => {
    const h = harness();
    const deps: RunnerUpdateDeps = { ...h.deps, own: "0.0.0" };
    const state = newRunnerUpdateState();
    const looks = async (from: number, to: number): Promise<number> => {
        const before = h.asked.length;
        for (h.now = from * 60_000; h.now < to * 60_000; h.now += 10 * 60_000) {
            await runRunnerUpdates(state, deps);
        }
        return h.asked.length - before;
    };
    expect(await looks(0, 20)).toBe(1);
    h.runner = { ...OMEN, version: "1.480.0" };
    h.answer = [{ kind: "result", message: "Already on the newest version. Nothing was restarted." }];
    expect(await looks(20, 40)).toBe(1);
    expect(await looks(40, 24 * 60)).toBe(23);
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

    // A page takes the machine's last line and hangs up; the runner is minutes from being back.
    test.each<[string, DeviceFlowLine, boolean]>([
        ["is still away once the page has its answer", { kind: "result", message: "Updated sandbox runner-omen-runner." }, true],
        ["takes work again at once where the machine refused", { kind: "error", message: "low disk" }, false],
        ["takes work again at once where nothing was newer", { kind: "result", message: "Already up to date. Nothing was restarted." }, false],
    ])("asked for by a person, it %s", async (_which, last, away) => {
        const back = Promise.withResolvers<boolean>();
        const lines = (async function* (): AsyncGenerator<DeviceFlowLine> {
            yield last;
        })();
        for await (const line of heldRunnerUpdate("omen-runner", lines, { drain, watchRestart: () => () => back.promise })) {
            expect(runnerDraining("omen-runner")).toBe(true);
            expect(line).toEqual(last);
            break;
        }
        await Promise.resolve();
        expect(runnerDraining("omen-runner")).toBe(away);
        back.resolve(true);
        await back.promise;
        await Promise.resolve();
        expect(runnerDraining("omen-runner")).toBe(false);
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

/* A TURN THAT NEEDS A NEWER BUILD (2026-12-28: intentic-runner on 1.485.0 was never idle for two looks, and every wake and
   Continue there died asking for an Update nobody was there to press). */
describe("a turn its runner's build cannot take", () => {
    // Its waiting turns, and what each said and came to; `each` runs as one pauses.
    const asking = (h: Harness, each: () => void = () => undefined, deps: Partial<RunnerUpdateDeps> = {}) => {
        const state = newRunnerUpdateState();
        const seen: ReadonlySet<string>[] = [];
        const all: RunnerUpdateDeps = {
            ...h.deps,
            own: "0.0.0",
            busy: (_runner, waiting) => {
                seen.push(new Set(waiting));
                return h.busy;
            },
            pause: async (ms) => {
                h.now += ms;
                each();
            },
            ...deps,
        };
        const turn = async (conversationId: string, signal?: AbortSignal) => {
            const said: string[] = [];
            const steps = updateForTurn(state, all, { runnerId: "omen-runner", conversationId, signal });
            for (let step = await steps.next(); ; step = await steps.next()) {
                if (step.done === true) {
                    return { said, ended: step.value };
                }
                said.push(step.value);
            }
        };
        return { turn, state, seen, all };
    };
    const why = (text: string) => ({ updated: false, why: expect.stringContaining(text) });

    test("has it updated at once where nothing else runs there, no look having found it idle first", async () => {
        const h = harness();
        const { turn, seen } = asking(h);
        expect(await turn("breeze")).toEqual({ said: ["updating"], ended: { updated: true } });
        expect(h.asked).toEqual(["radarsu-omen:runner-omen-runner"]);
        // Its own turn is no reason to call the runner busy.
        expect(seen[0]).toEqual(new Set(["breeze"]));
    });

    // The conversation goes on here instead (loops/leave-outdated-runner.ts).
    test("never cuts off the other turns there: it ends at once, saying they run", async () => {
        const h = harness();
        h.busy = true;
        const { turn } = asking(h);
        expect(await turn("breeze")).toEqual({ said: [], ended: why("Other turns are running there") });
        expect(h.now).toBe(0);
        expect(h.asked).toEqual([]);
    });

    // Right after this sandbox restarted, its record knows of no turn there that the runner still runs.
    test("nor one only the runner knows of", async () => {
        const h = harness();
        const { turn, all, state } = asking(h, undefined, { holdsTurn: async () => true });
        expect((await turn("breeze")).ended).toEqual(why("Other turns are running there"));
        await runRunnerUpdates(state, all);
        await runRunnerUpdates(state, all);
        expect(h.asked).toEqual([]);
    });

    test("shares one update with every other turn waiting for it, and with a look", async () => {
        const h = harness();
        const machine = Promise.withResolvers<void>();
        const { turn, all, state } = asking(h, undefined, {
            async *update(host, slug) {
                h.asked.push(`${host}:${slug}`);
                await machine.promise;
                yield { kind: "result", message: "Updated." };
            },
        });
        const turns = [turn("breeze"), turn("cider")];
        await Promise.resolve();
        await runRunnerUpdates(state, all);
        machine.resolve();
        expect((await Promise.all(turns)).map(({ ended }) => ended)).toEqual([{ updated: true }, { updated: true }]);
        expect(h.asked).toHaveLength(1);
    });

    test("waits out an update a person asked for, and goes on with what it brought", async () => {
        const h = harness();
        const { turn } = asking(h, () => (h.runner = { ...OMEN, version: "1.487.0" }), { draining: () => h.runner.version === OMEN.version });
        expect(await turn("breeze")).toEqual({ said: ["updating"], ended: { updated: true } });
        expect(h.asked).toEqual([]);
    });

    test.each<[string, DeviceFlowLine, string]>([
        ["has nothing newer", { kind: "result", message: "Already on the newest version. Nothing was restarted." }, "no newer build yet"],
        ["cannot be updated", { kind: "error", message: "low disk." }, "low disk."],
    ])("ends saying so where its runner %s, and is not asked again for a while", async (_which, line, says) => {
        const h = harness();
        h.answer = [line];
        const { turn } = asking(h);
        expect((await turn("breeze")).ended).toEqual(why(says));
        h.now += 60_000;
        expect((await turn("breeze")).ended).toEqual(why("a few minutes ago"));
        expect(h.asked).toHaveLength(1);
        h.now += 10 * 60_000;
        await turn("breeze");
        expect(h.asked).toHaveLength(2);
    });

    test("is asked again at once where the update before moved it, to a build that is still not enough", async () => {
        const h = harness();
        const { turn } = asking(h);
        await turn("breeze");
        h.runner = { ...OMEN, version: "1.486.0" };
        expect((await turn("cider")).ended).toEqual({ updated: true });
        expect(h.asked).toHaveLength(2);
    });

    // Asked before a subagent is placed there (child-placement-live.ts): the answer its turn would get, with nothing asked of the machine.
    test("is told beforehand whether it would have its runner updated, an update under way included", async () => {
        const h = harness();
        const { turn, all, state } = asking(h);
        const heldUp = () => updateHeldUp(state, all, "omen-runner");
        expect(await heldUp()).toBeUndefined();
        h.busy = true;
        expect(await heldUp()).toContain("Other turns are running there");
        state.underWay.set("omen-runner", Promise.resolve({ kind: "back" }));
        expect(await heldUp()).toBeUndefined();
        state.underWay.clear();
        h.busy = false;
        expect(h.asked).toEqual([]);
        h.answer = [{ kind: "error", message: "low disk." }];
        await turn("breeze");
        expect(await heldUp()).toContain("a few minutes ago");
    });

    test("says why where its machine is out of reach", async () => {
        const h = harness();
        const { turn } = asking(h, undefined, { hostConnected: () => false });
        expect((await turn("breeze")).ended).toEqual(why("not connected"));
    });

    test("is let go by a stop, the update going on without it", async () => {
        const h = harness();
        const machine = Promise.withResolvers<void>();
        const stop = new AbortController();
        const { turn, state } = asking(h, undefined, {
            async *update() {
                stop.abort();
                await machine.promise;
                yield { kind: "result", message: "Updated." };
            },
        });
        expect((await turn("breeze", stop.signal)).ended).toBeUndefined();
        expect(state.underWay.has("omen-runner")).toBe(true);
        machine.resolve();
        await state.underWay.get("omen-runner");
        await Promise.resolve();
        expect(state.underWay.has("omen-runner")).toBe(false);
    });
});
