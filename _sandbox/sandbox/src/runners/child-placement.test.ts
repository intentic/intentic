import type { RunnerFacts, RunnerSummary } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { type ChildFleet, type ChildPlacementAsk, placeChild, roomContested } from "./child-placement.js";
import { fleetMachine, machineLoad } from "./fleet-advice.js";
import { lackingRunners } from "../environment/nix/nix-runner-gap.js";

const omen: RunnerSummary = { id: "omen", online: true, parity: "current", facts: { cpus: 16, memoryMb: 24_000, freeDiskMb: 100_000, load: 0.1 } };
const asleep: RunnerSummary = { id: "laptop", online: false, parity: "current" };
const ask = (over: Partial<ChildPlacementAsk> = {}): ChildPlacementAsk => ({
    on: "omen",
    providerLabel: "Claude Code",
    travels: true,
    claudeCodeLoop: true,
    shieldHolds: false,
    ...over,
});

// An eight-core machine with nothing running: twelve slots, plenty of memory, quiet CPUs.
const quiet = (overrides: Partial<RunnerFacts> = {}): RunnerFacts => ({
    cpus: 8,
    memoryMb: 32_768,
    freeDiskMb: 100_000,
    load: 0.1,
    memoryFreeMb: 28_000,
    ...overrides,
});
const CALM_HERE = machineLoad(quiet({ cpus: 16 }), 0);
const BUSY_HERE = machineLoad(quiet({ cpus: 16, load: 1 }), 0);
const FULL_HERE = machineLoad(quiet({ cpus: 16, memoryFreeMb: 500 }), 0);

const fleet = (here: ChildFleet["here"], ...runners: readonly [string, RunnerFacts, number?][]): ChildFleet => ({
    here,
    machines: runners.map(([id, facts, agents]) =>
        fleetMachine({ id, name: id, online: true, facts, agents: agents ?? 0 }, { areas: false, shielded: false, travels: true }),
    ),
});

const refusal = (over: Partial<ChildPlacementAsk>, runners: readonly RunnerSummary[] = [omen], lacking?: ReadonlyMap<string, string>): string => {
    const verdict = placeChild(ask(over), runners, undefined, lacking);
    return verdict.kind === "refused" ? verdict.message : `not refused: ${verdict.kind}`;
};
const unplaced = (at: ChildFleet, over: Partial<ChildPlacementAsk> = {}) => placeChild(ask({ on: undefined, ...over }), [omen], at);

const WANTS_DISK: RunnerFacts = quiet({ freeDiskMb: 400_000, diskRefusal: { code: "host-rejected", reason: "omen's C: drive is under the 95 GB it keeps for its owner." } });
// shinobi-society, 2026-12-14: after its update the runner on omen had no Nix profile while its parent's Rust lived in
// one; three subagents placed there met `cargo: command not found`.
const BARE = quiet({ nixPackages: [] });
const LACKING = lackingRunners(["intentic.rust", "fd"], [{ id: "omen", facts: BARE }]);

describe("a child its parent placed", () => {
    it("runs where it was asked to, however full that is", () => {
        expect(placeChild(ask(), [omen], undefined)).toMatchObject({ kind: "runner", runner: "omen" });
        expect(placeChild(ask({ on: "here" }), [omen], fleet(FULL_HERE, ["omen", quiet()]))).toEqual({ kind: "here" });
    });

    // Each once started and failed there, or ran here in silence. 2026-11-09: 46 of 114 spawns pinned "here", whole
    // fan-outs after one refusal had offered it as the way through, so no refusal names it.
    it.each<[string, string, string]>([
        ["the privacy shield keeps the provider off it", refusal({ shieldHolds: true }), "Leave `on` out"],
        ["its build cannot use this sandbox's sign-in", refusal({ providerLabel: "Google", older: new Set(["omen"]) }), "once that runner is updated"],
        ["a program keeps its sign-in, but the Claude Code harness could take it", refusal({ providerLabel: "Grok", travels: false }), `harness: "claude-code"`],
        ["the runner is offline", refusal({ on: "laptop" }, [omen, asleep]), "offline"],
        ["no runner answers to the name", refusal({ on: "omne" }, [omen, asleep]), `"omen", "laptop" (offline)`],
        ["its host wants the disk back", refusal({}, [{ ...omen, facts: WANTS_DISK }]), "omen's C: drive is under the 95 GB"],
        ["its build takes no subagent and it cannot be updated now", refusal({ outdated: new Map([["omen", { version: "1.485.0", heldUp: "Other turns are running there." }]]) }), "older build (1.485.0) that takes no subagent. Other turns are running there."],
        ["it lacks this sandbox's Nix packages", refusal({}, [{ ...omen, facts: BARE }], LACKING), "intentic.rust and fd"],
    ])("is refused a named runner where %s", (_why, message, said) => {
        expect(message).toContain(said);
        expect(message).not.toContain(`"here"`);
    });

    it("goes to a named runner too old for it where its turn can have that runner updated first", () => {
        expect(placeChild(ask({ outdated: new Map([["omen", { version: "1.485.0" }]]) }), [omen], undefined)).toMatchObject({ kind: "runner", runner: "omen" });
    });

    it("is not offered the Claude Code harness for a provider that has none there", () => {
        expect(refusal({ providerLabel: "Pi", travels: false, claudeCodeLoop: false })).not.toContain("claude-code");
    });

    // The shinobi-society audit (2026-11-17): `on: "radarsu-omen"`, the device, was refused while its runner sat online.
    it("finds a runner by the device it runs on, any case, an online one first and an id before a device", () => {
        const onDevice: RunnerSummary = { ...omen, id: "omen-runner", host: "radarsu-omen" };
        const gone: RunnerSummary = { ...asleep, id: "old-omen", host: "radarsu-omen" };
        expect(placeChild(ask({ on: "Radarsu-Omen" }), [gone, onDevice], undefined)).toMatchObject({ kind: "runner", runner: "omen-runner" });
        expect(placeChild(ask({ on: "radarsu-omen" }), [onDevice, { ...omen, id: "radarsu-omen" }], undefined)).toMatchObject({ runner: "radarsu-omen" });
        expect(refusal({ on: "radarsu-omen" }, [gone])).toContain(`The runner "old-omen" is offline`);
    });
});

describe("a child nobody placed", () => {
    it("stays here while this sandbox is calm, or where no runner is strictly better off", () => {
        for (const at of [
            fleet(CALM_HERE, ["omen", quiet()]),
            fleet(BUSY_HERE, ["omen", quiet({ load: 1 })]),
            // Twelve slots, twelve agents: as full as this sandbox.
            fleet(FULL_HERE, ["omen", quiet(), 12]),
            fleet(BUSY_HERE, ["omen", WANTS_DISK]),
        ]) {
            expect(unplaced(at)).toMatchObject({ kind: "here" });
        }
    });

    it("goes to the runner with the most room while this sandbox is busy or full, by a total order so equals never swap", () => {
        expect(unplaced(fleet(BUSY_HERE, ["omen", quiet()]))).toMatchObject({ kind: "runner", runner: "omen" });
        expect(unplaced(fleet(FULL_HERE, ["busy", quiet({ load: 0.05 }), 4], ["free", quiet()]))).toMatchObject({ runner: "free" });
        expect(unplaced(fleet(FULL_HERE, ["b", quiet()], ["a", quiet()]))).toMatchObject({ runner: "a" });
    });

    it("stays here where the shield holds it or its sign-in cannot travel, and says nothing on a fleetless sandbox", () => {
        const roomy = fleet(FULL_HERE, ["omen", quiet()]);
        expect(unplaced(roomy, { shieldHolds: true })).toMatchObject({ kind: "here" });
        expect(unplaced(roomy, { travels: false })).toMatchObject({ kind: "here" });
        expect(placeChild(ask({ on: undefined }), [], undefined)).toEqual({ kind: "here" });
    });

    it("passes over a runner without this sandbox's Nix packages for one that has them, and says what kept it here", () => {
        const rig = quiet({ nixPackages: ["intentic.rust", "fd"] });
        const place = (at: ChildFleet) => placeChild(ask({ on: undefined }), [omen], at, LACKING);
        expect(place(fleet(BUSY_HERE, ["omen", BARE]))).toMatchObject({ kind: "here", note: expect.stringContaining("intentic.rust and fd") });
        expect(place(fleet(BUSY_HERE, ["omen", BARE], ["rig", rig, 2]))).toMatchObject({ kind: "runner", runner: "rig" });
        // Its contested room is not what keeps a light child here: it is no candidate at all.
        expect(roomContested(ask({ on: undefined }), fleet(BUSY_HERE, ["omen", BARE, 8]), LACKING)).toBe(false);
    });

    // 2026-12-28: placed on a runner without `turn-policy`, refused there as its turn was sent, and gone on here, which ended
    // its parent's wait.
    it("passes over a runner too old for a child's turn, updatable or not, and says what kept it here", () => {
        const outdated = new Map([["omen", { version: "1.485.0" }]]);
        const place = (at: ChildFleet) => unplaced(at, { outdated });
        expect(place(fleet(BUSY_HERE, ["omen", quiet()]))).toEqual({ kind: "here", note: expect.stringContaining("omen had more room, but it runs an older build (1.485.0)") });
        expect(place(fleet(BUSY_HERE, ["omen", quiet()], ["rig", quiet(), 2]))).toMatchObject({ kind: "runner", runner: "rig" });
        expect(roomContested(ask({ on: undefined, outdated }), fleet(BUSY_HERE, ["omen", quiet(), 8]))).toBe(false);
    });

    it("holds a runner back only on what is known to be missing there", () => {
        const lacks = (parent: string[] | undefined, nixPackages?: string[]) => lackingRunners(parent, [{ id: "omen", facts: quiet(nixPackages === undefined ? {} : { nixPackages }) }]).size;
        expect(lacks(["intentic.rust"])).toBe(0);
        expect(lacks(["intentic.rust"], ["fd", "intentic.rust"])).toBe(0);
        expect(lacks(undefined, [])).toBe(0);
        expect(lacks(["intentic.rust", "fd"], ["fd"])).toBe(1);
        const oldHash = `sha256:${"a".repeat(64)}`;
        const newHash = `sha256:${"b".repeat(64)}`;
        const parent = { packages: ["fd"], declarationHash: newHash };
        expect(lackingRunners(parent, [{ id: "omen", facts: quiet({ nixPackages: ["fd"], nixDeclarationHash: oldHash }) }]).get("omen")).toContain("stale Nix profile");
        expect(lackingRunners(parent, [{ id: "omen", facts: quiet({ nixPackages: ["fd"], nixDeclarationHash: newHash }) }]).size).toBe(0);
        const customOnly = { packages: [], declarationHash: newHash };
        expect(lackingRunners(customOnly, [{ id: "omen", facts: quiet({ nixPackages: [], nixDeclarationHash: "" }) }]).get("omen")).toContain("has no Nix profile");
        expect(lackingRunners(customOnly, [{ id: "omen", facts: quiet({ nixPackages: [], nixDeclarationHash: newHash }) }]).size).toBe(0);
    });
});

describe("contested runner room", () => {
    // Twelve slots, eight taken: four left, the last ones a light child should leave to a heavy sibling.
    const tight = fleet(BUSY_HERE, ["omen", quiet(), 8]);

    it("is contested only while this sandbox is busy, not full, and the runner it would take is nearly out of slots", () => {
        expect(roomContested(ask({ on: undefined }), tight)).toBe(true);
        expect(roomContested(ask({ on: undefined }), fleet(BUSY_HERE, ["omen", quiet()]))).toBe(false);
        expect(roomContested(ask({ on: undefined }), fleet(FULL_HERE, ["omen", quiet(), 8]))).toBe(false);
        // A small one, four slots by its memory, keeps its last two.
        const small = quiet({ memoryLimitMb: 3_072 });
        expect([1, 2].map((agents) => roomContested(ask({ on: undefined }), fleet(BUSY_HERE, ["omen", small, agents])))).toEqual([false, true]);
        expect(roomContested(ask(), tight)).toBe(false);
    });

    it("keeps a light child here and sends a heavy or unsized one to the runner", () => {
        expect(unplaced(tight, { weight: "light" })).toMatchObject({ kind: "here" });
        expect(unplaced(tight, { weight: "heavy" })).toMatchObject({ kind: "runner", runner: "omen" });
        expect(unplaced(tight)).toMatchObject({ kind: "runner", runner: "omen" });
        // Room to spare: a light child goes where the room is like any other.
        expect(unplaced(fleet(BUSY_HERE, ["omen", quiet()]), { weight: "light" })).toMatchObject({ kind: "runner" });
    });
});
