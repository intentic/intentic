import { COST_BYTES, PERSON_RESERVE_BYTES, STALL_PERCENT, STALL_SUSTAINED_PERCENT } from "@intentic/constants/memory-room";
import { withRuntimeDefaults } from "@intentic/sandbox-contract/schemas/agent";
import {
    adviceForSession,
    type FleetAdvice,
    type FleetAdviceInput,
    type FleetFit,
    type FleetMachine,
    type FleetPlace,
    type FleetUnfit,
    type MachineLoad,
    type MachineStanding,
    type MachineStrain,
    type SessionsPlacement,
    type FleetPressure,
    type MachineHost,
    type OffloadNeeds,
    type SessionUnfit,
} from "@intentic/sandbox-contract/schemas/offload";
import type { RunnerFacts } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { Services } from "../composition.js";
import { hostRoomFrom } from "../hosts/host-room.js";
import { opt } from "../opt.js";
import { refreshRunnerFacts } from "./fleet-facts.js";
import { runnerDraining } from "./fleet/runner-drain.js";
import { lackingRunners, parentNixPackages } from "../environment/nix/nix-runner-gap.js";
import { budgetFigures, type HereFacts, hereFacts, onHost } from "./machine-facts.js";
import { runnerSlots } from "./runner-scheduler.js";
import { signInLends, unreachedOn } from "./sign-ins/reach.js";

// WHICH MACHINE A NEW SESSION SHOULD START ON (settings `offload.sessions`, GET /offload/placement). Every machine, this
// sandbox and each runner alike, is measured by one ruler (machine-facts.ts) and judged by one rule (`machineLoad`), so
// the composer's suggestion, the placement menu and an automatic placement read the same verdict. A runner is
// suggested only when this machine is busy, that one is strictly better off, and the session could actually start
// there: the turn would refuse otherwise (stream-agent.ts), and a suggestion that ends in a refusal is worse than none.
// The same reading and the same rule place a spawned child nobody placed (child-placement.ts) and a heavy command sent
// to "any machine with room" (`placeCommand`), so a session, a subagent and a test run never disagree about which
// machine has room.

const MB = 1_048_576;
// What one more agent takes, the figure the turn door and the fan-out's slots reserve per agent.
const AGENT_MB = COST_BYTES.agentRuntime / MB;
// Below this free, a person's next turn is warned about memory (the turn door's attended need).
const PERSON_NEED_MB = PERSON_RESERVE_BYTES / MB;
// Room for fewer agents than this is busy: the next one fits, the one after may not.
const BUSY_AGENTS_OF_MEMORY = 3;
// Load averages over the cores (1 = every core busy) and CPU pressure (percent of ten seconds something waited for a
// CPU). Agents mostly wait on their model, so CPU says busy only once builds and tests are saturating it; tighter
// pressure thresholds (35% busy, 65% full) keep an 8-core runner with 12 slots from accepting more turns when local
// compilers or LLMs are already starving the cores.
const CPU_BUSY_LOAD = 0.9;
const CPU_FULL_LOAD = 1.5;
const CPU_BUSY_PRESSURE = 35;
const CPU_FULL_PRESSURE = 65;
// The share of a machine's slots in use from which it reads busy.
const AGENTS_BUSY_SHARE = 0.75;
/* DISK IS ROOM TOO (2026-11-24). Placement weighed memory and CPU alone, so omen took ten subagents at 02:06 while its C:
   drive was filling (each a checkout and a Rust build), and at 05:12 Docker Desktop died with all of them on it.
   ROOM AGAINST THE JOB (2026-12-08). Fixed lines (full under 10 GB, busy under 30) said nothing of what the machine's
   owner keeps for himself: a machine that lends itself keeps a reserve of its drive for its owner and CI, and its runner
   reports the room above it less what it already promised (machine-facts.ts, storage/disk-room/disk-room.ts). So a machine is full
   on disk while it refuses disk work (RunnerFacts `diskRefusal`: its host wants its disk back, or no room is left), or
   when its room is short of one more job (AGENT_DISK_MB, a few gigabytes for a checkout and its build, unless the caller
   knows better); busy under room for BUSY_JOBS_OF_DISK of them, so it takes one only when nothing calmer has room. Its
   room in jobs is part of its headroom, so of two runners the one with more room is the better off. */
const AGENT_DISK_MB = 5 * 1024;
const BUSY_JOBS_OF_DISK = 3;

const RANK = { calm: 0, busy: 1, full: 2 } as const satisfies Readonly<Record<MachineStanding, number>>;

const round2 = (value: number): number => Math.round(value * 100) / 100;
const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

// Strains that leave no room at all, and strains that only cost the agents already running; each list in the order a
// reader should hear them.
interface Strains {
    readonly full: MachineStrain[];
    readonly busy: MachineStrain[];
}

// Memory's part of the strains: free memory against a person's turn and the stall, each full or busy.
const memoryStrainsOf = (facts: Pick<RunnerFacts, "memoryFreeMb" | "memoryStall">): Strains => {
    const full: MachineStrain[] = [];
    const busy: MachineStrain[] = [];
    const free = facts.memoryFreeMb;
    if (free !== undefined && free < PERSON_NEED_MB) {
        full.push("memory");
    } else if (free !== undefined && free < PERSON_NEED_MB + (BUSY_AGENTS_OF_MEMORY - 1) * AGENT_MB) {
        busy.push("memory");
    }
    const stall = facts.memoryStall ?? 0;
    if (stall >= STALL_PERCENT) {
        full.push("memory-stall");
    } else if (stall >= STALL_SUSTAINED_PERCENT) {
        busy.push("memory-stall");
    }
    return { full, busy };
};

/** A machine whose memory is strained at all: busy (room for fewer than a few more agents) or full, or stalling. */
const memoryStrained = (facts: Pick<RunnerFacts, "memoryFreeMb" | "memoryStall">): boolean => {
    const { full, busy } = memoryStrainsOf(facts);
    return full.length + busy.length > 0;
};

/**
 * Whether this sandbox is short of memory now, by the reading its turn door admits by with its host's room folded in
 * (machine-facts.ts budgetFigures): what work nobody asked for (a dictation model loaded on a guess, an idle one kept)
 * gives way to. Busy counts, not only full: a model of nearly a gigabyte loaded on a guess is what would take a busy
 * machine to full (2026-11-26, rog: the composer said "busy, 1.9 GB free" while a hover loaded 856 MB). A budget that
 * cannot be read is no shortage.
 */
export const shortOfMemory = async (budget: Pick<Services["resources"], "snapshot">): Promise<boolean> =>
    // an unreadable budget measures nothing, and nothing measured is never "short" (host-room.ts fails open the same way).
    memoryStrained(budgetFigures(await budget.snapshot().catch(() => undefined)));

const strainsOf = (facts: RunnerFacts, agents: number, slots: number, diskNeedMb: number): Strains => {
    const { full, busy } = memoryStrainsOf(facts);
    const pressure = facts.cpuPressure ?? 0;
    if (facts.load >= CPU_FULL_LOAD || pressure >= CPU_FULL_PRESSURE) {
        full.push("cpu");
    } else if (facts.load >= CPU_BUSY_LOAD || pressure >= CPU_BUSY_PRESSURE) {
        busy.push("cpu");
    }
    if (agents >= slots) {
        full.push("agents");
    } else if (agents >= Math.ceil(slots * AGENTS_BUSY_SHARE)) {
        busy.push("agents");
    }
    if (facts.diskRefusal !== undefined || facts.freeDiskMb < diskNeedMb) {
        full.push("disk");
    } else if (facts.freeDiskMb < BUSY_JOBS_OF_DISK * diskNeedMb) {
        busy.push("disk");
    }
    return { full, busy };
};

// Its disk room in jobs of `diskNeedMb` against its slots, 0 while it refuses disk work: what of it is still free on disk.
const diskRoomOf = (facts: RunnerFacts, slots: number, diskNeedMb: number): number =>
    facts.diskRefusal === undefined ? Math.floor(facts.freeDiskMb / Math.max(1, diskNeedMb)) / slots : 0;

// One machine's verdict from its facts and the conversations running there. Slots are sized by the memory its budget
// is limited to where it says, else the machine's, the same ceiling the fan-out scheduler places by. `host` is the
// computer under it where that computer said what memory it has (machine-facts.ts hostOf), said beside the verdict.
// `diskNeedMb`: what the job being placed is expected to grow its disk by.
export const machineLoad = (facts: RunnerFacts, agents: number, host?: MachineHost, diskNeedMb: number = AGENT_DISK_MB): MachineLoad => {
    const slots = runnerSlots({ ...facts, memoryMb: facts.memoryLimitMb ?? facts.memoryMb });
    const { full, busy } = strainsOf(facts, agents, slots, diskNeedMb);
    const standing: MachineStanding = full.length > 0 ? "full" : busy.length > 0 ? "busy" : "calm";
    const slotRoom = Math.max(0, slots - agents) / slots;
    // Free memory in agents beyond a person's own reserve, against the slots, so a big idle machine reads as roomy.
    const memoryRoom = facts.memoryFreeMb === undefined ? 1 : Math.floor(Math.max(0, facts.memoryFreeMb - PERSON_NEED_MB) / AGENT_MB) / slots;
    const cpuRoom = 1 - Math.max(facts.load, (facts.cpuPressure ?? 0) / 100);
    return {
        standing,
        strain: [...full, ...busy],
        cpus: facts.cpus,
        load: facts.load,
        ...opt("memoryFreeMb", facts.memoryFreeMb),
        ...opt("memoryLimitMb", facts.memoryLimitMb),
        diskFreeMb: facts.freeDiskMb,
        ...opt("diskRefusal", facts.diskRefusal?.reason),
        agents,
        slots,
        headroom: round2(clamp01(Math.min(slotRoom, memoryRoom, cpuRoom, diskRoomOf(facts, slots, diskNeedMb)))),
        ...opt("host", host),
    };
};

// What decides whether a runner could take a new session at all, apart from how full it is.
export interface SessionFit {
    // The caller is limited to some folders of the workspace, which a runner cannot fence (stream-agent.ts refuses it).
    readonly areas: boolean;
    // The privacy shield masks for this provider, and a runner would call it from past the shield.
    readonly shielded: boolean;
    // This sandbox can lend the draft's sign-in to a runner (sign-ins/reach.ts signInLends), whichever build that runs.
    readonly travels: boolean;
}

export interface RunnerReading {
    readonly id: string;
    readonly name: string;
    readonly online: boolean;
    readonly facts: RunnerFacts | undefined;
    readonly host?: MachineHost | undefined;
    readonly agents: number;
}

// A session that could go anywhere: what the fleet is judged for when no one draft is asking (GET /offload/fleet), a
// heavy command (no model, no sign-in) and a child nobody placed.
export const ANY_SESSION: SessionFit = { areas: false, shielded: false, travels: true };

// Why a session could not leave this machine for any runner, first reason first; undefined when it could.
const sessionUnfitOf = (fit: SessionFit): SessionUnfit | undefined => {
    if (fit.areas) {
        return "areas";
    }
    if (fit.shielded) {
        return "privacy";
    }
    return fit.travels ? undefined : "credentials";
};

// Why a session could not start on this runner now, first reason first; undefined when it could.
const unfitOf = (runner: RunnerReading, fit: SessionFit): FleetUnfit | undefined => {
    if (!runner.online) {
        return "offline";
    }
    if (runner.facts === undefined) {
        return "unmeasured";
    }
    return sessionUnfitOf(fit);
};

export const fleetMachine = (runner: RunnerReading, fit: SessionFit): FleetMachine => {
    const unfit = unfitOf(runner, fit);
    return {
        runner: runner.id,
        name: runner.name,
        online: runner.online,
        ...opt(
            "load",
            runner.online && runner.facts !== undefined
                ? heldForAgents(machineLoad(runner.facts, runner.agents, runner.host), runner.facts.agentsFit, 0)
                : undefined,
        ),
        ...opt("unfit", unfit),
    };
};

// The machines a session could start on, best first: the best standing wins, then the most headroom, then the quieter CPU,
// then the name: a total order, so equal machines do not swap places between two reads. With `than`, only a machine
// strictly better off by standing and by headroom, so work never trades one busy machine for another.
const ranked = (machines: readonly FleetMachine[], than?: MachineLoad): FleetPlace[] =>
    machines
        .flatMap((machine) => (machine.unfit === undefined && machine.load !== undefined ? [{ machine, load: machine.load }] : []))
        .filter(({ load }) => (than === undefined ? load.standing !== "full" : RANK[load.standing] < RANK[than.standing] && load.headroom > than.headroom))
        .toSorted(
            (left, right) =>
                RANK[left.load.standing] - RANK[right.load.standing] ||
                right.load.headroom - left.load.headroom ||
                left.load.load - right.load.load ||
                left.machine.name.localeCompare(right.machine.name),
        )
        .map(({ machine }) => ({ runner: machine.runner, name: machine.name }));

// The runners to start on instead of here, best first: only while here is not calm, and only ones that could take the session.
const betterThanHere = (mode: SessionsPlacement, here: MachineLoad, machines: readonly FleetMachine[]): FleetPlace[] =>
    mode === "off" || here.standing === "calm" ? [] : ranked(machines, here);

/** The runner to start on instead of here; undefined while here is calm or no runner is better off. */
export const suggestionFor = (mode: SessionsPlacement, here: MachineLoad, machines: readonly FleetMachine[]): FleetPlace | undefined =>
    betterThanHere(mode, here, machines)[0];

export type FleetAdviceDeps = Pick<
    Services,
    "runners" | "runnerHub" | "hostHub" | "conversations" | "resources" | "gpuPause" | "hostReclaim" | "privacyShield" | "sandboxSettings" | "workspace"
>;

// Work this daemon has already sent somewhere that no measurement shows yet: a child placed a moment ago whose turn has
// not registered. Counted as the agent it is about to be and the memory it is about to hold, so a burst of siblings placed
// one after another does not read the same empty machine each time (child-placement-live.ts keeps the book).
export interface PendingWork {
    readonly here: number;
    readonly runners: ReadonlyMap<string, number>;
}

const NOTHING_PENDING: PendingWork = { here: 0, runners: new Map() };

const lessPending = (facts: RunnerFacts, pending: number): RunnerFacts =>
    pending === 0
        ? facts
        : {
              ...facts,
              ...opt("agentsFit", facts.agentsFit === undefined ? undefined : Math.max(0, facts.agentsFit - pending)),
              ...opt("memoryFreeMb", facts.memoryFreeMb === undefined ? undefined : Math.max(0, facts.memoryFreeMb - pending * AGENT_MB)),
              freeDiskMb: Math.max(0, facts.freeDiskMb - pending * AGENT_DISK_MB),
          };

export type FleetReadDeps = Pick<Services, "runners" | "runnerHub" | "hostHub" | "conversations" | "resources" | "gpuPause" | "workspace">;

// This machine, by the ruler every runner is measured with. Swapped in tests: the load of the box a suite happens to run
// on says nothing about the case under test.
const realHere = async (deps: Pick<Services, "workspace" | "resources" | "gpuPause">): Promise<HereFacts> =>
    await hereFacts(deps.workspace.root, { budget: deps.resources, gpuPause: deps.gpuPause });
let measureHere = realHere;
export const measureHereForTest = (fake: ((deps: Pick<Services, "workspace" | "resources" | "gpuPause">) => Promise<HereFacts>) | undefined): void => {
    measureHere = fake ?? realHere;
};

/* FULL FOR ONE MORE AGENT TURN WHEN THE DOOR WOULD HOLD IT (2026-12-15). Free memory reads what the running turns use
   now; the turn door admits a turn nobody waits on by what they may yet grow to (workload/leases/agent-leases.ts, an
   envelope learned from the last fifty turns, 2 GiB each here). The two disagreed: three children were placed here
   "since no runner had more room", here reading merely busy on its free memory, and each then waited for memory the
   five turns already running held, while omen stood idle; on the shinobi-society sandbox local work waited for memory
   3,526 times in six days beside a runner that ran nothing. So a child the fleet places reads here as the door would. */
const heldForAgents = (load: MachineLoad, fit: number | undefined, pending: number): MachineLoad =>
    fit === undefined || fit > pending ? load : { ...load, standing: "full", strain: ["memory", ...load.strain.filter((strain) => strain !== "memory")], headroom: 0 };

/**
 * How full this sandbox is: every registered turn runs from here, except the ones dispatched to a runner. `forAgent`
 * reads it for one more agent turn nobody waits on (a child the fleet places), full while the door would hold it.
 */
export const readHere = async (deps: FleetReadDeps, pending: PendingWork = NOTHING_PENDING, forAgent = false): Promise<MachineLoad> =>
    loadHere(deps, await measureHere(deps), pending, forAgent);

const loadHere = (deps: FleetReadDeps, facts: HereFacts, pending: PendingWork = NOTHING_PENDING, forAgent = false): MachineLoad => {
    const elsewhere = [...deps.conversations.inFlightByRunner().values()].reduce((sum, count) => sum + count, 0);
    const load = machineLoad(lessPending(facts, pending.here), Math.max(0, deps.conversations.activeTurnCount() - elsewhere) + pending.here, facts.host);
    return forAgent ? heldForAgents(load, facts.agentsFit, pending.here) : load;
};

/**
 * Every enrolled runner as the hub knows it, the word the owner knows its machine by, and the conversations running a
 * turn on it. `refresh` asks each one again first (at most once per FACTS_FRESH_MS, and never longer than its timeout);
 * without it the last answer stands, for a reader that must not wait on the fleet. A runner on a connected device has
 * no more free than that device's own OS has room for (machine-facts.ts onHost): its container sees only its WSL VM,
 * which other sandboxes' runners and the owner's own work share, while the device's heartbeat says what Windows has.
 */
export const readRunners = async (deps: FleetReadDeps, options: { readonly refresh: boolean; readonly pending?: PendingWork }): Promise<RunnerReading[]> => {
    const enrolled = await deps.runners.list();
    if (options.refresh) {
        await refreshRunnerFacts(
            deps.runnerHub,
            enrolled.map((runner) => runner.id),
        );
    }
    const inFlight = deps.conversations.inFlightByRunner();
    const pending = options.pending ?? NOTHING_PENDING;
    const now = Date.now();
    return enrolled.map((runner) => {
        const state = deps.runnerHub.state(runner.id);
        const waiting = pending.runners.get(runner.id) ?? 0;
        const hostRoom = hostRoomFrom(runner.host, (door) => deps.hostHub.state(door).pinged, now);
        const measured = state.facts === undefined ? undefined : onHost(lessPending(state.facts, waiting), hostRoom, waiting * COST_BYTES.agentRuntime);
        if (measured === undefined) {
            return {
                id: runner.id,
                name: runner.host ?? runner.id,
                online: state.online && !runnerDraining(runner.id),
                facts: undefined,
                agents: (inFlight.get(runner.id) ?? 0) + waiting,
            };
        }
        const { host, ...facts } = measured;
        return {
            id: runner.id,
            name: runner.host ?? runner.id,
            // A runner whose update is under way is away for placement: it restarts in a moment (runner-drain.ts).
            online: state.online && !runnerDraining(runner.id),
            facts,
            ...opt("host", host),
            agents: (inFlight.get(runner.id) ?? 0) + waiting,
        };
    });
};

// A line that finished in less than this on its last runs stays here while this sandbox is merely busy: the snapshot
// and the round trip would cost more than the wait in its own queue.
const SHORT_COMMAND_MS = 20_000;

// What one heavy line asks of the machine it runs on (offload/offload.routes.ts builds it from what the caller said and
// what the line's profile measured), and whether it was asked for in so many words (`remote-run`).
export interface CommandAsk {
    readonly needs: OffloadNeeds;
    readonly eager: boolean;
    // How long the same kind of line took on its last runs, when known.
    readonly durationMs?: number | undefined;
}

// Where it goes: a runner, or here (`why` says so when the caller should hear it).
export type CommandPlace = { readonly runner: string; readonly name: string } | { readonly runner?: undefined; readonly why?: string };

// Whether a machine can take the line. Here it is the machine's size that counts (a line that fits waits in its own
// queue); on a runner the room it has now, since a runner short of it would only hold the line in its queue instead.
export const fitsNeeds = (facts: RunnerFacts, needs: OffloadNeeds, room: "size" | "now"): boolean => {
    if (needs.gpu === true && (facts.gpus ?? []).length === 0) {
        return false;
    }
    // A runner refusing disk work takes no line: it would refuse the tree the line needs (offload-trees.ts).
    if (room === "now" && facts.diskRefusal !== undefined) {
        return false;
    }
    if (needs.memoryMb === undefined) {
        return true;
    }
    const size = facts.memoryLimitMb ?? facts.memoryMb;
    return (room === "now" ? (facts.memoryFreeMb ?? size) : size) >= needs.memoryMb;
};

const needsInWords = (needs: OffloadNeeds): string =>
    [needs.memoryMb === undefined ? undefined : `${String(Math.round(needs.memoryMb / 1024))} GiB of memory free`, needs.gpu === true ? "a GPU" : undefined]
        .filter((part) => part !== undefined)
        .join(" and ");

/**
 * Why the runners that refuse disk work refuse it, and what the ones without this sandbox's environment lack, as a
 * clause to end a sentence with; empty where none does.
 */
const refusalsInWords = (runners: readonly RunnerReading[], lacking: ReadonlyMap<string, string>): string => {
    const refusing = runners.flatMap((runner) => {
        const disk = runner.facts?.diskRefusal;
        const lack = lacking.get(runner.id);
        const clauses = [disk === undefined ? undefined : `${runner.name}: ${disk.reason}`, lack === undefined ? undefined : `${runner.name} ${lack}`];
        return runner.online ? clauses.filter((clause) => clause !== undefined) : [];
    });
    return refusing.length === 0 ? "" : ` (${refusing.join("; ")})`;
};

/**
 * The machine a heavy line should run on (settings `offload.commands` set to "any machine with room", or `remote-run`).
 * Only machines that fit what it needs (memory it measured or was said to need, a GPU) are candidates. Without `eager`
 * it stays here while this sandbox is calm and fits it, and while merely busy for a line that finishes in seconds, so a
 * quiet sandbox never pays for a snapshot and a round trip; it goes to a runner strictly better off than here, or to any
 * runner that fits when here does not. `eager` takes the roomiest runner that fits whatever here's standing.
 */
export const placeCommand = async (deps: FleetReadDeps, ask: CommandAsk): Promise<CommandPlace> => {
    const facts = await measureHere(deps);
    const here = loadHere(deps, facts);
    const hereFits = fitsNeeds(facts, ask.needs, "size");
    if (!ask.eager && hereFits && (here.standing === "calm" || (here.standing === "busy" && ask.durationMs !== undefined && ask.durationMs < SHORT_COMMAND_MS))) {
        return {};
    }
    const runners = await readRunners(deps, { refresh: true });
    // A runner without this sandbox's Nix packages would not find the line's tools (environment/nix/nix-runner-gap.ts).
    const lacking = lackingRunners(await parentNixPackages(), runners);
    const fitting = runners
        .filter((runner) => runner.online && runner.facts !== undefined && !lacking.has(runner.id) && fitsNeeds(runner.facts, ask.needs, "now"))
        // A heavy command carries no model and no sign-in, so nothing but a machine's room decides whether it may go there.
        .map((runner) => fleetMachine(runner, ANY_SESSION));
    const [best] = ranked(fitting, ask.eager || !hereFits ? undefined : here);
    if (best !== undefined) {
        return best;
    }
    if (!hereFits) {
        return { why: `no machine has ${needsInWords(ask.needs)} for it right now` };
    }
    if (ask.eager) {
        return { why: runners.length === 0 ? "no runner is set up on another machine" : `no runner with room fits it right now${refusalsInWords(runners, lacking)}` };
    }
    return {};
};

/**
 * The machines with room while this sandbox is full, by the word the owner knows each by: what a turn is told so that
 * work it can send elsewhere goes there (agent/prompt/guidance.ts `fleet`). Undefined while this sandbox is anything
 * but full, or no runner is calm. Read off the last answers the runners gave, so a turn never waits on the fleet.
 */
export const fleetPressure = async (deps: FleetReadDeps): Promise<FleetPressure | undefined> => {
    const here = await readHere(deps);
    if (here.standing !== "full") {
        return undefined;
    }
    const runners = await readRunners(deps, { refresh: false });
    const lacking = lackingRunners(await parentNixPackages(), runners);
    const roomy = runners
        .filter((runner) => runner.online && runner.facts !== undefined && !lacking.has(runner.id) && machineLoad(runner.facts, runner.agents).standing === "calm")
        .map((runner) => runner.name);
    return roomy.length === 0 ? undefined : { roomy };
};

/**
 * The fleet as it stands for a session that could go anywhere (GET /offload/fleet): this sandbox, every runner, and the
 * one to start on instead of here. The same answer for every draft, so every composer open at once shares one read.
 */
export const fleetState = async (deps: FleetAdviceDeps): Promise<FleetAdvice> => {
    const [settings, here, runners, parentNix] = await Promise.all([deps.sandboxSettings.get(), readHere(deps), readRunners(deps, { refresh: true }), parentNixPackages()]);
    const mode = settings.offload.sessions;
    const machines = runners.map((runner) => fleetMachine(runner, ANY_SESSION));
    // Never suggested while it lacks this sandbox's Nix packages: a session started there would not find its tools.
    const lacking = lackingRunners(parentNix, runners);
    // A press is offered only where the computer under this sandbox says what memory it has, so its answer can say what
    // that computer got back, and only while it would get something back (hosts/reclaim/host-reclaim.ts).
    const reclaim = here.host !== undefined && (await deps.hostReclaim.offered());
    const [suggestion, ...others] = betterThanHere(
        mode,
        here,
        machines.filter((machine) => !lacking.has(machine.runner)),
    );
    return { mode, here, machines, ...opt("suggestion", suggestion), ...opt("others", others.length > 0 ? others : undefined), reclaim };
};

/**
 * What of one draft's own keeps it off the runners (GET /offload/fit): a reason that holds for every one, or the ones
 * whose build cannot use its sign-in yet, which an update ends (system/updates/runner-updates.ts asks for it while the
 * runner is idle). Measures no machine. `areas` is the caller's own limit (auth/principal.ts areasOf).
 */
export const sessionFit = async (
    deps: Pick<Services, "privacyShield" | "runners" | "runnerHub">,
    input: FleetAdviceInput,
    areas: readonly string[] | undefined,
): Promise<FleetFit> => {
    const turn = withRuntimeDefaults(input);
    const { agent, conversationId } = turn;
    const unfit = sessionUnfitOf({
        areas: areas !== undefined,
        // The shield would refuse the session on a runner, as stream-agent.ts does.
        shielded: (await deps.privacyShield.refusal({ provider: agent, conversationId, route: "runner" })) !== undefined,
        travels: signInLends(turn.agent, turn.harness),
    });
    if (unfit !== undefined) {
        return { unfit };
    }
    // One put there anyway opens here and says why (agent/run/placement/runner-fit.ts).
    const outdated = (await deps.runners.list()).flatMap(({ id }) => (unreachedOn(deps, id, turn) === "older" ? [id] : []));
    return outdated.length === 0 ? {} : { outdated };
};

// The advice for one draft (GET /offload/placement): the fleet's, with the draft's own fit applied the way the editor
// applies it to the two reads it shares (schemas/offload.ts adviceForSession).
export const fleetAdvice = async (deps: FleetAdviceDeps, input: FleetAdviceInput, areas: readonly string[] | undefined): Promise<FleetAdvice> => {
    const [fleet, fit] = await Promise.all([fleetState(deps), sessionFit(deps, input, areas)]);
    return adviceForSession(fleet, fit);
};
