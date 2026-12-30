import type { ExtensionServerApi } from "@intentic/extension-api";
import type { MessageReceipt } from "@intentic/sandbox-contract/schemas/agent";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type {
    CiFailedStep,
    CiLocalMain,
    CiMainLine,
    CiRepairHandOver,
    CiRunsResponse,
    PipelineJob,
    PipelineRun,
} from "@intentic/sandbox-contract/schemas/ci";
import { z } from "zod";

// WHAT THE BACKEND ASKS THE DAEMON (2026-11-26), each route declared in the manifest's `permissions.daemon`: the forges'
// word through the core's CI clients and their credentials (CI ingestion stays core), the conversations main's fix
// agent runs in (and, 2026-12-09, what its latest turn said), the connected computers a CI runner may be on, and
// (2026-12-21) where its repair job sits on the model ladder, arranged there once, and whether the sandbox pushes by itself. Main's fix agent, the branches'
// (branch-fixer.ts) and the Pipelines board read the daemon through this alone, save the agents they put on failures
// (`api.problems`), so a test stands one in.

type Rpc = ExtensionServerApi["daemon"]["rpc"];
type System = Rpc["system"];
// What POST /agent takes, as the typed client asks for it.
export type AgentRun = Parameters<Rpc["agent"]["run"]>[0];
type Answer<P extends keyof System> = System[P] extends (...args: never[]) => PromiseLike<infer A> ? A : never;
export type CiFleet = Answer<"deviceCiFleet">;
export type CiRunner = CiFleet["runners"][number];
export type Device = Answer<"devices">["devices"][number];
// One row of a conversation's record (GET /agents/{id}/transcript): its words, the run that wrote it, its tool calls.
export type TranscriptRow = Awaited<ReturnType<Rpc["agents"]["transcript"]>>["messages"][number];
// (2026-12-21) One job a model setup is chosen for, as the daemon serves it (GET /settings/model-roles): the sandbox's own
// and every extension's, each with the setup it is on now.
export type Job = Awaited<ReturnType<Rpc["settings"]["modelRoles"]>>["roles"][number];
// (2026-12-21) One of this extension's own jobs arranged on the ladder (POST /settings/model-roles/own): beside another of
// its jobs, or, with none named, off every rung.
export type OwnJobPlacement = Parameters<Rpc["settings"]["ownJob"]>[0];

// What a run is asked of its fix agent's commits (POST /ci/runs/untested), and the commits it did not test.
export type UntestedParam = Parameters<Rpc["ci"]["untested"]>[0];
export type UntestedFixes = Awaited<ReturnType<Rpc["ci"]["untested"]>>["commits"];

// What the workflow file of a run says, for its job graph (workflow-graph.ts): the file and those it calls, by key.
export interface WorkflowFiles {
    readonly root?: string | undefined;
    readonly called: Readonly<Record<string, string>>;
}

export interface PipelinesDaemon {
    // The forges' word, through the core's clients.
    readonly mainLines: () => Promise<readonly CiMainLine[]>;
    readonly runs: () => Promise<CiRunsResponse>;
    readonly listRuns: (repo: string, limit: number) => Promise<readonly PipelineRun[]>;
    readonly run: (repo: string, runId: number) => Promise<PipelineRun>;
    readonly failedSteps: (repo: string, runId: number) => Promise<readonly CiFailedStep[]>;
    readonly passedJobs: (repo: string, runId: number) => Promise<readonly string[]>;
    readonly allJobs: (repo: string, runId: number) => Promise<readonly PipelineJob[]>;
    readonly workflow: (repo: string, runId: number) => Promise<WorkflowFiles>;
    readonly jobLog: (repo: string, jobId: number) => Promise<string>;
    readonly annotations: (repo: string, jobId: number) => Promise<readonly string[]>;
    readonly rerunFailed: (repo: string, runId: number) => Promise<void>;
    // (2026-12-25) Which of these conversations' commits on the main line the run's commit does not contain.
    readonly untested: (run: UntestedParam) => Promise<UntestedFixes>;
    readonly localMain: () => Promise<{ readonly local: readonly CiLocalMain[]; readonly text: string }>;
    // Main lines' failures taken (or let go of) for this extension's fix agent, and main's repair handed over once.
    readonly claimMainLines: (claimed: boolean) => Promise<void>;
    readonly handOverRepair: () => Promise<CiRepairHandOver>;
    // The conversations: one by id (undefined once it is gone), the live roster and the archive's ids.
    readonly agent: (id: string) => Promise<AgentSummary | undefined>;
    readonly roster: () => Promise<readonly AgentSummary[]>;
    readonly archivedIds: () => Promise<readonly string[]>;
    // (2026-12-09) The rows of a conversation's latest turn, what its owner step's computers are read from (device-return.ts).
    readonly latestTurn: (id: string) => Promise<readonly TranscriptRow[]>;
    // (2026-12-21) The jobs, each with the setup it is on now: what says whether main's fix agent starts without a press
    // (repair-switch.ts). The branches' asks nothing here: the sandbox reads its job's place itself (`api.problems`).
    readonly jobs: () => Promise<readonly Job[]>;
    // (2026-12-30) Whether the sandbox runs hands-off: it commits and pushes finished work itself then, and refuses a push
    // from a conversation's checkout.
    readonly handsOff: () => Promise<boolean>;
    // Arranges one of this extension's own jobs, which the daemon lets only its declarer ask: what carries the
    // `autoRepair` setting onto the repair job, once (repair-switch.ts).
    readonly placeOwnJob: (placement: OwnJobPlacement) => Promise<void>;
    // Words into a conversation (POST /agent), as this extension: a turn started, said into the running one, or queued.
    readonly say: (turn: AgentRun) => Promise<MessageReceipt>;
    // The connected computers, and the CI runners one has.
    readonly devices: () => Promise<readonly Device[]>;
    readonly ciFleet: (device: string) => Promise<CiFleet>;
}

// A refusal the daemon answered with carries its HTTP status; one that never got an answer carries none.
const AnsweredSchema = z.object({ status: z.number() });

export const daemonOf = (doors: ExtensionServerApi["daemon"]): PipelinesDaemon => {
    const { rpc } = doors;
    return {
        mainLines: async () => (await rpc.ci.mainLines()).lines,
        runs: () => rpc.ci.runs(),
        listRuns: async (repo, limit) => (await rpc.ci.list({ repo, limit })).runs,
        run: async (repo, runId) => (await rpc.ci.run({ repo, runId })).run,
        failedSteps: async (repo, runId) => (await rpc.ci.failedSteps({ repo, runId })).steps,
        passedJobs: async (repo, runId) => (await rpc.ci.passedJobs({ repo, runId })).jobs,
        allJobs: async (repo, runId) => (await rpc.ci.jobs({ repo, runId })).jobs,
        workflow: (repo, runId) => rpc.ci.workflow({ repo, runId }),
        jobLog: async (repo, jobId) => (await rpc.ci.jobLog({ repo, jobId })).log,
        annotations: async (repo, jobId) => (await rpc.ci.jobAnnotations({ repo, jobId })).annotations,
        rerunFailed: async (repo, runId) => {
            await rpc.ci.rerunFailed({ repo, runId });
        },
        untested: async (run) => (await rpc.ci.untested(run)).commits,
        localMain: () => rpc.ci.localMain(),
        claimMainLines: async (claimed) => {
            await rpc.ci.claimMainLines({ claimed });
        },
        handOverRepair: () => rpc.ci.handOverRepair(),
        agent: async (id) => {
            try {
                return await rpc.agents.get({ id });
            } catch (error) {
                if (AnsweredSchema.safeParse(error).data?.status === 404) {
                    return undefined;
                }
                throw error;
            }
        },
        roster: async () => (await rpc.agents.list()).agents,
        archivedIds: async () => {
            const { ids, agents } = await rpc.agents.archived({ only: "ids" });
            // A sandbox older than `only` answers the cards.
            return ids ?? agents.map((agent) => agent.id);
        },
        latestTurn: async (id) => (await rpc.agents.transcript({ id, turns: 1 })).messages,
        jobs: async () => (await rpc.settings.modelRoles()).roles,
        handsOff: async () => (await rpc.settings.get()).mode === "hands-off",
        placeOwnJob: async (placement) => {
            await rpc.settings.ownJob(placement);
        },
        say: (turn) => rpc.agent.run(turn),
        devices: async () => (await rpc.system.devices()).devices,
        ciFleet: (device) => rpc.system.deviceCiFleet({ id: device }),
    };
};
