import type { RunnerFacts, RunnerSummary } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { runnerTitle } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { type FleetMachine, type FleetUnfit, type MachineLoad, SessionUnfitSchema } from "@intentic/sandbox-contract/schemas/offload";

/* EVERY RUNNER IS LISTED, AND ONE THAT CANNOT TAKE THE CHAT SAYS WHY (2026-12-29). The owner, over a menu with no word of
   his runners: "I believe it would be cleaner if we named reason ... or allowing to display them and naming for each one
   a reason". What a runner is to one chat, decided once here for the menu's row ("All runners are busy") and the picker
   behind it (a line under each); the words are fleetWords.ts's, whose tables fail to compile over a reason they lack. */

// Why the chat cannot start on a runner now. Not `unmeasured`: it takes a turn, it only never said how big it is.
export type SeatHold = Exclude<FleetUnfit, "unmeasured"> | `updating`;

export interface RunnerSeat {
    readonly runner: string;
    readonly name: string;
    // Absent where the chat can start there, however busy it is: that is the person's call.
    readonly hold: SeatHold | undefined;
    // How full it is, once the fleet's read has answered for it; its own last figures until then.
    readonly load: MachineLoad | undefined;
    readonly facts: Pick<RunnerFacts, "cpus" | "load"> | undefined;
    // An older build than this sandbox's, which takes turns all the same.
    readonly behind: boolean;
}

// `machine` is the runner in this chat's advice, absent before it answers and for a chat already sent. The list is pushed
// and the advice is not, so one the list has connected and the advice has away is one the daemon keeps work off while its
// update is under way (sandbox runners/fleet/runner-drain.ts).
const holdOf = (runner: RunnerSummary, machine: FleetMachine | undefined, updating: boolean): SeatHold | undefined => {
    if (updating) {
        return `updating`;
    }
    if (!runner.online) {
        return `offline`;
    }
    const unfit = machine?.unfit;
    return unfit === `offline` ? `updating` : unfit === `unmeasured` ? undefined : unfit;
};

export const seatOf = (runner: RunnerSummary, machine: FleetMachine | undefined, updating: boolean): RunnerSeat => ({
    runner: runner.id,
    name: runnerTitle(runner),
    hold: holdOf(runner, machine, updating),
    load: machine?.load,
    facts: runner.facts,
    behind: runner.parity === `outdated`,
});

// What the runners come to for the chat, in one answer: the ones with room, or the one reason none has it (`only` is the
// runner, where there is just one to name). `mixed` where they differ.
export type SeatsVerdict =
    | { readonly kind: `room`; readonly seats: readonly RunnerSeat[] }
    | { readonly kind: `none`; readonly why: SeatHold | `busy`; readonly only: RunnerSeat | undefined }
    | { readonly kind: `mixed` };

// Undefined with nothing to say: no runners, or one that could take it and whose room nobody has read yet.
export const seatsVerdict = (seats: readonly RunnerSeat[]): SeatsVerdict | undefined => {
    const open = seats.filter(({ hold }) => hold === undefined);
    const roomy = open.filter(({ load }) => load?.standing === `calm`);
    if (roomy.length > 0) {
        return { kind: `room`, seats: roomy };
    }
    const [first] = seats;
    if (first === undefined || open.some(({ load }) => load === undefined)) {
        return undefined;
    }
    const only = seats.length === 1 ? first : undefined;
    // The chat's own reason holds for every runner, a sleeping one included.
    const own = seats.find(({ hold }) => SessionUnfitSchema.safeParse(hold).success)?.hold;
    if (own !== undefined) {
        return { kind: `none`, why: own, only };
    }
    const why = first.hold ?? `busy`;
    return seats.every(({ hold }) => (hold ?? `busy`) === why) ? { kind: `none`, why, only } : { kind: `mixed` };
};
