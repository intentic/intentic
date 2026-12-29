import type { FleetMachine, MachineLoad } from "@intentic/sandbox-contract/schemas/offload";
import type { RunnerFacts } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { unstubbed } from "@intentic/testing";
import {
    type FleetAdviceDeps,
    type FleetReadDeps,
    fitsNeeds,
    fleetAdvice,
    fleetMachine,
    fleetPressure,
    fleetState,
    machineLoad,
    measureHereForTest,
    placeCommand,
    readHere,
    readRunners,
    type RunnerReading,
    type SessionFit,
    sessionFit,
    shortOfMemory,
    suggestionFor,
} from "./fleet-advice.js";
import type { BudgetSnapshot } from "../workload/resource-budget.js";
import { drainRunner } from "./fleet/runner-drain.js";
import { parentNixForTest } from "../environment/nix/nix-runner-gap.js";

// Which machine a new session should start on. The verdicts are read by a person deciding where their work goes, so
// each case is a moment they would recognise: a box filling up, a quiet machine across the room, a suggestion that
// would only have traded one busy machine for another.

// An eight-core, 32 GiB machine with nothing running: twelve slots, plenty of memory, quiet CPUs.
const idle = (overrides: Partial<RunnerFacts> = {}): RunnerFacts => ({
    cpus: 8,
    memoryMb: 32_768,
    freeDiskMb: 100_000,
    load: 0.1,
    memoryFreeMb: 28_000,
    memoryLimitMb: 32_768,
    cpuPressure: 2,
    memoryStall: 0,
    ...overrides,
});

const FITS: SessionFit = { areas: false, shielded: false, travels: true };

const reading = (id: string, facts: RunnerFacts | undefined, overrides: Partial<RunnerReading> = {}): RunnerReading => ({
    id,
    name: id,
    online: true,
    facts,
    agents: 0,
    ...overrides,
});

const machines = (...entries: readonly [string, RunnerFacts, number?][]): FleetMachine[] =>
    entries.map(([id, facts, agents]) => fleetMachine(reading(id, facts, { agents: agents ?? 0 }), FITS));

const REFUSING = idle({ freeDiskMb: 400_000, diskRefusal: { code: "host-rejected", reason: "omen's C: drive is under the 95 GB it keeps for its owner." } });

describe("how full a machine is", () => {
    test.each<[string, Partial<RunnerFacts>, number, Pick<MachineLoad, "standing" | "strain">]>([
        ["an idle machine", {}, 0, { standing: "calm", strain: [] }],
        // The turn door warns a person below an agent's gibibyte: the advice must call that full, not merely busy.
        ["memory a person's next turn would be warned about", { memoryFreeMb: 900 }, 1, { standing: "full", strain: ["memory"] }],
        ["memory for one or two agents more", { memoryFreeMb: 2_500 }, 1, { standing: "busy", strain: ["memory"] }],
        ["memory for a few more", { memoryFreeMb: 3_100 }, 1, { standing: "calm", strain: [] }],
        ["memory stalling with bytes free", { memoryStall: 25 }, 0, { standing: "full", strain: ["memory-stall"] }],
        ["memory stalling a little", { memoryStall: 12 }, 0, { standing: "busy", strain: ["memory-stall"] }],
        // Agents mostly wait on their model: CPU reads busy only once something is really saturating the cores.
        ["saturated cores by load", { load: 0.95 }, 0, { standing: "busy", strain: ["cpu"] }],
        ["saturated cores by pressure", { cpuPressure: 40 }, 0, { standing: "busy", strain: ["cpu"] }],
        ["cores starved by sustained CPU pressure", { cpuPressure: 70 }, 0, { standing: "full", strain: ["cpu"] }],
        ["cores far past saturated", { load: 1.6 }, 0, { standing: "full", strain: ["cpu"] }],
        ["every slot taken", {}, 12, { standing: "full", strain: ["agents"] }],
        ["three quarters of the slots taken", {}, 9, { standing: "busy", strain: ["agents"] }],
        // 2026-11-24: omen took ten subagents while its C: drive filled, and Docker Desktop died with all of them on it.
        ["a disk short of one more job", { freeDiskMb: 4_000 }, 0, { standing: "full", strain: ["disk"] }],
        ["a disk with room for fewer than three jobs", { freeDiskMb: 12_000 }, 0, { standing: "busy", strain: ["disk"] }],
        ["a disk its host wants back, whatever it reads", REFUSING, 0, { standing: "full", strain: ["disk"] }],
        ["several at once, the ones that leave no room first", { memoryFreeMb: 500, load: 1 }, 9, { standing: "full", strain: ["memory", "cpu", "agents"] }],
        // A runner that predates the live figures still has a load and a size to be judged by.
        ["no memory figures", { memoryFreeMb: undefined, memoryLimitMb: undefined, cpuPressure: undefined, memoryStall: undefined }, 1, { standing: "calm", strain: [] }],
    ])("%s", (_what, facts, agents, verdict) => {
        expect(machineLoad(idle(facts), agents)).toMatchObject(verdict);
    });

    test("a job known to grow the disk more is judged by its own estimate, not one agent's", () => {
        expect(machineLoad(idle({ freeDiskMb: 40_000 }), 0, undefined, 50_000)).toMatchObject({ standing: "full", strain: ["disk"] });
    });

    // Slots follow the memory the sandbox may use, not the machine's: a 3 GiB container on a 64 GiB box holds four.
    test("a container's memory limit sizes its slots, not the machine around it", () => {
        expect(machineLoad(idle(), 0).slots).toBe(12);
        expect(machineLoad(idle({ cpus: 16, memoryMb: 65_536, memoryLimitMb: 3_072, memoryFreeMb: 2_600 }), 0).slots).toBe(4);
    });

    test("a heavy line goes to no runner refusing disk work, however it fits otherwise", () => {
        expect(fitsNeeds(REFUSING, {}, "now")).toBe(false);
        expect(fitsNeeds(idle(), {}, "now")).toBe(true);
        // Here, a line that fits waits in its own queue: this sandbox's own disk is judged where the line writes it.
        expect(fitsNeeds(REFUSING, {}, "size")).toBe(true);
    });
});

describe("which machine a new session is pointed at", () => {
    const calmHere = machineLoad(idle(), 1);
    const busyHere = machineLoad(idle({ load: 0.95 }), 3);
    const fullHere = machineLoad(idle({ memoryFreeMb: 600 }), 3);
    const pick = (here: MachineLoad, ...fleet: readonly [string, RunnerFacts, number?][]) => suggestionFor("suggest", here, machines(...fleet))?.runner;

    test("a runner strictly better off than here, and nothing where none is or the owner switched it off", () => {
        expect(pick(calmHere, ["omen", idle()])).toBeUndefined();
        expect(pick(busyHere, ["omen", idle()])).toBe("omen");
        // Moving work from one busy machine to another busy one costs the person a slower session for nothing.
        expect(pick(busyHere, ["omen", idle({ load: 0.92 })])).toBeUndefined();
        expect(pick(fullHere, ["omen", idle({ load: 0.92 })])).toBe("omen");
        expect(suggestionFor("off", busyHere, machines(["omen", idle()]))).toBeUndefined();
    });

    test("the calmest, roomiest machine wins, disk counted, and equals are ordered by name so the pick holds still", () => {
        expect(pick(busyHere, ["zeta", idle()], ["crowded", idle(), 3], ["alpha", idle()])).toBe("alpha");
        expect(pick(busyHere, ["quiet", idle({ load: 0.05 })], ["noisy", idle({ load: 0.5 })])).toBe("quiet");
        expect(pick(busyHere, ["a-omen", idle({ freeDiskMb: 16_000 })], ["z440", idle({ freeDiskMb: 200_000 })])).toBe("z440");
        expect(pick(busyHere, ["omen", idle({ freeDiskMb: 0 })], ["rig", REFUSING])).toBeUndefined();
    });

    test("never a runner the session could not start on, which says why, first reason first", () => {
        const unfit = (runner: Partial<RunnerReading>, fit: Partial<SessionFit> = {}) => fleetMachine(reading("omen", idle(), runner), { ...FITS, ...fit });
        const refused = [
            unfit({ online: false }),
            unfit({ facts: undefined }),
            unfit({}, { areas: true, shielded: true, travels: false }),
            unfit({}, { shielded: true, travels: false }),
            unfit({}, { travels: false }),
        ];
        expect(refused.map((machine) => machine.unfit)).toEqual(["offline", "unmeasured", "areas", "privacy", "credentials"]);
        expect(suggestionFor("suggest", busyHere, refused)).toBeUndefined();
    });
});

// The reading every placement shares, with what this daemon placed a moment ago and no measurement shows yet.
describe("the fleet as one reading", () => {
    // What each device's agent last answered its heartbeat with, by hub door (a card, or `<card>::wsl:<distro>`).
    type Beats = Record<string, { readonly at: number; readonly answer: unknown }>;
    const deps = (runners: Record<string, RunnerFacts>, running = 0, beats: Beats = {}): FleetReadDeps =>
        unstubbed<FleetReadDeps>("fleet", {
            // SAFETY: the reading touches only a runner's `id` and `host` in the enrolment list.
            runners: unstubbed<FleetReadDeps["runners"]>("runners", { list: async () => Object.keys(runners).map((id) => ({ id, host: `${id}-pc` })) as never }),
            // SAFETY: the reading touches only `online` and `facts` of a runner's state.
            // No runner is connected to be asked again (`client`), so a refreshing read stands on these facts.
            runnerHub: unstubbed<FleetReadDeps["runnerHub"]>("runnerHub", {
                refresh: async () => undefined,
                client: () => undefined,
                state: (id: string) => ({ online: true, facts: runners[id] }) as never,
            }),
            // SAFETY: the reading touches only `pinged` of a device's state.
            hostHub: unstubbed<FleetReadDeps["hostHub"]>("hostHub", { state: (door: string) => ({ pinged: beats[door] }) as never }),
            conversations: unstubbed<FleetReadDeps["conversations"]>("conversations", { inFlightByRunner: () => new Map(), activeTurnCount: () => running }),
            // Where what the environment asks of a computer is kept: nothing is, in a workspace that is not there.
            workspace: unstubbed<FleetReadDeps["workspace"]>("workspace", { root: "/nowhere" }),
        });
    afterEach(() => {
        measureHereForTest(undefined);
        parentNixForTest(undefined);
    });

    // A fan-out's fourth child is placed before the first three register: without the book it reads an empty machine.
    test("counts children placed a moment ago as the agents, memory and disk they are about to take", async () => {
        measureHereForTest(async () => idle());
        const pending = { here: 3, runners: new Map([["omen", 2]]) };
        expect(await readHere(deps({}, 1), pending)).toMatchObject({ agents: 4, memoryFreeMb: 28_000 - 3 * 768 });
        const [omen] = await readRunners(deps({ omen: idle() }), { refresh: false, pending });
        expect(omen).toMatchObject({ name: "omen-pc", agents: 2, facts: { memoryFreeMb: 28_000 - 2 * 768, freeDiskMb: 100_000 - 2 * 5 * 1024 } });
    });

    // 2026-12-15: three children were placed here "since no runner had more room", here reading busy on its free memory,
    // and each waited for memory the turns already running held, while omen stood idle.
    test("reads this sandbox full for one more agent turn once the door would hold it, and a runner with room takes it", async () => {
        measureHereForTest(async () => ({ ...idle({ memoryFreeMb: 5_000 }), agentsFit: 1 }));
        const fleet = deps({ omen: idle() }, 9);
        const roomFor = (here: number) => ({ here, runners: new Map<string, number>() });
        expect(await readHere(fleet, roomFor(0))).toMatchObject({ standing: "busy" });
        // Room for one: the door admits it, so here reads as its free memory says.
        expect(await readHere(fleet, roomFor(0), true)).toMatchObject({ standing: "busy" });
        // A sibling placed a moment ago took that one.
        const held = await readHere(fleet, roomFor(1), true);
        expect(held).toMatchObject({ standing: "full", headroom: 0 });
        expect(held.strain[0]).toBe("memory");
        const fleetNow = (await readRunners(fleet, { refresh: false })).map((runner) => fleetMachine(runner, FITS));
        expect(suggestionFor("auto", held, fleetNow)).toEqual({ runner: "omen", name: "omen-pc" });
        // Where nothing measures the door's room, the reading stands as it was.
        measureHereForTest(async () => idle({ memoryFreeMb: 5_000 }));
        expect(await readHere(fleet, roomFor(1), true)).toEqual(await readHere(fleet, roomFor(1)));
    });

    // 2026-12-14: a turn sent to omen 90 s after its update was asked was cut by the restart.
    test("reads a runner whose update is under way as away until it is back", async () => {
        const release = drainRunner("omen");
        const fleet = deps({ omen: idle() });
        expect(await readRunners(fleet, { refresh: false })).toMatchObject([{ id: "omen", online: false }]);
        release();
        expect(await readRunners(fleet, { refresh: false })).toMatchObject([{ id: "omen", online: true }]);
    });

    // shinobi-society, 2026-12-14: its runner on omen had no Nix profile after its update while the parent's Rust lived in
    // one. A heavy line sent there would meet `cargo: command not found` as its subagents did.
    test("sends no heavy line, and names no roomy machine, where this sandbox's Nix packages are missing", async () => {
        parentNixForTest(async () => ["intentic.rust"]);
            measureHereForTest(async () => idle({ memoryFreeMb: 500 }));
            const bare = deps({ omen: idle({ nixPackages: [] }) });
            expect(await placeCommand(bare, { needs: {}, eager: true })).toEqual({
                why: "no runner with room fits it right now (omen-pc has no Nix profile, so it lacks this sandbox's Nix package intentic.rust)",
            });
            expect(await fleetPressure(bare)).toBeUndefined();
            const both = deps({ omen: idle({ nixPackages: [] }), rig: idle({ load: 0.5, nixPackages: ["intentic.rust"] }) });
            expect(await placeCommand(both, { needs: {}, eager: true })).toEqual({ runner: "rig", name: "rig-pc" });
            expect(await fleetPressure(both)).toEqual({ roomy: ["rig-pc"] });
    });

    test("names the calm machines only while this sandbox is full", async () => {
        const fleet = deps({ omen: idle(), z440: idle({ load: 1 }) });
        measureHereForTest(async () => idle({ memoryFreeMb: 500 }));
        expect(await fleetPressure(fleet)).toEqual({ roomy: ["omen-pc"] });
        measureHereForTest(async () => idle({ load: 1 }));
        expect(await fleetPressure(fleet)).toBeUndefined();
        measureHereForTest(async () => idle({ memoryFreeMb: 500 }));
        expect(await fleetPressure(deps({ z440: idle({ load: 1 }) }))).toBeUndefined();
    });

    // 2026-11-23: omen's Windows had 0.3 to 3 GiB of its 31.6 available for four hours while its runner's container, in a
    // 26 GiB WSL VM shared with another sandbox's runner and the owner's CI, read as roomy; the machine froze and its
    // Docker engine died with five turns on it. The device's own heartbeat said so all along.
    const GIB = 1024 ** 3;
    const windows = (availableGib: number) => ({ at: Date.now() - 10_000, answer: { ok: true, memory: { availableBytes: availableGib * GIB, totalBytes: 31.6 * GIB } } });

    // The one runner a fleet of one reads as.
    const omenOf = async (fleet: FleetReadDeps): Promise<RunnerReading> => {
        const [omen] = await readRunners(fleet, { refresh: false });
        if (omen === undefined) {
            throw new Error("the fleet read no runner");
        }
        return omen;
    };

    test("a runner's room follows its host's floor and reportable pages, and carries MachineHost for the UI", async () => {
        // 2.0 GiB available (< 2.5 GiB heavy line): 0.5 GiB above the 1.5 GiB floor → full, with Windows' real figure in `host`.
        const full = await omenOf(deps({ omen: idle() }, 0, { "omen-pc": windows(2.0) }));
        expect(full.facts?.memoryFreeMb).toBe(512);
        expect(fleetMachine(full, FITS).load).toMatchObject({
            standing: "full",
            strain: ["memory"],
            host: { name: "omen-pc", availableMb: 2_048, reserveMb: 1_536, ownFreeMb: 28_000, binding: true },
        });
        // 3.1 GiB available with unknown reportable: 1.6 GiB above floor → busy (not "0 B RAM free"), naming Windows.
        const busy = await omenOf(deps({ omen: idle() }, 0, { "omen-pc": windows(3.1) }));
        expect(busy.facts?.memoryFreeMb).toBe(Math.floor((3.1 - 1.5) * 1024));
        expect(fleetMachine(busy, FITS).load).toMatchObject({ standing: "busy", strain: ["memory"], host: { name: "omen-pc", binding: true } });
        // 3.1 GiB available when the runner's kernel only has 0.5 GiB reportable back to Windows: taking all of it leaves 2.6 GiB → calm.
        const cached = await omenOf(deps({ omen: idle({ memoryReportableMb: 512 }) }, 0, { "omen-pc": windows(3.1) }));
        expect(cached.facts?.memoryFreeMb).toBe(28_000);
        expect(fleetMachine(cached, FITS).load).toMatchObject({ standing: "calm", host: { name: "omen-pc", binding: false } });
        // 9 GiB available: 7.5 GiB above the 1.5 GiB floor, well into calm.
        const roomy = await omenOf(deps({ omen: idle() }, 0, { "omen-pc": windows(9) }));
        expect(roomy.facts?.memoryFreeMb).toBe(Math.floor((9 - 1.5) * 1024));
        expect(fleetMachine(roomy, FITS).load?.standing).toBe("calm");
    });

    describe("the advice for a draft", () => {
        const shielded = new Set<string>();
        const adviceDeps = (pressHelps = true, runners: Record<string, RunnerFacts> = { omen: idle() }): FleetAdviceDeps =>
            unstubbed<FleetAdviceDeps>("advice", {
                ...deps(runners),
                // SAFETY: the advice reads only the placement mode of the settings.
                sandboxSettings: unstubbed<FleetAdviceDeps["sandboxSettings"]>("sandboxSettings", { get: async () => ({ offload: { sessions: "suggest" } }) as never }),
                // SAFETY: the advice reads only whether a refusal came back, never its words.
                privacyShield: unstubbed<FleetAdviceDeps["privacyShield"]>("privacyShield", { refusal: async ({ provider }) => (shielded.has(provider) ? ({} as never) : undefined) }),
                hostReclaim: unstubbed<FleetAdviceDeps["hostReclaim"]>("hostReclaim", { offered: async () => pressHelps }),
            });
        beforeEach(() => {
            shielded.clear();
            measureHereForTest(async () => idle({ memoryFreeMb: 1_126 }));
        });

        // (2026-11-26) On rog the composer said "only 1.9 GB of memory free" while the sandbox had 10.5 GB: Windows was what
        // was short. The verdict carries the computer under this sandbox, so the line can say so, and the advice offers a
        // press only where that computer says what memory it has and a press would free some.
        test("carries the computer under this sandbox, and offers a press only where that computer says what it has", async () => {
            expect(await fleetState(adviceDeps())).toMatchObject({ here: { standing: "busy", strain: ["memory"] }, suggestion: { runner: "omen", name: "omen-pc" }, reclaim: false });
            const rog = { name: "rog", availableMb: 4_301, totalMb: 32_154, reserveMb: 3_174, vmMb: 16_998, vmUnusedMb: 3_584, ownFreeMb: 10_752, binding: true };
            measureHereForTest(async () => ({ ...idle({ memoryFreeMb: 1_126 }), host: rog }));
            expect(await fleetState(adviceDeps())).toMatchObject({ here: { host: rog }, reclaim: true });
            expect((await fleetState(adviceDeps(false))).reclaim).toBe(false);
        });

        test("suggests no runner without this sandbox's Nix packages", async () => {
            parentNixForTest(async () => ["intentic.rust"]);
            expect((await fleetState(adviceDeps(true, { omen: idle({ nixPackages: [] }) }))).suggestion).toBeUndefined();
        });

        // (2026-11-29) Two drafts on rog disagreed about whether rog was short of memory: each read the fleet on its own, and
        // a draft whose model could not go to a runner was told nothing. The machines are one read for every draft; only
        // whether this draft may leave is its own.
        test("is the machines' read with the draft's own fit applied, first reason first", async () => {
            const fleet = await fleetState(adviceDeps());
            expect(await fleetAdvice(adviceDeps(), { agent: "claude" }, undefined)).toEqual(fleet);
            // A runner's sign-ins are this sandbox's, so any provider's draft goes where Claude's does.
            expect(await fleetAdvice(adviceDeps(), { agent: "gemini" }, undefined)).toEqual(fleet);
            const grok = await fleetAdvice(adviceDeps(), { agent: "grok" }, undefined);
            expect(grok.here).toEqual(fleet.here);
            expect(grok.machines.map((machine) => machine.unfit)).toEqual(["credentials"]);
            expect(grok).not.toHaveProperty("suggestion");
            shielded.add("claude");
            expect(await sessionFit(adviceDeps(), { agent: "claude" }, undefined)).toEqual({ unfit: "privacy" });
            expect(await sessionFit(adviceDeps(), { agent: "claude" }, ["intentic"])).toEqual({ unfit: "areas" });
        });

        // 2026-12-27: with omen a release behind, the composer said of Codex "This model only runs here".
        test("names the runners whose build cannot use the draft's sign-in yet, and suggests the best of the rest", async () => {
            const builds: Record<string, readonly string[]> = { omen: ["sync-keeps-work"], rig: ["sync-keeps-work", "lent-sign-ins"] };
            const over = (facts: Record<string, RunnerFacts>): FleetAdviceDeps => {
                const fleet = adviceDeps(true, facts);
                return {
                    ...fleet,
                    runnerHub: unstubbed<FleetAdviceDeps["runnerHub"]>("runnerHub", {
                        ...fleet.runnerHub,
                        // SAFETY: the fit reads only what each runner's hello announced.
                        state: (id: string) => ({ ...fleet.runnerHub.state(id), announced: { capabilities: builds[id] } }) as never,
                    }),
                };
            };
            const both = over({ omen: idle(), rig: idle({ load: 0.5 }) });
            expect(await sessionFit(both, { agent: "claude" }, undefined)).toEqual({});
            expect(await fleetAdvice(both, { agent: "claude" }, undefined)).toMatchObject({ suggestion: { runner: "omen" }, others: [{ runner: "rig" }] });

            expect(await sessionFit(both, { agent: "codex" }, undefined)).toEqual({ outdated: ["omen"] });
            const codex = await fleetAdvice(both, { agent: "codex" }, undefined);
            expect(codex.machines.map(({ runner, unfit }) => [runner, unfit])).toEqual([["omen", "outdated"], ["rig", undefined]]);
            expect(codex.suggestion).toEqual({ runner: "rig", name: "rig-pc" });

            const omenAlone = await fleetAdvice(over({ omen: idle() }), { agent: "codex" }, undefined);
            expect(omenAlone.machines).toMatchObject([{ runner: "omen", unfit: "outdated" }]);
            expect(omenAlone).not.toHaveProperty("suggestion");
        });
    });

    // A machine that stopped answering, or one whose agent predates the field, says nothing about now: no room is taken.
    test("a stale heartbeat or none at all leaves the runner's own reading as it was", async () => {
        const stale = { ...windows(0.5), at: Date.now() - 10 * 60_000 };
        expect((await omenOf(deps({ omen: idle() }, 0, { "omen-pc": stale }))).facts?.memoryFreeMb).toBe(28_000);
        expect((await omenOf(deps({ omen: idle() }))).facts?.memoryFreeMb).toBe(28_000);
    });
});

// What work nobody asked for gives way to (a dictation model loaded on a hover, an idle one kept): this sandbox's own
// budget reading, its host's room folded in, judged by the line its standing reads busy at.
describe("whether this sandbox is short of memory", () => {
    const GIB = 1024 ** 3;
    const budget = (snapshot: { readonly freeGib?: number; readonly stall?: number; readonly host?: { readonly availableGib: number } }) => ({
        snapshot: async (): Promise<BudgetSnapshot> => ({
            at: Date.now(),
            reading: {
                limitBytes: 16 * GIB,
                usedBytes: 16 * GIB - (snapshot.freeGib ?? 8) * GIB,
                swapBytes: 0,
                stallPercent: snapshot.stall ?? 0,
                oomKills: 0,
                host:
                    snapshot.host === undefined
                        ? undefined
                        : { name: "rog", availableBytes: snapshot.host.availableGib * GIB, totalBytes: 32 * GIB, reserveBytes: 3 * GIB },
            },
            reservedBytes: 0,
            freeBytes: (snapshot.freeGib ?? 8) * GIB,
            personNeedBytes: GIB,
            stallLimitPercent: 20,
            stallSustainedLimitPercent: 10,
        }),
    });

    test("reads short when memory is busy or full, or while memory stalls, and not with room", async () => {
        expect(await shortOfMemory(budget({ freeGib: 8 }))).toBe(false);
        expect(await shortOfMemory(budget({ freeGib: 0.5 }))).toBe(true);
        // Busy: room for a person's turn but for fewer than a few more agents, where a guessed model load tips it full.
        expect(await shortOfMemory(budget({ freeGib: 1.9 }))).toBe(true);
        expect(await shortOfMemory(budget({ freeGib: 8, stall: 25 }))).toBe(true);
    });

    // 2026-11-26: the owner's laptop, its Windows nearly out of memory, while the sandbox's own cgroup read as roomy.
    test("reads short when the host has no room above its reserve, however roomy the sandbox's own reading", async () => {
        expect(await shortOfMemory(budget({ freeGib: 8, host: { availableGib: 3.5 } }))).toBe(true);
        expect(await shortOfMemory(budget({ freeGib: 8, host: { availableGib: 12 } }))).toBe(false);
    });

    test("a budget that cannot be read is no shortage", async () => {
        expect(await shortOfMemory({ snapshot: () => Promise.reject(new Error("no cgroup here")) })).toBe(false);
    });
});
