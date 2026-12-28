import { z } from "zod";
import { RunnerCommandFrameSchema, RunnerCommandSchema } from "../protocol/doors/runner-protocol.js";
import { AgentHarnessSchema, AgentProviderSchema } from "./agent.js";

// OFFLOADED WORK, as the in-sandbox `offload-run` command and the editor see it (settings `offload`): a heavy line this
// sandbox hands a runner on one of the owner's machines instead of running it itself.

// Whether a runner can take a line right now, asked before the tree is snapshotted, so a machine that is asleep costs
// nothing. `name` is the machine the runner sits on, the word the owner picked it by. Asked for OFFLOAD_ANY_RUNNER, it
// answers with the runner it picked, or not ready with no `why` when this sandbox has room, which runs the line here
// in silence.
export const OffloadTargetSchema = z.object({
    runner: z.string().min(1),
    name: z.string().min(1),
    ready: z.boolean(),
    // Why not, in the words the command prints before it runs the line here instead.
    why: z.string().optional(),
});
export type OffloadTarget = z.infer<typeof OffloadTargetSchema>;

// What a line needs of the machine it runs on, said by whoever starts it (`remote-run --needs mem=12G,gpu`); the
// daemon adds what the line took on its earlier runs (system/resources/queue/command-peaks.ts). A machine short of it is never picked.
export const OffloadNeedsSchema = z.object({
    memoryMb: z.number().int().positive().optional(),
    gpu: z.boolean().optional(),
});
export type OffloadNeeds = z.infer<typeof OffloadNeedsSchema>;

// The question `offload-run` asks before it snapshots anything. `eager` (remote-run's) picks the machine with the most
// room that fits even while this sandbox is calm; without it a line leaves only a busy sandbox, or one it does not fit.
// `label`, `command` and `dir` (where it runs, absolute in this sandbox) name the line as the sandbox's own heavy queue
// names it, so what it took on earlier runs, here or on a runner, counts.
export const OffloadTargetInputSchema = z.object({
    runner: z.string().min(1),
    memoryMb: z.coerce.number().int().positive().optional(),
    gpu: z.stringbool().optional(),
    eager: z.stringbool().optional(),
    label: z.string().min(1).max(80).optional(),
    command: z.string().max(4000).optional(),
    dir: z.string().max(4000).optional(),
});
export type OffloadTargetInput = z.infer<typeof OffloadTargetInputSchema>;

// What settings `offload.commands` names instead of one runner: whichever has the most room at the moment the command
// starts, and only while this sandbox is busy or cannot fit the line (runners/fleet-advice.ts `placeCommand`). While
// this sandbox is calm the command runs here without a word. Reserved: no runner is ever enrolled under it.
export const OFFLOAD_ANY_RUNNER = "auto";

// `dir` as in the question above; the runner has no use for it and is not sent it.
export const OffloadRunSchema = RunnerCommandSchema.extend({ runner: z.string().min(1), dir: z.string().max(4000).optional() });
export type OffloadRun = z.infer<typeof OffloadRunSchema>;

// What a run streams back: the runner's own frames, or one refusal when the runner could not take it after all (it went
// offline between the question and the run, or it predates offloading), which sends the line back here.
export const OffloadFrameSchema = z.union([...RunnerCommandFrameSchema.options, z.object({ kind: z.literal("refused"), why: z.string() })]);
export type OffloadFrame = z.infer<typeof OffloadFrameSchema>;

// One offloaded run as the runner card lists it: the recent ones, kept in memory, newest first.
export const OffloadRecordSchema = z.object({
    runId: z.string(),
    runner: z.string(),
    name: z.string(),
    label: z.string(),
    // The line, cut to a readable length.
    command: z.string(),
    startedAt: z.number(),
    endedAt: z.number().optional(),
    code: z.number().int().optional(),
    failure: z.string().optional(),
    // What the runner measured: the most memory the line held at once, and how long it ran there.
    peakMemoryMb: z.number().int().nonnegative().optional(),
    durationMs: z.number().int().nonnegative().optional(),
    // How much disk the runner's tree for it takes after the run.
    treeDiskMb: z.number().int().nonnegative().optional(),
});
export type OffloadRecord = z.infer<typeof OffloadRecordSchema>;

// One kind of heavy work the owner can send elsewhere: a heavy-command rule this sandbox queues (its id, as settings
// `offload.commands` keys it) and the pattern that sorts a line into it.
export const OffloadKindSchema = z.object({ id: z.string().min(1), pattern: z.string() });
export type OffloadKind = z.infer<typeof OffloadKindSchema>;

// A runner's idle reclaim (the daemon's runners/reclaim/runner-reclaim.ts), once the setting `runnerReclaimHours`: how many
// hours a runner on one of the owner's machines sits unused (no offloaded command, no conversation's turn) before it gives
// its disk back: every offload tree but the one each repository used last, the checkouts of conversations whose work is
// already back here, its Rust compiler cache past 2 GB, what its Docker no longer uses, and the files its turns left. After
// three times as long it keeps no offload tree and no compiler cache at all. Whatever it removes, the next command or turn
// that needs it makes again.
export const RUNNER_RECLAIM_HOURS = 24;

// NEW SESSIONS ACROSS THE OWNER'S MACHINES (settings `offload.sessions`, GET /offload/placement). One measure for every
// machine, this sandbox and each runner alike, and one judgement over it (runners/fleet-advice.ts), so the composer's
// suggestion, the placement menu and an automatic placement can never disagree about which machine has room.

// What happens to a new session while this machine is busy and another has room: `suggest` says so above the
// composer, `auto` starts it there unless the person keeps it here, `off` says nothing.
export const SessionsPlacementSchema = z.enum(["suggest", "auto", "off"]);
export type SessionsPlacement = z.infer<typeof SessionsPlacementSchema>;

// `calm` takes another agent without anyone noticing; `busy` takes one at a cost to the agents already running; `full`
// would hold or warn a person's next turn (the turn door's own figure).
export const MachineStandingSchema = z.enum(["calm", "busy", "full"]);
export type MachineStanding = z.infer<typeof MachineStandingSchema>;

// What made a machine busy or full: memory short of what an agent needs, memory stalling, CPUs saturated, as many
// agents running as it has slots for, or its disk too short for another agent's checkout and build: its room (the host's
// reserve for a runner that lends its machine, else the Windows drive under its engine where that is tighter) against
// what one more job grows, or the machine refusing disk work outright (`diskRefusal`).
export const MachineStrainSchema = z.enum(["memory", "memory-stall", "cpu", "agents", "disk"]);
export type MachineStrain = z.infer<typeof MachineStrainSchema>;

/* THE COMPUTER UNDER A MACHINE, IN FIGURES ITS OWNER CAN CHECK (2026-11-26). A machine's free memory is the tighter of its
   own budget and its host's room above the line under which the host counts as short (machine-facts.ts), so "1.9 GB
   free" on rog was Windows' Available less a 3.1 GB line nobody could see, while the sandbox itself had 10.5 GB and the
   WSL VM held 16.6 GB of Windows' memory. Said beside the verdict so the composer can name what is short: Windows' own
   figures as Task Manager shows them, and the VM's share and its unused part where that computer's agent reads them.
   Absent where the host says nothing of its memory (a Linux host, an agent older than the reading). */
export const MachineHostSchema = z.object({
    // The computer, by the word the owner knows it by (its device card).
    name: z.string().min(1),
    // What Windows could hand out now (its Available memory, standby cache included), and how much it has.
    availableMb: z.number().int().nonnegative(),
    totalMb: z.number().int().positive(),
    // The line under which it counts as short (hosts.ts hostMemoryLowBytes): never counted as room for new work.
    reserveMb: z.number().int().nonnegative(),
    // The WSL VM's footprint in Windows' memory, and the part of it free inside the VM but too fragmented to hand back
    // (hosts.ts GuestFreeMemorySchema `strandedBytes`); each absent where that computer's agent did not read it.
    vmMb: z.number().int().nonnegative().optional(),
    vmUnusedMb: z.number().int().nonnegative().optional(),
    // What the machine's own budget has free, before its host's room is folded in; absent where nothing measures it.
    ownFreeMb: z.number().int().nonnegative().optional(),
    // Whether the host's room, not the machine's own budget, is what its free memory came to: the host is what is short.
    binding: z.boolean(),
});
export type MachineHost = z.infer<typeof MachineHostSchema>;

export const MachineLoadSchema = z.object({
    standing: MachineStandingSchema,
    // Why it is not calm, strongest first; empty when it is.
    strain: z.array(MachineStrainSchema),
    cpus: z.number().int().positive(),
    // The one-minute load average over the cores: 1 is every core busy.
    load: z.number().nonnegative(),
    // What its resource budget has free, and the limit that is measured against; absent where nothing measures it.
    memoryFreeMb: z.number().int().nonnegative().optional(),
    memoryLimitMb: z.number().int().positive().optional(),
    // What work may still add to its disk: a runner's room under its host's reserve, else what its workspace's disk has
    // free, by the tighter of the volume and the host drive under it.
    diskFreeMb: z.number().int().nonnegative().optional(),
    // (2026-12-08) Why it takes no work that writes its disk now, in one sentence for its people (RunnerFacts
    // `diskRefusal`): its disk reads full while this is present.
    diskRefusal: z.string().min(1).optional(),
    // Conversations running a turn there now, and how many it holds at once (the fan-out scheduler's own slots).
    agents: z.number().int().nonnegative(),
    slots: z.number().int().positive(),
    // The share of the machine still free by its tightest measure (slots, memory, CPU), so two machines of different
    // sizes compare: 0 is none, 1 is idle.
    headroom: z.number().min(0).max(1),
    // (2026-11-26) The computer it runs on, as that computer's agent last said (MachineHostSchema); absent where it says
    // nothing of its memory.
    host: MachineHostSchema.optional(),
});
export type MachineLoad = z.infer<typeof MachineLoadSchema>;

// Why a new session could not start on a runner right now: the machine is asleep, it has never said how big it is, the
// draft signs in through a program that keeps its sign-in here, that runner's build is too old to use this sandbox's
// sign-in for it (an update ends that), the privacy shield keeps it here, or the person is limited to folders a runner
// cannot fence.
export const FleetUnfitSchema = z.enum(["offline", "unmeasured", "credentials", "outdated", "privacy", "areas"]);
export type FleetUnfit = z.infer<typeof FleetUnfitSchema>;

export const FleetMachineSchema = z.object({
    runner: z.string().min(1),
    // The machine the runner sits on, the word the owner knows it by.
    name: z.string().min(1),
    online: z.boolean(),
    // Absent while it is offline or has never been measured.
    load: MachineLoadSchema.optional(),
    // Absent when a new session could start there now.
    unfit: FleetUnfitSchema.optional(),
});
export type FleetMachine = z.infer<typeof FleetMachineSchema>;

export const FleetAdviceInputSchema = z.object({
    // The draft's provider and harness, which decide whether its credential can reach a runner; absent reads as the
    // sandbox's defaults.
    agent: AgentProviderSchema.optional(),
    harness: AgentHarnessSchema.optional(),
    // The draft's conversation, which the privacy shield may trust on its own.
    conversationId: z.string().min(1).optional(),
});
export type FleetAdviceInput = z.infer<typeof FleetAdviceInputSchema>;

// A runner to start on, with the machine it sits on.
export const FleetPlaceSchema = z.object({ runner: z.string().min(1), name: z.string().min(1) });
export type FleetPlace = z.infer<typeof FleetPlaceSchema>;

export const FleetAdviceSchema = z.object({
    mode: SessionsPlacementSchema,
    here: MachineLoadSchema,
    machines: z.array(FleetMachineSchema),
    // Where a new session should start instead of here: absent while here is calm, or when no machine is better off.
    suggestion: FleetPlaceSchema.optional(),
    // (2026-12-27) The other runners better off than here, best first: what a session the suggested one cannot take is
    // offered instead. Absent where there is none, and from a daemon older than it.
    others: z.array(FleetPlaceSchema).optional(),
    // (2026-11-26) Whether a press would free memory for the computer this sandbox runs on now (POST /system/memory/reclaim):
    // that computer says what memory it has, the kernel here takes a reclaim, and (2026-12-28) this sandbox holds enough
    // file cache to give, is not short itself, and no press just came to nothing. Absent from a daemon older than it.
    reclaim: z.boolean().optional(),
});
export type FleetAdvice = z.infer<typeof FleetAdviceSchema>;

/* ONE MACHINE, ONE ANSWER (2026-11-29). The advice was read once per draft, keyed by its provider, harness and
   conversation, although only whether the session may leave this machine at all depends on the draft. Two drafts open
   side by side on rog then disagreed for seconds about whether rog was short of memory, each waiting on its own read,
   and a draft whose model could not go to a runner said nothing about it at all. How full every machine is now comes
   from one read every composer shares (GET /offload/fleet, judged for a session that could go anywhere), and the
   draft's own part from a read that measures nothing (GET /offload/fit); `adviceForSession` joins the two, the same
   way the daemon does for GET /offload/placement. */

// Why a session could not leave this machine for any runner: the same for every runner, unlike `offline`, `unmeasured`
// and `outdated`, which are each runner's own.
export const SessionUnfitSchema = FleetUnfitSchema.extract(["credentials", "privacy", "areas"]);
export type SessionUnfit = z.infer<typeof SessionUnfitSchema>;

export const FleetFitSchema = z.object({
    // Absent when nothing of the session's own keeps it here.
    unfit: SessionUnfitSchema.optional(),
    // (2026-12-27) The runners whose build cannot use this session's sign-in yet, by id. It was `credentials`, so with
    // omen a release behind the composer said of Codex, which runs on any current runner, "This model only runs here".
    // Absent where there is none.
    outdated: z.array(z.string().min(1)).optional(),
});
export type FleetFit = z.infer<typeof FleetFitSchema>;

// The advice for one session, from the fleet as it stands for any session: a session that cannot leave this machine
// finds every runner that could have taken it unfit for its own reason, and nothing suggested; one that only some
// runners' builds can take is suggested the best of the rest.
export const adviceForSession = (fleet: FleetAdvice, { unfit, outdated = [] }: FleetFit): FleetAdvice => {
    const reason = (runner: string): FleetUnfit | undefined => unfit ?? (outdated.includes(runner) ? "outdated" : undefined);
    const { suggestion, others = [], ...rest } = fleet;
    const [best, ...next] = [...(suggestion === undefined ? [] : [suggestion]), ...others].filter(({ runner }) => reason(runner) === undefined);
    return {
        ...rest,
        machines: fleet.machines.map((machine) => {
            const why = machine.unfit ?? reason(machine.runner);
            return why === undefined ? machine : { ...machine, unfit: why };
        }),
        ...(best === undefined ? {} : { suggestion: best }),
        ...(next.length === 0 ? {} : { others: next }),
    };
};

// While this sandbox is full and at least one runner is calm, the machines with room by the word the owner knows each by:
// what a turn is told so that work it can send elsewhere goes there. Absent otherwise.
export const FleetPressureSchema = z.object({ roomy: z.array(z.string().min(1)).min(1) });
export type FleetPressure = z.infer<typeof FleetPressureSchema>;
