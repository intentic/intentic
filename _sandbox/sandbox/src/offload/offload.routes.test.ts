import type { OffloadFrame, OffloadRun } from "@intentic/sandbox-contract/schemas/offload";
import { offloadRef, type RunnerCommandFrame, type RunnerFacts } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { call } from "@orpc/server";
import { unstubbed } from "@intentic/testing";
import type { OrpcContext } from "../app-env.js";
import type { OffloadDeps } from "./offload.routes.js";
import { createOffloadRoutes } from "./offload.routes.js";
import { failureOf, orpcLink } from "../peers/orpc-link.testing.js";
import { measureHereForTest } from "../runners/fleet-advice.js";
import { commandSignature, lineWords } from "@intentic/constants/memory-room";
import type { AwayRun, PeakRecords } from "../system/resources/queue/command-peaks.js";
import { toolActor } from "../auth/actor.js";

// This sandbox's side of an offloaded command: whether a runner can take it, the runner's frames relayed unchanged, and
// every way a runner cannot take it after all answering with one refusal, which sends the line back here.

const context: OrpcContext = { headers: new Headers(), method: "POST", url: "/offload/runs", actor: toolActor("loopback") };

interface FakeRunner {
    readonly frames?: readonly RunnerCommandFrame[];
    readonly fails?: Error;
    readonly cancelled: string[];
}

// How full each machine is, for a kind sent to any machine with room; absent facts are a runner never measured.
const QUIET: RunnerFacts = { cpus: 8, memoryMb: 32_768, freeDiskMb: 100_000, load: 0.1, memoryFreeMb: 28_000 };
const SWAMPED: RunnerFacts = { ...QUIET, cpus: 16, load: 2 };

// The key the sandbox's own queue keeps a command under: its rule, and its argv as the process has it.
const queuedKey = (rule: string, line: string, cwd?: string): string => commandSignature({ rule, command: lineWords(line), ...(cwd === undefined ? {} : { cwd }) })?.key ?? "";

// What commands took, in memory, by that key; `recorded` is every measurement handed in.
const memoryPeaks = (peaks: Record<string, number> = {}) => {
    const recorded: Array<{ readonly key: string; readonly run: AwayRun }> = [];
    const records = unstubbed<PeakRecords>("commandPeaks", {
        expected: async (key) => (peaks[key] === undefined ? undefined : { peakMemoryMb: peaks[key] }),
        recordAway: async (key, _command, run) => {
            recorded.push({ key, run });
        },
    });
    return { records, recorded };
};

const world = (runners: Record<string, FakeRunner | "offline">, facts: Record<string, RunnerFacts> = {}, peaks: PeakRecords = memoryPeaks().records) => {
    const deps: OffloadDeps = {
        config: unstubbed<OffloadDeps["config"]>("config", { historyRoot: "" }),
        runners: unstubbed<OffloadDeps["runners"]>("runners", {
            list: async () => Object.keys(runners).map((id) => ({ id, host: id === "runner-omen" ? "omen" : undefined })) as never,
        }),
        runnerHub: unstubbed<OffloadDeps["runnerHub"]>("runnerHub", {
            client: (id: string) => {
                const runner = runners[id];
                if (runner === undefined || runner === "offline") {
                    return undefined;
                }
                return {
                    runCommand: async () => {
                        if (runner.fails !== undefined) {
                            throw runner.fails;
                        }
                        return (async function* () {
                            yield* runner.frames ?? [];
                        })();
                    },
                    cancelCommand: async ({ runId }: { runId: string }) => {
                        runner.cancelled.push(runId);
                        return { ok: true };
                    },
                } as never;
            },
            refresh: async () => undefined,
            // SAFETY: the fleet reading touches only `online` and `facts` of a runner's state.
            state: (id: string) => (runners[id] === undefined || runners[id] === "offline" ? { online: false } : { online: true, facts: facts[id] }) as never,
        }),
        // No machine has said what its own OS has free, so only the runners' facts decide.
        // SAFETY: the fleet reading touches only `pinged` of a device's state.
        hostHub: unstubbed<OffloadDeps["hostHub"]>("hostHub", { state: () => ({}) as never }),
        logger: unstubbed<OffloadDeps["logger"]>("logger", { warn: () => undefined }),
        heavyCommands: unstubbed<OffloadDeps["heavyCommands"]>("heavyCommands", {}),
        // What the fleet reading counts: no turn running anywhere, so only the facts decide.
        conversations: unstubbed<OffloadDeps["conversations"]>("conversations", { inFlightByRunner: () => new Map(), activeTurnCount: () => 0 }),
        resources: unstubbed<OffloadDeps["resources"]>("resources", {}),
        gpuPause: unstubbed<OffloadDeps["gpuPause"]>("gpuPause", { reason: async () => undefined }),
        hostReclaim: unstubbed<OffloadDeps["hostReclaim"]>("hostReclaim", {}),
        privacyShield: unstubbed<OffloadDeps["privacyShield"]>("privacyShield", {}),
        sandboxSettings: unstubbed<OffloadDeps["sandboxSettings"]>("sandboxSettings", {}),
        // Where what the environment asks of a computer is kept: nothing is, in a workspace that is not there.
        workspace: unstubbed<OffloadDeps["workspace"]>("workspace", { root: "/nowhere" }),
        commandPeaks: peaks,
    };
    return createOffloadRoutes(deps);
};

// What a runner built before offloading answers runCommand with, from a real oRPC peer whose router has no such procedure.
const missingProcedureError = async (): Promise<Error> => {
    const { client, close } = await orpcLink<{ runCommand: () => Promise<never> }>({});
    try {
        return await failureOf(client.runCommand());
    } finally {
        close();
    }
};

const run = (runner: string): OffloadRun => ({
    runner,
    runId: "run-0000abcd",
    repo: "intentic",
    ref: offloadRef("run-0000abcd"),
    cwd: "_editor/web",
    command: "pnpm test src/app",
    env: {},
    exports: [],
    outputs: [],
    have: {},
    label: "bun-test",
});

const frames = async (routes: ReturnType<typeof world>, input: OffloadRun): Promise<OffloadFrame[]> => {
    const seen: OffloadFrame[] = [];
    for await (const frame of await call(routes.run, input, { context })) {
        seen.push(frame);
    }
    return seen;
};

// The question as its query asks it.
const target = (
    routes: ReturnType<typeof world>,
    input: { runner: string; gpu?: "true"; eager?: "true"; memoryMb?: number; label?: string; command?: string; dir?: string },
) => call(routes.target, input, { context });

test("a runner named outright takes a command while it is connected, set up and has what the command needs, else says why not", async () => {
    const online = world({ "runner-omen": { cancelled: [] } }, { "runner-omen": { ...QUIET, gpus: [] } });
    expect(await target(online, { runner: "runner-omen" })).toEqual({ runner: "runner-omen", name: "omen", ready: true });
    expect(await target(online, { runner: "runner-omen", gpu: "true" })).toMatchObject({ ready: false, why: "omen has no GPU this command can use" });
    expect(await target(online, { runner: "runner-gone" })).toMatchObject({ ready: false, why: expect.stringContaining("no runner") });
    expect(await target(world({ "runner-omen": "offline" }), { runner: "runner-omen" })).toMatchObject({ ready: false, why: expect.stringContaining("omen is offline") });
});

// "Any machine with room" (settings `offload.commands` set to "auto"): decided as each command starts.
describe("whether any machine with room can take a command", () => {
    afterEach(() => measureHereForTest(undefined));

    test("is the roomiest runner while this sandbox is busy, by its own id and its machine's name", async () => {
        measureHereForTest(async () => SWAMPED);
        const routes = world({ "runner-omen": { cancelled: [] }, "runner-z440": { cancelled: [] } }, { "runner-omen": QUIET, "runner-z440": { ...QUIET, load: 1 } });
        expect(await target(routes, { runner: "auto" })).toEqual({ runner: "runner-omen", name: "omen", ready: true });
    });

    test("never picks a machine short of what the command needs, and leaves a calm sandbox for one that has it", async () => {
        const GPU: RunnerFacts = { ...QUIET, gpus: [{ name: "RTX 3080", memoryMb: 16_384 }] };
        measureHereForTest(async () => ({ ...QUIET, gpus: [] }));
        const routes = world({ "runner-omen": { cancelled: [] }, "runner-z440": { cancelled: [] } }, { "runner-omen": QUIET, "runner-z440": GPU });
        // This sandbox is calm, yet it has no GPU: the one runner with one takes it.
        expect(await target(routes, { runner: "auto", gpu: "true" })).toMatchObject({ runner: "runner-z440", ready: true });
        // No machine has 64 GiB free: here, saying why.
        expect(await target(routes, { runner: "auto", memoryMb: 65_536 })).toMatchObject({ ready: false, why: expect.stringContaining("64 GiB") });
    });

    // The gate's own record: what a run here took places the next one, sent anywhere before or not.
    test("plans by the most memory the same command held on its last runs, in this sandbox too", async () => {
        measureHereForTest(async () => ({ ...QUIET, memoryLimitMb: 18_432 }));
        const { records } = memoryPeaks({ [queuedKey("cargo-verify", "cargo test -p shinobi-society -- visibility::tests", import.meta.dirname)]: 20_000 });
        const routes = world({ "runner-omen": { cancelled: [] }, "runner-z440": { cancelled: [] } }, { "runner-omen": QUIET, "runner-z440": { ...QUIET, memoryFreeMb: 12_000 } }, records);
        // 20 GB does not fit this 18 GB sandbox, nor z440's 12 GB free: omen, calm sandbox or not.
        const command = "cargo test -p 'shinobi-society' -- other::filter";
        expect(await target(routes, { runner: "auto", label: "cargo-verify", command, dir: import.meta.dirname })).toMatchObject({ runner: "runner-omen", ready: true });
        // The same words in another folder are another command.
        expect(await target(routes, { runner: "auto", label: "cargo-verify", command, dir: "/" })).toMatchObject({ ready: false });
    });

    test("picks the roomiest runner that fits while this sandbox is calm when asked in so many words, or says why it cannot", async () => {
        measureHereForTest(async () => QUIET);
        const routes = world({ "runner-omen": { cancelled: [] } }, { "runner-omen": QUIET });
        expect(await target(routes, { runner: "auto", eager: "true" })).toMatchObject({ runner: "runner-omen", ready: true });
        expect(await target(world({}), { runner: "auto", eager: "true" })).toMatchObject({ ready: false, why: "no runner is set up on another machine" });
    });

    test.each<[string, RunnerFacts, FakeRunner | "offline"]>([
        ["this sandbox is calm", QUIET, { cancelled: [] }],
        ["no runner is better off", SWAMPED, { cancelled: [] }],
        ["none is online", SWAMPED, "offline"],
    ])("is no, with no reason to print, while %s", async (_what, here, runner) => {
        measureHereForTest(async () => here);
        expect(await target(world({ "runner-omen": runner }, { "runner-omen": here }), { runner: "auto" })).toEqual({ runner: "auto", name: "this sandbox", ready: false });
    });
});

describe("an offloaded run", () => {
    test("relays the runner's frames unchanged, and keeps the run's end and what it measured, beside what the same command took here", async () => {
        const said: RunnerCommandFrame[] = [
            { kind: "status", text: "intentic: fetching the snapshot…" },
            { kind: "output", stream: "stdout", text: "1 pass\n" },
            { kind: "exit", code: 0, ran: true, files: {}, peakMemoryMb: 7_100, durationMs: 93_000 },
        ];
        const { records, recorded } = memoryPeaks();
        const routes = world({ "runner-omen": { frames: said, cancelled: [] } }, {}, records);
        expect(await frames(routes, { ...run("runner-omen"), dir: import.meta.dirname })).toEqual(said);
        expect(recorded).toEqual([{ key: queuedKey("bun-test", "pnpm test src/app", import.meta.dirname), run: { peakMemoryMb: 7_100, durationMs: 93_000 } }]);
        expect((await call(routes.runs, undefined, { context })).runs).toEqual([
            {
                runId: "run-0000abcd",
                runner: "runner-omen",
                name: "omen",
                label: "bun-test",
                command: "pnpm test src/app",
                startedAt: expect.any(Number),
                endedAt: expect.any(Number),
                code: 0,
                peakMemoryMb: 7_100,
                durationMs: 93_000,
            },
        ]);
    });

    // Another program's "not found" (a missing repository) is a failed link, not an old runner.
    test("is refused, so it runs here, when the runner is offline, predates offloading, or its link fails in its own words", async () => {
        const refusal = async (runner: FakeRunner | "offline"): Promise<OffloadFrame[]> => await frames(world({ "runner-omen": runner }), run("runner-omen"));
        expect(await refusal("offline")).toEqual([{ kind: "refused", why: expect.stringContaining("offline") }]);
        expect(await refusal({ fails: await missingProcedureError(), cancelled: [] })).toEqual([{ kind: "refused", why: expect.stringContaining("predates offloading") }]);
        expect(await refusal({ fails: new Error("remote: Repository not found."), cancelled: [] })).toEqual([
            { kind: "refused", why: "the link to omen failed: remote: Repository not found." },
        ]);
    });
});
