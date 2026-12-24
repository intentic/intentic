import {
    type Workflow,
    type WorkflowRun,
    WorkflowRunSchema,
    type WorkflowStepRun,
    type WorkflowStepState,
    WorkflowSchema,
    type WorkflowRunState,
} from "@intentic/sandbox-contract/schemas/workflows";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { checkHistory } from "../loops/loops-store.js";
import { drop, isJsonObject, type JsonObject, nested } from "../store/evolution/conversions.js";
import { defineDocument } from "../store/evolution/documents.js";
import { defineStep } from "../store/evolution/state-steps.js";
import { openEntries } from "../store/open-document.js";
import { countResume, keyedEntries } from "../store/plain-files/keyed-entries.js";
import { stateRelPath } from "../state-paths.js";
import { parseJsonOr } from "@intentic/base/json";

// Two files: `workflows.json` is a manifest the user edits by hand; `workflow-runs.json` is an append-mostly ledger the
// scheduler writes many times per step, bounded and never user-edited. Kept apart so a step write can't clobber a
// design; a deleted workflow's run stays readable since it snapshots its own definition.

// Ended runs the ledger remembers, newest first; a still-running record is never a retention candidate.
const RUNS_KEPT = 50;

// The gate-token step below moves a release gate's token into the door store.
export const workflowsDocument = defineDocument({
    path: stateRelPath(".intentic/config/workflows.json"),
    schema: WorkflowSchema,
    granularity: "entries",
    movedByStep: ["gate.token"],
    history: [...nested("steps.*.checks", checkHistory, true)],
});
const parsedJson = (text: string | undefined): unknown => {
    // An unreadable file has nothing to move; its own store reports it.
    return text === undefined ? undefined : parseJsonOr(text, undefined);
};

const carriesGateToken = (entry: unknown): entry is JsonObject & { id: string; gate: JsonObject & { token: string } } =>
    isJsonObject(entry) && typeof entry["id"] === "string" && isJsonObject(entry["gate"]) && typeof entry["gate"]["token"] === "string";

// A release gate's token lived in the tracked design until 2026-09-06; it moves into the door store, where the gate
// route checks it, so the pipelines that were taught it keep working. It never overwrites a token the store holds.
export const workflowGateTokensStep = defineStep({
    id: "workflow-gate-tokens",
    describe: "moves release-gate tokens out of the tracked designs into the door store",
    plan: async ({ roots, read }) => {
        const designsPath = join(roots.workspace, workflowsDocument.path);
        const designs = parsedJson(await read(designsPath));
        if (!Array.isArray(designs) || !designs.some(carriesGateToken)) {
            return undefined;
        }
        const doorsPath = join(roots.workspace, stateRelPath(".intentic/secrets/doors.json"));
        const doorsRaw = parsedJson(await read(doorsPath));
        const doors: JsonObject = isJsonObject(doorsRaw) ? { ...doorsRaw } : {};
        const gateDoors: Record<string, unknown> = isJsonObject(doors["gate"]) ? { ...doors["gate"] } : {};
        let moved = 0;
        const stripped = designs.map((entry) => {
            if (!carriesGateToken(entry)) {
                return entry;
            }
            const { token, ...gate } = entry.gate;
            gateDoors[entry.id] ??= token;
            moved += 1;
            return { ...entry, gate };
        });
        const canonical = (value: unknown): string => `${JSON.stringify(value, undefined, 2)}\n`;
        return {
            changes: [`moves ${moved} release-gate token(s) into the door store, where their pipelines keep working`],
            writes: new Map([
                [designsPath, canonical(stripped)],
                [doorsPath, canonical({ ...doors, gate: gateDoors })],
            ]),
        };
    },
});

export const workflowRunsDocument = defineDocument({
    path: stateRelPath(".intentic/records/workflow-runs.json"),
    schema: WorkflowRunSchema,
    granularity: "entries",
    // A run snapshots its design, so one started before 2026-09-06 holds a copy of the gate token the door store now
    // keeps; the copy has no reader, and a credential goes rather than riding along.
    history: [...nested("workflow.gate", [drop("token")]), ...nested("workflow.steps.*.checks", checkHistory, true)],
});

export interface WorkflowsStore {
    readonly list: () => Promise<Workflow[]>;
    readonly get: (id: string) => Promise<Workflow | undefined>;
    // Atomic create-or-update: create never overwrites, update never invents a missing design.
    readonly save: (workflow: Workflow, create: boolean) => Promise<"saved" | "conflict" | "missing">;
    // True when a workflow of that id existed and was removed.
    readonly remove: (id: string) => Promise<boolean>;
}

export const fileWorkflowsStore = (path: string): WorkflowsStore => {
    // One entry at a time: a design this build cannot read is skipped and kept, never the whole manifest.
    const file = openEntries(workflowsDocument, path);
    const { get, save, remove } = keyedEntries(file, "id");
    return { list: () => file.read(), get, save, remove };
};

// Every field optional: the scheduler writes this at three different moments (start, end, skip) and each knows a
// different subset. Omitting doesn't clear a key; only writing over it does.
export type StepPatch = Partial<Omit<WorkflowStepRun, "stepId">>;

export interface WorkflowRunsStore {
    // Newest-started first, the order the list route and UI use.
    readonly list: () => Promise<WorkflowRun[]>;
    readonly get: (runId: string) => Promise<WorkflowRun | undefined>;
    // Opens a run with every step already `pending`, so the graph is complete in the first frame.
    readonly start: (run: WorkflowRun) => Promise<WorkflowRun>;
    readonly patchStep: (runId: string, stepId: string, patch: StepPatch) => Promise<void>;
    // Sets several steps to one state in a single write, e.g. everything downstream of a failure becoming skipped.
    readonly markSteps: (runId: string, stepIds: readonly string[], state: WorkflowStepState, detail?: string) => Promise<void>;
    readonly settle: (runId: string, state: WorkflowRunState, now: number, detail?: string) => Promise<void>;
    // Archives or restores a run without deleting it (unlike `forget`); `undefined` clears the archive stamp.
    readonly setArchived: (runId: string, at: number | undefined) => Promise<void>;
    // Drops a run from the ledger outright; its conversations, branches and transcripts are untouched.
    readonly forget: (runId: string) => Promise<void>;
    // Counts one boot resume against the run, so a repeatedly-crashing step can't be resurrected forever.
    readonly countResume: (runId: string) => Promise<WorkflowRun | undefined>;
}

export const fileWorkflowRunsStore = (path: string): WorkflowRunsStore => {
    const file = openEntries(workflowRunsDocument, path, { idKeys: ["runId"] });
    // A scheduler may still be writing to a run that already rolled off the ledger; that write is a no-op.
    const keyed = keyedEntries(file, "runId");
    const amend = keyed.amend;
    const amendSteps = (runId: string, change: (step: WorkflowStepRun) => WorkflowStepRun): Promise<void> =>
        amend(runId, (run) => ({ ...run, steps: run.steps.map(change) }));

    const artifacts = join(dirname(path), "workflow-runs");
    const retained = (runs: readonly WorkflowRun[]): { readonly kept: WorkflowRun[]; readonly evicted: WorkflowRun[] } => {
        const running = runs.filter((run) => run.state === "running");
        const ended = runs.filter((run) => run.state !== "running").slice(0, RUNS_KEPT);
        const kept = [...running, ...ended].toSorted((a, b) => b.startedAt - a.startedAt);
        const ids = new Set(kept.map((run) => run.runId));
        return { kept, evicted: runs.filter((run) => !ids.has(run.runId)) };
    };
    const dropArtifacts = (runs: readonly WorkflowRun[]): Promise<unknown> =>
        Promise.all(runs.map((run) => rm(join(artifacts, run.runId), { recursive: true, force: true })));

    return {
        list: async () => (await file.read()).toSorted((a, b) => b.startedAt - a.startedAt),
        get: keyed.get,
        start: async (run) => {
            let evicted: WorkflowRun[] = [];
            await file.update((runs) => {
                const next = retained([run, ...runs]);
                evicted = next.evicted;
                return next.kept;
            });
            await dropArtifacts(evicted);
            return run;
        },
        patchStep: (runId, stepId, patch) => amendSteps(runId, (step) => (step.stepId === stepId ? { ...step, ...patch } : step)),
        markSteps: (runId, stepIds, state, detail) => {
            const wanted = new Set(stepIds);
            return amendSteps(runId, (step) => (wanted.has(step.stepId) ? { ...step, state, ...(detail !== undefined ? { detail } : {}) } : step));
        },
        settle: async (runId, state, now, detail) => {
            let evicted: WorkflowRun[] = [];
            await file.update((runs) => {
                const changed = runs.map((run) =>
                    run.runId === runId ? { ...run, state, endedAt: now, ...(detail !== undefined ? { detail } : {}) } : run,
                );
                const next = retained(changed);
                evicted = next.evicted;
                return next.kept;
            });
            await dropArtifacts(evicted);
        },
        setArchived: (runId, at) => amend(runId, ({ archivedAt: _was, ...run }) => (at === undefined ? run : { ...run, archivedAt: at })),
        forget: async (runId) => {
            await file.update((runs) => runs.filter((run) => run.runId !== runId));
            await rm(join(artifacts, runId), { recursive: true, force: true });
        },
        countResume: (runId) => countResume(keyed, runId),
    };
};
