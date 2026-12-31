import type { SubagentStatus } from "@intentic/sandbox-contract/schemas/terminal";
import { listSubagentSessions } from "../agent/subagents/subagents.js";
import { heldRunOf } from "../agent/run/held/held-run.js";
import { awaitingJobs } from "../agent/tools/jobs/background-jobs.js";
import { armedWatcherCount } from "../agent/verification/watchers.js";
import type { Services } from "../composition.js";
import { runningWorkflows } from "../workflows/workflow-runner.js";
import { subagentRunning } from "../conversations/actor/subagent-roster.js";
import { turnRunOf } from "../conversations/actor/conversation-holdings.js";
import { sharedTitleOf } from "../conversations/seal/seal-family.js";
import { holdName, workHolds } from "../seams/restart/work-holds.js";

// IS THE SANDBOX BUSY? ONE ANSWER, ASKED FOR A PURPOSE (2026-10-05). Four places each kept their own: the automatic
// update waited for turns, lands, running subagents and workflows; idle-stop for turns, live subagents and armed
// watches; the device rebuild for turns only, so it could cut a land or a workflow step the update waited out; the
// host's keeper signal counted live sessions. What differs now is the purpose, and each difference is stated below.

export type WorkKind = "turn" | "job" | "land" | "subagent" | "parked-subagent" | "workflow" | "watch" | "extension";

interface WorkItem {
    readonly kind: WorkKind;
    // By the name the board or the run shows it under.
    readonly name: string;
}

// - restart: this container restarts (an automatic update, a device rebuild, the host's keeper mending a broken
//   tunnel). It cuts a turn, a background command whose end an agent waits for (2026-12-29: the watch on it comes back, the
//   command does not), a land, a running subagent, a workflow's step, and the work held in flight by an extension
//   (`api.work.hold`, 2026-11-26) or an app being installed (seams/restart/work-holds.ts). A parked subagent (pending, blocked on
//   a question, paused on a spent allowance) waits across a restart as it waits anyway, and an armed watch is journalled
//   and restored at boot (restoreWatchers), so neither holds it; nor does a command left running for the person, which is
//   theirs to start again and may never end.
// - idle-stop: the machine stops until somebody visits. Everything a restart cuts, plus what only this daemon's own
//   clock moves on: a parked subagent's booked re-run or its start when memory frees, and an armed watch's next check.
//   Stopping under either is how it silently never happens. A time an agent set itself is neither: it is a promised wake
//   (promised-wakes.ts), so the machine may sleep until shortly before it.
// - switch: the daemon ends and another program takes its place, in seconds, and the container goes on (seams/restart/
//   switch-in-place.ts). It cuts what a restart does but for a background command, whose terminal stays, and an agent held
//   outside the daemon (agent/run/held), which the next one goes on with.
type WorkPurpose = "restart" | "idle-stop" | "switch";

const RESTART: ReadonlySet<WorkKind> = new Set<WorkKind>(["turn", "job", "land", "subagent", "workflow", "extension"]);
const WAITS_FOR: Readonly<Record<WorkPurpose, ReadonlySet<WorkKind>>> = {
    restart: RESTART,
    "idle-stop": new Set<WorkKind>([...RESTART, "parked-subagent", "watch"]),
    switch: new Set<WorkKind>([...RESTART].filter((kind) => kind !== "job")),
};

type WorkingNowDeps = Pick<Services, "agents" | "conversations">;

// Everything in flight, by kind, read off the actors and the runners at one moment.
export interface WorkSnapshot {
    readonly turns: readonly string[];
    // The conversations with no turn that wait on a background command still running.
    readonly jobs: readonly string[];
    readonly lands: readonly string[];
    readonly subagents: readonly { readonly status: SubagentStatus; readonly name: string }[];
    readonly workflows: readonly string[];
    readonly watches: number;
    // What extensions and the Apps view hold in flight, each by its holder and label.
    readonly holds: readonly string[];
}

// `except` leaves out one conversation's own work: its turn, and its record if it is itself a spawned subagent. A caller
// asking whether a restart would cut anyone is the one agent that has already chosen to be cut, so the card that asks
// the owner names the others (hosts/host-restart-guard.ts).
// Reads only the handful of active actors via `inFlightIds`/`landingIds` and looks up their titles in O(1) via
// `agents.entry`, instead of projecting `agents.list()` across every conversation in the registry on every actor event.
const activeNames = (agents: WorkingNowDeps["agents"], ids: readonly string[]): string[] => {
    const names: string[] = [];
    for (const id of ids) {
        const entry = agents.entry(id);
        if (entry !== undefined && entry.archivedAt === undefined) {
            names.push(entry.social.title?.text ?? id);
        }
    }
    return names;
};

// A conversation waiting on a background command, said apart from one at work: by its title, where that is everybody's to
// read, and never by the command, which is not. One that has a turn is named for it already.
const jobNames = ({ agents, conversations }: WorkingNowDeps, except: string | undefined): string[] => {
    const turns = conversations.inFlightIds();
    return awaitingJobs(conversations).flatMap((id) => {
        const entry = id === except || turns.includes(id) ? undefined : agents.entry(id);
        return entry === undefined || entry.archivedAt !== undefined ? [] : [`${sharedTitleOf(entry) ?? id} (background command)`];
    });
};

export const snapshotOf = (deps: WorkingNowDeps, except?: string, goesOn: (conversationId: string) => boolean = () => false): WorkSnapshot => ({
    turns: activeNames(
        deps.agents,
        deps.conversations.inFlightIds().filter((id) => id !== except && !goesOn(id)),
    ),
    jobs: jobNames(deps, except),
    lands: activeNames(deps.agents, deps.conversations.landingIds()),
    subagents: listSubagentSessions(deps.conversations)
        .filter((session) => session.id !== except && !goesOn(session.id))
        .map((session) => ({
            status: session.status,
            name: session.description ?? session.agentType ?? "a subagent",
        })),
    workflows: runningWorkflows().map((run) => run.name),
    watches: armedWatcherCount(),
    holds: workHolds().map(holdName),
});

/** What in `snapshot` a moment of `purpose` waits for. */
export const workOf = (snapshot: WorkSnapshot, purpose: WorkPurpose): WorkItem[] => {
    const subagentKind = (status: SubagentStatus): WorkKind | undefined =>
        status === "running" ? "subagent" : subagentRunning({ status }) ? "parked-subagent" : undefined;
    const items: WorkItem[] = [
        ...snapshot.turns.map((name) => ({ kind: "turn" as const, name })),
        ...snapshot.jobs.map((name) => ({ kind: "job" as const, name })),
        ...snapshot.lands.map((name) => ({ kind: "land" as const, name })),
        ...snapshot.subagents.flatMap(({ status, name }) => {
            const kind = subagentKind(status);
            return kind === undefined ? [] : [{ kind, name }];
        }),
        ...snapshot.workflows.map((name) => ({ kind: "workflow" as const, name })),
        ...Array.from({ length: snapshot.watches }, () => ({ kind: "watch" as const, name: "an armed watch" })),
        ...snapshot.holds.map((name) => ({ kind: "extension" as const, name })),
    ];
    const waits = WAITS_FOR[purpose];
    return items.filter((item) => waits.has(item.kind));
};

/** What is mid-flight that `purpose` must wait for, each item once per thing (a turn that is also landing is two). */
export const workingNow = (deps: WorkingNowDeps, purpose: WorkPurpose, except?: string): WorkItem[] =>
    workOf(
        snapshotOf(
            deps,
            except,
            purpose === "switch" ? (id) => heldRunOf(deps.conversations, turnRunOf(deps.conversations, id)) !== undefined : undefined,
        ),
        purpose,
    );

/** The same, by name, each name once: what a card or a countdown says it is waiting on. */
export const workingNames = (deps: WorkingNowDeps, purpose: WorkPurpose, except?: string): string[] => [
    ...new Set(workingNow(deps, purpose, except).map((item) => item.name)),
];
