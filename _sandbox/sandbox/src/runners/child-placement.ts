import type { FleetMachine, MachineLoad } from "@intentic/sandbox-contract/schemas/offload";
import type { RunnerSummary } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { suggestionFor } from "./fleet-advice.js";

/* WHERE A SPAWNED CHILD RUNS, AND WHAT ITS PARENT IS TOLD. A machine the parent names is a promise to whoever asked for
   it: the child runs there, or the spawn is refused before it takes a seat, with the reason and the spawn that would work.
   It used to fall back in silence (the privacy shield, an offline or misspelled runner) or start there and fail late with
   a sign-in message that was not true (a Codex or Devin child, whose sign-in no runner was lent before 2026-12-27), and on
   2026-10-28 an orchestrator was left to guess from a container hostname whether its children had run where it said.

   A child nobody placed is judged like a new session (fleet-advice.ts): it stays here while this sandbox is calm, which
   costs no sync and keeps every tool it has here, and otherwise goes to the runner strictly better off by standing and by
   headroom. The refusals point back at leaving `on` out, never at pinning `"here"`: on 2026-11-09, 46 of 114 spawns
   named "here", whole fan-outs at a time, after a refusal had taught their parent that pinning was the way through.

   A runner known to lack what this sandbox's environment provides (`lacking`, environment/nix/nix-runner-gap.ts: its Nix profile
   without this sandbox's packages) is no machine for either: the fleet passes over it, and a child named onto it is
   refused with what it lacks, rather than started there to meet `command not found` (shinobi-society, 2026-12-14).

   So is a runner too old for a child's turn (`outdated`), until 2026-12-28 found out only as the turn was sent: the child
   started there, was refused, and went on here, which its parent heard as news that ended its wait. The fleet passes over
   it. A child named onto it goes there where its turn can have it updated first, and is refused where it cannot. */

export interface ChildPlacementAsk {
    // `on` as the parent gave it: a runner's id, "here", or undefined for the fleet's pick.
    readonly on: string | undefined;
    // The provider's name as people read it ("Codex"), for the sentences below.
    readonly providerLabel: string;
    // Whether this sandbox can lend this provider and harness's sign-in to a runner (sign-ins/reach.ts signInLends).
    readonly travels: boolean;
    // The runners whose build cannot use that sign-in yet, by id; an update ends it.
    readonly older?: ReadonlySet<string>;
    // The runners whose build takes no turn of a spawned child, by id (runner-dispatch.ts tooOldForChild).
    readonly outdated?: ReadonlyMap<string, OutdatedRunner>;
    // Whether the provider also runs in the Claude Code harness, whose sign-in reaches every runner.
    readonly claudeCodeLoop: boolean;
    // Whether the privacy shield keeps this provider in this sandbox.
    readonly shieldHolds: boolean;
    // How heavy the child's task reads (subagent-sizing.ts), asked only when runner room is contested; absent reads heavy.
    readonly weight?: ChildWeight | undefined;
}

/** A runner too old for a child's turn: the build it runs and, for a child named onto it, why it cannot be updated first. */
export interface OutdatedRunner {
    readonly version: string;
    // Absent where the child's turn has it updated and waits for that, so the child is placed there as asked.
    readonly heldUp?: string;
}

// Heavy work builds, tests or type-checks; light work reads, searches and writes prose.
export type ChildWeight = "light" | "heavy";

/** The machines a child nobody placed could go to, measured with what this daemon placed but cannot see running yet. */
export interface ChildFleet {
    readonly here: MachineLoad;
    // Every runner, judged for this child (fleetMachine with its fit): the session advice's own verdicts.
    readonly machines: readonly FleetMachine[];
}

export type ChildPlacementVerdict =
    | { readonly kind: "here"; readonly note?: string }
    | { readonly kind: "runner"; readonly runner: string; readonly note: string }
    | { readonly kind: "refused"; readonly message: string };

// What every refusal offers first: the spawn without a machine, which places it wherever it can run.
const LEAVE_IT_OUT = "leave `on` out and it is placed where it can run";

// Free slots at or below which the best runner's room is contested: a light child keeps them for a heavy sibling. The last
// third, two at least: a runner reads busy from three quarters full and is then no better off than a busy sandbox, so two
// of the twelve an eight-core machine holds would never be asked about.
const contestedSlots = (slots: number): number => Math.max(2, slots / 3);

/** The runners known to lack what this sandbox's environment provides, by id, each with what (environment/nix/nix-runner-gap.ts lackingRunners). */
export type LackingRunners = ReadonlyMap<string, string>;
const NOTHING_LACKING: LackingRunners = new Map();

const known = (runners: readonly RunnerSummary[]): string =>
    runners.length === 0
        ? "This sandbox has no runners."
        : `Its runners: ${runners.map((runner) => `"${runner.id}"${runner.host === undefined ? "" : ` (on ${runner.host})`}${runner.online ? "" : " (offline)"}`).join(", ")}.`;

/**
 * The runner `on` names: a runner's id, else the device it runs on (its `host`, any case), an online one first. A parent
 * names the machine it knows: in the shinobi-society audit (2026-11-17) `on: "radarsu-omen"`, the device, was refused
 * while that device's runner "omen-runner" sat online. Undefined when it names neither.
 */
const resolveRunner = (on: string, runners: readonly RunnerSummary[]): RunnerSummary | undefined => {
    const byId = runners.find((entry) => entry.id === on);
    if (byId !== undefined) {
        return byId;
    }
    const wanted = on.toLowerCase();
    const onHost = runners.filter((entry) => entry.host?.toLowerCase() === wanted);
    return onHost.find((entry) => entry.online) ?? onHost[0];
};

// Why a named machine cannot take this child, or undefined when it can.
const unmet = (ask: ChildPlacementAsk, runner: string, runners: readonly RunnerSummary[], lacking: LackingRunners): string | undefined => {
    const summary = resolveRunner(runner, runners);
    if (summary === undefined) {
        return `There is no runner named "${runner}". ${known(runners)} Name one of them, or ${LEAVE_IT_OUT}.`;
    }
    if (!summary.online || summary.facts === undefined) {
        return `The runner "${runner}" is offline. ${capitalised(LEAVE_IT_OUT)}, or wake that machine and spawn again.`;
    }
    // Its checkout would be refused there: the machine wants its disk back, or has no room for one (storage/disk-room/disk-room.ts).
    if (summary.facts.diskRefusal !== undefined) {
        return `The runner "${runner}" takes no new work that needs its disk: ${summary.facts.diskRefusal.reason} ${capitalised(LEAVE_IT_OUT)}, or spawn it there again once that machine has room.`;
    }
    const lack = lacking.get(summary.id);
    if (lack !== undefined) {
        return `The runner "${runner}" ${lack}: a child there would not find their tools. ${capitalised(LEAVE_IT_OUT)}, or spawn it there again once that runner has them.`;
    }
    if (ask.shieldHolds) {
        return (
            `The privacy shield keeps ${ask.providerLabel} in this sandbox: on "${runner}" it would call ${ask.providerLabel} from that machine, ` +
            `where the shield cannot mask what it sends. Leave \`on\` out and it runs here, or ask the owner to trust ${ask.providerLabel} in Privacy & safety.`
        );
    }
    if (!ask.travels) {
        return ask.claudeCodeLoop
            ? `${ask.providerLabel} in this harness cannot run on "${runner}": a program keeps that sign-in in this sandbox. Spawn it with ` +
                  `harness: "claude-code" to run it on "${runner}" through this sandbox's account, or leave \`on\` out and it runs here.`
            : `${ask.providerLabel} cannot run on "${runner}": a program keeps its sign-in in this sandbox. Leave \`on\` out and it runs here.`;
    }
    if (ask.older?.has(summary.id) === true) {
        return `The runner "${runner}" runs an older build that cannot use this sandbox's ${ask.providerLabel} sign-in. ${capitalised(LEAVE_IT_OUT)}, or spawn it there again once that runner is updated (Devices).`;
    }
    const outdated = ask.outdated?.get(summary.id);
    if (outdated?.heldUp !== undefined) {
        return `The runner "${runner}" runs an older build (${outdated.version}) that takes no subagent. ${outdated.heldUp} ${capitalised(LEAVE_IT_OUT)}, or spawn it there again once that runner is updated.`;
    }
    return undefined;
};

const capitalised = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

// The runners a child nobody placed passes over, each with why: those that lack something of this sandbox's, and those
// too old for its turn, which would only refuse it there. One of these is updated once it is idle (system/updates/runner-updates.ts).
const passedOver = (ask: ChildPlacementAsk, lacking: LackingRunners): LackingRunners =>
    ask.outdated === undefined || ask.outdated.size === 0
        ? lacking
        : new Map([...[...ask.outdated].map(([id, { version }]) => [id, `runs an older build (${version}) that takes no subagent until it is updated`] as const), ...lacking]);

// The runner a child nobody placed would go to, with its verdict, or undefined when it stays here. A runner `lacking`
// names is passed over.
const fleetPick = (fleet: ChildFleet, lacking: LackingRunners = NOTHING_LACKING): { readonly machine: FleetMachine; readonly load: MachineLoad } | undefined => {
    const picked = suggestionFor(
        "auto",
        fleet.here,
        fleet.machines.filter((machine) => !lacking.has(machine.runner)),
    );
    const machine = picked === undefined ? undefined : fleet.machines.find((entry) => entry.runner === picked.runner);
    return machine?.load === undefined ? undefined : { machine, load: machine.load };
};

// "Running on omen (runner "irt_…")": the machine first, since that is the word the owner knows; the id for a later `on`.
const runnerWords = (machine: FleetMachine): string => (machine.name === machine.runner ? `the runner "${machine.runner}"` : `${machine.name} (runner "${machine.runner}")`);

// The runners that refuse disk work and why, as a clause: the reason a child stayed here that its parent can act on.
const diskRefusals = (fleet: ChildFleet): string => {
    const refusing = fleet.machines.flatMap((machine) => (machine.load?.diskRefusal === undefined ? [] : [`${machine.name} takes no new work: ${machine.load.diskRefusal}`]));
    return refusing.length === 0 ? "" : ` (${refusing.join("; ")})`;
};

/**
 * Whether the room a child would take is contested: this sandbox is busy but not full, so a light child still runs here,
 * and the runner it would go to has no more than contestedSlots left. Only then is its weight worth asking.
 */
export const roomContested = (ask: ChildPlacementAsk, fleet: ChildFleet | undefined, lacking: LackingRunners = NOTHING_LACKING): boolean => {
    if (ask.on !== undefined || ask.shieldHolds || !ask.travels || fleet === undefined || fleet.here.standing !== "busy") {
        return false;
    }
    const pick = fleetPick(fleet, passedOver(ask, lacking));
    return pick !== undefined && pick.load.slots - pick.load.agents <= contestedSlots(pick.load.slots);
};

// Why a child nobody placed stays here when the fleet had no runner for it: the runner it would have gone to but for
// what that runner lacks, else here's own room or no runner having more. Undefined (no note) without a runner online.
const stayingNote = (fleet: ChildFleet, lacking: LackingRunners, anyOnline: boolean): string | undefined => {
    const passed = lacking.size === 0 ? undefined : fleetPick(fleet);
    const lack = passed === undefined ? undefined : lacking.get(passed.machine.runner);
    if (passed !== undefined && lack !== undefined) {
        return `Running here, in this sandbox: ${passed.machine.name} had more room, but it ${lack}.`;
    }
    const why = fleet.here.standing === "calm" ? "which has room" : `since no runner had more room${diskRefusals(fleet)}`;
    return anyOnline ? `Running here, in this sandbox, ${why}.` : undefined;
};

// Where a child nobody placed goes: here while it cannot leave or the fleet has no runner for it, else the fleet's pick.
const placeUnplaced = (ask: ChildPlacementAsk, runners: readonly RunnerSummary[], fleet: ChildFleet | undefined, lacking: LackingRunners): ChildPlacementVerdict => {
    // Said only where a runner was there to be picked, so a fleetless sandbox's notes stay as they were.
    const anyOnline = runners.some((runner) => runner.online);
    if (ask.shieldHolds || !ask.travels || fleet === undefined) {
        return anyOnline ? { kind: "here", note: "Running here, in this sandbox." } : { kind: "here" };
    }
    const passed = passedOver(ask, lacking);
    const pick = fleetPick(fleet, passed);
    if (pick === undefined) {
        const note = stayingNote(fleet, passed, anyOnline);
        return note === undefined ? { kind: "here" } : { kind: "here", note };
    }
    if (ask.weight === "light" && roomContested(ask, fleet, lacking)) {
        return { kind: "here", note: `Running here, in this sandbox: its task reads as light work, and ${pick.machine.name}'s last free slots are kept for heavier work.` };
    }
    return { kind: "runner", runner: pick.machine.runner, note: `Running on ${runnerWords(pick.machine)}, which had more room than this sandbox.` };
};

/**
 * Where a child goes: the machine it was asked onto, the fleet's pick, or a refusal naming the spawn that would work.
 * `lacking`: the runners known to lack what this sandbox's environment provides, which take no child.
 */
export const placeChild = (
    ask: ChildPlacementAsk,
    runners: readonly RunnerSummary[],
    fleet: ChildFleet | undefined,
    lacking: LackingRunners = NOTHING_LACKING,
): ChildPlacementVerdict => {
    if (ask.on === "here") {
        return { kind: "here" };
    }
    if (ask.on === undefined) {
        return placeUnplaced(ask, runners, fleet, lacking);
    }
    // The resolved id from here on: it is what the dispatch, the book and the turn's placement name.
    const runner = resolveRunner(ask.on, runners)?.id ?? ask.on;
    const refusal = unmet(ask, runner, runners, lacking);
    if (refusal !== undefined) {
        return { kind: "refused", message: refusal };
    }
    const named = runner === ask.on ? `the runner "${runner}"` : `the runner "${runner}" on ${ask.on}`;
    return { kind: "runner", runner, note: `Running on ${named}.` };
};

/** Where the child's turn is dispatched, as runChildTurn takes it. */
export const dispatchOf = (verdict: ChildPlacementVerdict): "local" | { readonly runner: string } =>
    verdict.kind === "runner" ? { runner: verdict.runner } : "local";

/** The placement its turn input records, absent for here. */
export const placementOf = (verdict: ChildPlacementVerdict): { readonly kind: "runner"; readonly id: string } | undefined =>
    verdict.kind === "runner" ? { kind: "runner", id: verdict.runner } : undefined;
