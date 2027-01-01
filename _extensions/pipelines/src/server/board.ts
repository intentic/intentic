import { errorMessage } from "@intentic/base/errors";
import type { ExtensionCaller } from "@intentic/extension-api";
import {
    type CiFixResponse,
    CiForgetParamSchema,
    type CiJobsResponse,
    CiRunParamSchema,
    type PipelineJob,
    type PipelineRun,
} from "@intentic/sandbox-contract/schemas/ci";
import { z } from "zod";
import { type BoardRuns, type CiVerdictResponse, FIX_ROUTE, type FixParam, FixParamSchema, FORGET_ROUTE, JOBS_ROUTE, RUN_ROUTE, RUNS_ROUTE, VERDICT_ROUTE } from "../backendRoutes.js";
import { workflowOf } from "../ciStreaks.js";
import { branchPushOf } from "./branch-fixer/branch-push.js";
import { ciFailureEvidence, fixBaseOf, type FixJob, jointEvidence, PIPELINE_REPAIR, runOf, startCiFix, type WorkflowEvidence } from "./ci-fix.js";
import { fixPressed, forgetFailure, mainFailures, streakFixerFor, streakRunsBeside } from "./main-fixer.js";
import { opt } from "./opt.js";
import { fixPushes, ownerSteps, stepStanding } from "./owner-steps/owner-steps.js";
import { releaseAgents, releaseBaseFor } from "./release-fixer/release-failures.js";
import { projectOf, type Repair } from "./repair.js";
import { runnerFailures } from "./runner-waits.js";
import { resolveRun, type RunJob } from "./workflow-graph.js";

/* THE PIPELINES BOARD'S BACKEND (2026-11-26): what the board reads and presses that is this extension's own, the daemon's
   ci/ci.routes.ts until then. The runs come from the core's picture of what the forges report (GET /ci/runs), with main's
   failures and the steps fix agents ended on, which are this extension's; a run's jobs from the core's client with their
   graph drawn here from the run's workflow file; a failure set aside; and Fix, which starts the turn as whoever pressed
   (`api.caller`, handed back to POST /agent). A refusal the daemon answered comes back with its status and words. */

type Answer = BoardRuns | { readonly run: PipelineRun } | CiJobsResponse | CiFixResponse | CiVerdictResponse | { readonly ok: true } | { readonly error: string };

const json = (status: number, body: Answer): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// A refusal the daemon answered carries its HTTP status, which the board's own answer keeps.
const AnsweredSchema = z.object({ status: z.number() });
const statusOf = (refusal: z.ZodSafeParseResult<{ readonly status: number }>): number => refusal.data?.status ?? 502;

// One job of the drawn graph: a reported job with its declared wiring, or a job only the workflow declares, which links
// to the job its call was reported as when there is one.
const graphJob = (job: RunJob, reported: readonly PipelineJob[]): PipelineJob => {
    const own = job.reported === undefined ? undefined : reported[job.reported];
    const standIn = job.standIn === undefined ? undefined : reported[job.standIn];
    const base: PipelineJob = own ?? { name: job.name, status: job.status, ...opt("webUrl", standIn?.webUrl) };
    return {
        ...base,
        ...opt("needs", job.needs === undefined ? undefined : [...job.needs]),
        ...opt("declaredId", job.declaredId),
        ...opt("matrix", job.matrix),
    };
};

/** A run's jobs as GitHub draws them: every declared job, the ones not reported yet (or never) included, in its order,
 *  wired by `needs`, when its workflow file can be read; else as the forge reports them. */
const jobsOf = async (repair: Pick<Repair, "daemon">, repo: string, runId: number): Promise<PipelineJob[]> => {
    const [reported, workflow] = await Promise.all([repair.daemon.allJobs(repo, runId), repair.daemon.workflow(repo, runId)]);
    const graph = workflow.root === undefined ? undefined : resolveRun(workflow.root, reported, new Map(Object.entries(workflow.called)));
    return graph === undefined ? [...reported] : graph.map((job) => graphJob(job, reported));
};

// What a Fix press hands its agent: the pressed run's failed jobs and, when the run is one of a failing main's, every other
// failing workflow's newest failed run too, as the banner it was pressed from names them, so the agent fixes the branch
// rather than one workflow of it. `handed` is each job the prompt carried, by its own run, for the press to acknowledge.
const pressEvidence = async (repair: Repair, project: Parameters<typeof ciFailureEvidence>[1], runId: number) => {
    const [pressed, run] = await Promise.all([ciFailureEvidence(repair, project, runId), runOf(repair, project, runId)]);
    const beside = run === undefined ? [] : await streakRunsBeside(repair, run);
    const parts: WorkflowEvidence[] = [
        { workflow: workflowOf(run?.workflow), runId, url: run?.url, evidence: pressed },
        ...(await Promise.all(
            beside.map(async (other) => ({
                ...other,
                url: (await runOf(repair, project, other.runId))?.url,
                evidence: await ciFailureEvidence(repair, project, other.runId),
            })),
        )),
    ];
    return {
        run,
        evidence: jointEvidence(parts),
        handed: parts.flatMap((part) => part.evidence.failedJobIds.map((jobId) => ({ runId: part.runId, jobId }))),
    };
};

// Who may say yes to a step outside the repository, in production too: a person at the maintainer floor or above, or nobody
// at all on a sandbox that runs without sign-in. A Fix itself is held to the daemon's own floor.
const maintains = (caller: ExtensionCaller): boolean =>
    caller.kind === "local" || (caller.kind === "person" && (caller.tier === "maintainer" || caller.tier === "owner"));

/** A press of Fix on a failed run, as whoever pressed; with `step`, their yes to the step its fix agent left them. */
const fix = async (repair: Repair, input: FixParam, caller: ExtensionCaller): Promise<Response> => {
    const { step } = input;
    if (step !== undefined && !maintains(caller)) {
        return json(403, { error: "having an agent take the owner's step is for a maintainer of this sandbox" });
    }
    const project = await projectOf(repair, input.repo);
    if (project === undefined) {
        return json(404, { error: `no CI project mapped for repo "${input.repo}"` });
    }
    const { run, evidence, handed } = await pressEvidence(repair, project, input.runId);
    const streak = run === undefined ? undefined : await streakFixerFor(repair, run);
    // What the press continues where it is not the run's own attempt: main's one fix agent, or the earlier release's agent
    // that speaks for this one.
    const base = streak ?? (run === undefined ? undefined : await releaseBaseFor(repair, run));
    // The yes is to the words that were read, and to no others.
    if (step !== undefined && (await stepStanding(repair, await fixBaseOf(repair, { project, runId: input.runId, ...opt("base", base) }))) !== step) {
        return json(409, { error: "that step has changed since you read it" });
    }
    // A run that died in its runner's own setup, or whose log names the fleet, never ran a line of this repository: an
    // agent opened on it would fix code that is fine, so it is refused with the reason unless forced. One sent to take a step
    // was never sent after the code.
    if (evidence.infra && input.force !== true && step === undefined) {
        return json(412, {
            error: `Not a code failure: ${evidence.infraReasons.join("; ")}. Re-run it once the runner is back, or press Fix anyway on its row to put an agent on it.`,
        });
    }
    // A run of a failing main-line branch is its streak's: the press continues the one fix agent on it, which pushes its
    // fix to the branch itself while `pushFixes` is on. That agent's turns are the repair job's, a pressed one too; a
    // press on any other run opens that run's own attempt, a fix, which goes to the branch that failed while
    // `pushBranchFixes` is on (branch-push.ts).
    const pushTo = run !== undefined && streak !== undefined && (await repair.pushFixes()) ? run.branch : undefined;
    const pushBranch = streak === undefined ? await branchPushOf(repair, project, run) : undefined;
    const job: FixJob | undefined = streak === undefined ? undefined : PIPELINE_REPAIR;
    const start = () =>
        startCiFix(
            repair,
            { project, runId: input.runId, run, ...opt("base", base), ...opt("pushTo", pushTo), ...opt("pushBranch", pushBranch), ...opt("job", job), ...opt("step", step), evidence },
            // A model with no allowance left was chosen for later, booked as a composer's send is.
            { as: caller, mode: input.mode, pick: input.pick, sendAt: input.sendAt, sendAtReopen: input.sendAtReopen },
        );
    const outcome = run !== undefined && streak !== undefined ? await fixPressed(repair, run, handed, start) : await start();
    // In words, not as a bug: the reader is sent to the attempt in play rather than handed a second one, and told why the
    // sandbox would not start one.
    return outcome.kind === "started" ? json(200, { conversationId: outcome.conversationId }) : json(409, { error: outcome.reason });
};

/** Whether a failed run is the code's, as a Fix press on it would read it (pressEvidence), asked before the press so the
 *  board never offers an agent the press would refuse (2026-12-09: Fix with agent on a run cancelled under its jobs opened
 *  the agents board on "Not a code failure", a card that never became an agent). The logs read here are kept, so the press
 *  that follows reads them off disk. */
const verdict = async (repair: Repair, repo: string, runId: number): Promise<Response> => {
    const project = await projectOf(repair, repo);
    if (project === undefined) {
        return json(404, { error: `no CI project mapped for repo "${repo}"` });
    }
    const { evidence } = await pressEvidence(repair, project, runId);
    return json(200, { notCode: evidence.infra ? evidence.infraReasons : [] });
};

// A request's JSON body read by `schema`, or the answer refusing it.
const bodyOf = async <S extends z.ZodType>(request: Request, schema: S): Promise<z.output<S> | Response> => {
    // a body that is not JSON is no request, which the schema below refuses
    const parsed = schema.safeParse(await request.json().catch(() => undefined));
    return parsed.success ? parsed.data : json(400, { error: parsed.error.issues[0]?.message ?? "the body does not parse" });
};

/** The board's routes under this extension's namespace; undefined for a request that is none of them. */
export const boardRoute = async (repair: Repair, request: Request, caller: ExtensionCaller | undefined): Promise<Response | undefined> => {
    const route = new URL(request.url).pathname.replace(/^\/+/u, "");
    try {
        if (request.method === "GET" && route === RUNS_ROUTE) {
            const board = repair.daemon.runs();
            const [runs, failures, steps, pushes, runners, releases] = await Promise.all([
                board,
                mainFailures(repair),
                ownerSteps(repair),
                fixPushes(repair),
                runnerFailures(repair),
                board.then(({ runs: listed }) => releaseAgents(repair, listed)),
            ]);
            return json(200, { ...runs, failures, ownerSteps: steps, pushes, runnerFailures: runners, releaseAgents: releases });
        }
        if (request.method !== "POST") {
            return undefined;
        }
        if (route === RUN_ROUTE) {
            const input = await bodyOf(request, CiRunParamSchema);
            return input instanceof Response ? input : json(200, { run: await repair.daemon.run(input.repo, input.runId) });
        }
        if (route === JOBS_ROUTE) {
            const input = await bodyOf(request, CiRunParamSchema);
            return input instanceof Response ? input : json(200, { jobs: await jobsOf(repair, input.repo, input.runId) });
        }
        if (route === VERDICT_ROUTE) {
            const input = await bodyOf(request, CiRunParamSchema);
            return input instanceof Response ? input : await verdict(repair, input.repo, input.runId);
        }
        if (route === FORGET_ROUTE) {
            const input = await bodyOf(request, CiForgetParamSchema);
            if (input instanceof Response) {
                return input;
            }
            // Nothing left to take off is no failure of the press: a second click, or a board a moment behind.
            await forgetFailure(repair, input);
            return json(200, { ok: true });
        }
        if (route === FIX_ROUTE) {
            const input = await bodyOf(request, FixParamSchema);
            if (input instanceof Response) {
                return input;
            }
            // The turn is whoever pressed: the daemon vouches for them on the request, and nothing here stands in for them.
            return caller === undefined ? json(401, { error: "the sandbox did not say who pressed Fix" }) : await fix(repair, input, caller);
        }
        return undefined;
    } catch (error) {
        return json(statusOf(AnsweredSchema.safeParse(error)), { error: errorMessage(error) });
    }
};
