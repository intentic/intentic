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

// An eight-core machine with nothing running: six slots, plenty of memory, quiet CPUs.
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

describe("a child its parent placed", () => {
    it("runs on the runner it was asked onto, and says so", () => {
        expect(placeChild(ask(), [omen], undefined)).toEqual({ kind: "runner", runner: "omen", note: `Running on the runner "omen".` });
        expect(placeChild(ask({ on: "here" }), [omen], fleet(FULL_HERE, ["omen", quiet()]))).toEqual({ kind: "here" });
    });

    // 2026-10-28: a Claude child asked onto omen ran here in silence, the shield having kept it home.
    it("refuses a named runner the privacy shield keeps the provider off, naming the way out", () => {
        const verdict = placeChild(ask({ shieldHolds: true }), [omen], undefined);
        expect(verdict).toMatchObject({ kind: "refused" });
        expect(verdict.kind === "refused" && verdict.message).toContain("Leave `on` out");
    });

    // 2026-10-28: Codex on omen started, then failed with "Connect your ChatGPT subscription", which was connected.
    it("refuses a harness whose sign-in cannot travel, offering the Claude Code harness where the provider has it", () => {
        const verdict = placeChild(ask({ providerLabel: "Codex", travels: false }), [omen], undefined);
        expect(verdict.kind === "refused" && verdict.message).toContain(`harness: "claude-code"`);
        const devin = placeChild(ask({ providerLabel: "Devin", travels: false, claudeCodeLoop: false }), [omen], undefined);
        expect(devin.kind === "refused" && devin.message).not.toContain("claude-code");
    });

    it("refuses a runner that is offline or unknown, listing the ones there are", () => {
        expect(placeChild(ask({ on: "laptop" }), [omen, asleep], undefined)).toMatchObject({ kind: "refused" });
        const unknown = placeChild(ask({ on: "omne" }), [omen, asleep], undefined);
        expect(unknown.kind === "refused" && unknown.message).toContain(`"omen", "laptop" (offline)`);
    });

    // The shinobi-society audit (2026-11-17): `on: "radarsu-omen"`, the device, was refused while its runner sat online.
    it("finds a runner by the device it runs on, any case, and places it under the runner's own id", () => {
        const onDevice: RunnerSummary = { ...omen, id: "omen-runner", host: "radarsu-omen" };
        const gone: RunnerSummary = { ...asleep, id: "old-omen", host: "radarsu-omen" };
        expect(placeChild(ask({ on: "Radarsu-Omen" }), [gone, onDevice], undefined)).toEqual({
            kind: "runner",
            runner: "omen-runner",
            note: `Running on the runner "omen-runner" on Radarsu-Omen.`,
        });
        // An id wins over a device of the same name.
        const named: RunnerSummary = { ...omen, id: "radarsu-omen" };
        expect(placeChild(ask({ on: "radarsu-omen" }), [onDevice, named], undefined)).toMatchObject({ runner: "radarsu-omen" });
        // A device whose only runner is offline is refused as that runner, and an unknown name lists each runner's device.
        const offline = placeChild(ask({ on: "radarsu-omen" }), [gone], undefined);
        expect(offline.kind === "refused" && offline.message).toContain(`The runner "old-omen" is offline`);
        const unknown = placeChild(ask({ on: "radarsu-rog" }), [onDevice], undefined);
        expect(unknown.kind === "refused" && unknown.message).toContain(`"omen-runner" (on radarsu-omen)`);
    });

    // 2026-11-09: 46 of 114 spawns pinned "here", whole fan-outs after one refusal had offered it as the way through.
    it("never offers pinning this sandbox as the way out of a refusal", () => {
        for (const refused of [
            placeChild(ask({ shieldHolds: true }), [omen], undefined),
            placeChild(ask({ providerLabel: "Codex", travels: false }), [omen], undefined),
            placeChild(ask({ on: "laptop" }), [omen, asleep], undefined),
            placeChild(ask({ on: "omne" }), [omen], undefined),
        ]) {
            expect(refused.kind === "refused" && refused.message).not.toContain(`"here"`);
        }
    });
});

describe("a runner whose host wants its disk back", () => {
    const reason = "omen's C: drive is under the 95 GB it keeps for its owner.";
    const refusing: RunnerFacts = quiet({ freeDiskMb: 400_000, diskRefusal: { code: "host-rejected", reason } });

    it("refuses a child named onto it before it takes a seat, with the host's reason and the spawn that works", () => {
        const verdict = placeChild(ask(), [{ ...omen, facts: refusing }], undefined);
        expect(verdict.kind).toBe("refused");
        expect(verdict.kind === "refused" ? verdict.message : "").toBe(
            `The runner "omen" takes no new work that needs its disk: ${reason} Leave \`on\` out and it is placed where it can run, or spawn it there again once that machine has room.`,
        );
    });

    it("is never picked for a child nobody placed, and the note says why it stayed here", () => {
        expect(placeChild(ask({ on: undefined }), [{ ...omen, facts: refusing }], fleet(BUSY_HERE, ["omen", refusing]))).toEqual({
            kind: "here",
            note: `Running here, in this sandbox, since no runner had more room (omen takes no new work: ${reason}).`,
        });
        // Lifted, with room again: picked as before.
        expect(placeChild(ask({ on: undefined }), [omen], fleet(BUSY_HERE, ["omen", quiet({ freeDiskMb: 400_000 })]))).toMatchObject({ kind: "runner", runner: "omen" });
    });
});

describe("a child nobody placed", () => {
    it("stays here while this sandbox is calm, since moving it would cost a sync for nothing", () => {
        expect(placeChild(ask({ on: undefined }), [omen], fleet(CALM_HERE, ["omen", quiet()]))).toEqual({
            kind: "here",
            note: "Running here, in this sandbox, which has room.",
        });
    });

    it("goes to a calm runner while this sandbox is busy or full, naming the machine and the id to ask for later", () => {
        for (const here of [BUSY_HERE, FULL_HERE]) {
            expect(placeChild(ask({ on: undefined }), [omen], fleet(here, ["omen", quiet()]))).toMatchObject({ kind: "runner", runner: "omen" });
        }
        const named: ChildFleet = {
            here: FULL_HERE,
            machines: [fleetMachine({ id: "irt_1", name: "omen", online: true, facts: quiet(), agents: 0 }, { areas: false, shielded: false, travels: true })],
        };
        expect(placeChild(ask({ on: undefined }), [omen], named)).toEqual({
            kind: "runner",
            runner: "irt_1",
            note: `Running on omen (runner "irt_1"), which had more room than this sandbox.`,
        });
    });

    // A busy runner instead of a busy sandbox is a trade, not a relief.
    it("stays here when no runner is strictly better off, and says so", () => {
        const verdict = placeChild(ask({ on: undefined }), [omen], fleet(BUSY_HERE, ["omen", quiet({ load: 1 })]));
        expect(verdict).toEqual({ kind: "here", note: "Running here, in this sandbox, since no runner had more room." });
        // Six slots, six agents: as full as this sandbox.
        expect(placeChild(ask({ on: undefined }), [omen], fleet(FULL_HERE, ["omen", quiet(), 6]))).toMatchObject({ kind: "here" });
    });

    // A load average lags a minute behind; slots and memory do not.
    it("picks the runner with the most room, by a total order so equal machines never swap", () => {
        const roomier = fleet(FULL_HERE, ["busy", quiet({ load: 0.05 }), 4], ["free", quiet()]);
        expect(placeChild(ask({ on: undefined }), [omen], roomier)).toMatchObject({ runner: "free" });
        expect(placeChild(ask({ on: undefined }), [omen], fleet(FULL_HERE, ["b", quiet()], ["a", quiet()]))).toMatchObject({ runner: "a" });
    });

    it("keeps a child here that the shield holds or whose sign-in cannot travel, and says nothing on a fleetless sandbox", () => {
        const roomy = fleet(FULL_HERE, ["omen", quiet()]);
        expect(placeChild(ask({ on: undefined, shieldHolds: true }), [omen], roomy)).toEqual({ kind: "here", note: "Running here, in this sandbox." });
        expect(placeChild(ask({ on: undefined, travels: false }), [omen], roomy)).toEqual({ kind: "here", note: "Running here, in this sandbox." });
        expect(placeChild(ask({ on: undefined }), [], undefined)).toEqual({ kind: "here" });
    });
});

// shinobi-society, 2026-12-14: after its update the runner on omen had no Nix profile while its parent's Rust lived in
// one; three subagents placed there met `cargo: command not found`.
describe("a runner without this sandbox's Nix packages", () => {
    const bare = quiet({ nixPackages: [] });
    const lacking = lackingRunners(["intentic.rust", "fd"], [{ id: "omen", facts: bare }]);

    it("refuses a child named onto it, saying what it lacks and the spawn that works", () => {
        const verdict = placeChild(ask(), [{ ...omen, facts: bare }], undefined, lacking);
        expect(verdict.kind === "refused" ? verdict.message : "").toBe(
            `The runner "omen" has no Nix profile, so it lacks this sandbox's Nix packages intentic.rust and fd: a child there would not find their tools. Leave \`on\` out and it is placed where it can run, or spawn it there again once that runner has them.`,
        );
    });

    it("is passed over for a child nobody placed, and the note says what it lacks", () => {
        expect(placeChild(ask({ on: undefined }), [{ ...omen, facts: bare }], fleet(BUSY_HERE, ["omen", bare]), lacking)).toEqual({
            kind: "here",
            note: "Running here, in this sandbox: omen had more room, but it has no Nix profile, so it lacks this sandbox's Nix packages intentic.rust and fd.",
        });
        // Another runner that has them takes it.
        const rig = quiet({ nixPackages: ["intentic.rust", "fd"] });
        expect(placeChild(ask({ on: undefined }), [omen], fleet(BUSY_HERE, ["omen", bare], ["rig", rig, 2]), lacking)).toMatchObject({ kind: "runner", runner: "rig" });
        // Its contested room is not what keeps a light child here: it is no candidate at all.
        expect(roomContested(ask({ on: undefined }), fleet(BUSY_HERE, ["omen", bare, 4]), lacking)).toBe(false);
    });

    it("holds back only what is known: a runner that never said, or has them all, is placed as before", () => {
        expect(lackingRunners(["intentic.rust"], [{ id: "omen", facts: quiet() }]).size).toBe(0);
        expect(lackingRunners(["intentic.rust"], [{ id: "omen", facts: quiet({ nixPackages: ["fd", "intentic.rust"] }) }]).size).toBe(0);
        expect(lackingRunners(undefined, [{ id: "omen", facts: bare }]).size).toBe(0);
        expect(lackingRunners(["intentic.rust", "fd"], [{ id: "omen", facts: quiet({ nixPackages: ["fd"] }) }]).get("omen")).toBe("lacks this sandbox's Nix package intentic.rust");
    });
});

describe("contested runner room", () => {
    // Six slots, four taken: two left, the last ones a light child should leave to a heavy sibling.
    const tight = fleet(BUSY_HERE, ["omen", quiet(), 4]);

    it("is contested only while this sandbox is busy, not full, and the runner it would take is nearly out of slots", () => {
        expect(roomContested(ask({ on: undefined }), tight)).toBe(true);
        expect(roomContested(ask({ on: undefined }), fleet(BUSY_HERE, ["omen", quiet()]))).toBe(false);
        expect(roomContested(ask({ on: undefined }), fleet(FULL_HERE, ["omen", quiet(), 4]))).toBe(false);
        expect(roomContested(ask(), tight)).toBe(false);
    });

    it("keeps a light child here and sends a heavy or unsized one to the runner", () => {
        expect(placeChild(ask({ on: undefined, weight: "light" }), [omen], tight)).toMatchObject({ kind: "here", note: expect.stringContaining("light work") });
        expect(placeChild(ask({ on: undefined, weight: "heavy" }), [omen], tight)).toMatchObject({ kind: "runner", runner: "omen" });
        expect(placeChild(ask({ on: undefined }), [omen], tight)).toMatchObject({ kind: "runner", runner: "omen" });
        // Room to spare: a light child goes where the room is like any other.
        expect(placeChild(ask({ on: undefined, weight: "light" }), [omen], fleet(BUSY_HERE, ["omen", quiet()]))).toMatchObject({ kind: "runner" });
    });
});
