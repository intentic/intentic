import { errorMessage } from "@intentic/base/errors";
import type { Problem, ProblemAttempt, ProblemPress } from "@intentic/extension-api";
import { ciFixBase, ciFixTitle } from "@intentic/sandbox-contract/ids/conversation-ids";
import { CI_OWNER_STEP_MARK, CI_PUSHED_MARK, type CiFailedStep, isCiInfraStep, type PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { fixStepGrant } from "@intentic/sandbox-contract/state/fix-closing";
import { type BranchPush, branchPushNote } from "./branch-fixer/branch-push.js";
import { digestOf, excerptOf } from "./failure-digest.js";
import { jobVerdict } from "./fleet-verdict.js";
import { isReadLog, jobLogPath, keepJobLog, keptJobLog } from "./job-logs.js";
import { opt } from "./opt.js";
import { STEP_MAX } from "./owner-steps/owner-steps.js";
import type { CiProject, Repair } from "./repair.js";

// One way to put an agent on a failed run, whoever asks: the Pipelines board's Fix press, main's one fix agent with the
// first run that fails on a main-line branch (main-fixer.ts), or the sandbox with nobody pressing
// (branch-fixer/branch-fixer.ts). What failed is read here, through the core's routes, and said to the sandbox as a problem
// (`api.problems`), which starts, continues or leaves alone the attempt at it under one of this extension's two jobs
// (2026-12-21): `pipeline-repair` for main's fix agent, `pipeline-fix` for every other fix.

// How much of a failed job's log end is read for the fleet's signs (fleet-verdict.ts): the runner's death is said last.
export const FIX_LOG_BYTES = 24_000;
// A failed job's log is read whole (POST /ci/jobs/log), since its errors can sit anywhere in it (a typecheck's above a test
// run's megabytes), and only its digest (failure-digest.ts) reaches a conversation.
const RUNS_PER_PROJECT = 15;

// Why a run reads as the fleet's, in words for whoever pressed Fix: what each job's annotations, the forge's reason or
// its log end say the fleet did (fleet-verdict.ts), with the jobs it did it to, or, when none says so, the runner-owned
// steps every job died in. Empty when the run reads as the code's.
export const fleetReasons = (failedSteps: readonly CiFailedStep[], logs: readonly string[]): readonly string[] => {
    const jobsBySign = new Map<string, string[]>();
    failedSteps.forEach((failed, index) => {
        // Its own steps alone: a runner-owned one is the fallback's below, said once for the run.
        const verdict = jobVerdict(
            { steps: failed.steps ?? [], reason: failed.reason, annotations: failed.annotations },
            (logs[index] ?? "").slice(-FIX_LOG_BYTES),
        );
        if (verdict.kind === "fleet") {
            jobsBySign.set(verdict.says, [...(jobsBySign.get(verdict.says) ?? []), failed.job]);
        }
    });
    if (jobsBySign.size > 0) {
        return [...jobsBySign].map(([says, jobs]) => `${says} (${jobs.join(", ")})`);
    }
    const stepsOnly = failedSteps.length > 0 && failedSteps.every(({ step }) => step !== undefined && isCiInfraStep(step));
    if (!stepsOnly) {
        return [];
    }
    const steps = [...new Set(failedSteps.flatMap(({ step }) => (step === undefined ? [] : [step])))];
    return [`every failed job died in the runner's own steps (${steps.join(", ")})`];
};

export interface CiFailureEvidence {
    readonly failedJobs: readonly string[];
    // The exact snapshot handed to a manual fix, so its later automatic handover sends only additional failures.
    readonly failedJobIds: readonly number[];
    // What failed, read out of the failed jobs' logs (failure-digest.ts): every error once with the jobs that printed it,
    // then each failed step's last lines.
    readonly logs: string;
    // Every failure died in a runner-owned step, or a log names the fleet: nothing an agent on the code can fix.
    readonly infra: boolean;
    // Why it reads as the fleet's (fleetReasons), for saying so; empty when infra is false.
    readonly infraReasons: readonly string[];
}

// What a fix conversation is handed about a failed run, and whether the run failed on the fleet rather than the code.
// Each read that fails is logged and left out; missing evidence never reads as the fleet's failure.
export const ciFailureEvidence = async (repair: Pick<Repair, "daemon" | "logger" | "logsRoot">, project: CiProject, runId: number): Promise<ReadEvidence> => {
    const missing =
        <T>(what: string, empty: T) =>
        (error: unknown): T => {
            repair.logger.warn({ err: errorMessage(error), repo: project.repo, runId }, `ci fix: the run's ${what} could not be read`);
            return empty;
        };
    const failedSteps = await repair.daemon.failedSteps(project.repo, runId).catch(missing<readonly CiFailedStep[]>("failed steps", []));
    const root = repair.logsRoot;
    const jobOf = (failed: CiFailedStep) => ({ repo: project.repo, runId, jobId: failed.id, name: failed.job });
    // Every failed job's log, whole and side by side: the one an earlier read kept (keptJobLog), else the forge's. One that
    // cannot be read is left out, and only its end is asked whether the fleet died.
    const reread = await Promise.all(failedSteps.map((failed) => keptJobLog(root, jobOf(failed)).catch(missing(`kept log of ${failed.job}`, undefined))));
    const logs = await Promise.all(
        failedSteps.map((failed, index) => reread[index] ?? repair.daemon.jobLog(project.repo, failed.id).catch(missing(`log of ${failed.job}`, ""))),
    );
    const infraReasons = fleetReasons(failedSteps, logs);
    // Each whole log is kept where the agent can read it (job-logs.ts), unless it was read from there; one that cannot be
    // written is left unnamed.
    const kept = await Promise.all(
        failedSteps.map((failed, index) =>
            reread[index] !== undefined
                ? jobLogPath(root, project.repo, runId, failed.id, failed.job)
                : keepJobLog(root, jobOf(failed), logs[index] ?? "").catch(missing<string | undefined>(`kept copy of ${failed.job}'s log`, undefined)),
        ),
    );
    const excerpts = failedSteps.map((failed, index) =>
        excerptOf({
            name: failed.job,
            steps: failed.steps ?? (failed.step === undefined ? [] : [failed.step]),
            log: logs[index] ?? "",
            logPath: kept[index],
        }),
    );
    return {
        failedJobs: failedSteps.map(({ job }) => job),
        failedJobIds: failedSteps.map(({ id }) => id),
        logs: digestOf(excerpts),
        named: logs.every(isReadLog) ? excerpts.flatMap(({ name, errors, ends }) => [...errors, ...ends].map((said) => `${name}: ${said}`)) : [],
        infra: infraReasons.length > 0,
        infraReasons,
    };
};

// A failed run's evidence as it was read: with every error and ending its jobs' logs named, each under its job, which is what
// tells one run's failure from another's (release-failures.ts). Empty when a log could not be read: what it failed on is not known.
export interface ReadEvidence extends CiFailureEvidence {
    readonly named: readonly string[];
}

// One failing workflow's evidence, read off its newest failed run.
export interface WorkflowEvidence {
    readonly workflow: string;
    readonly runId: number;
    readonly url: string | undefined;
    readonly evidence: CiFailureEvidence;
}

// What a failing main hands its fix agent when several workflows fail on it at once: every one's jobs and logs, each
// under its workflow's name and run, since a fix for the pressed run's workflow alone leaves the branch failing. The
// fleet's only when every run is: one code failure among them is still the agent's to fix. One workflow is its own.
export const jointEvidence = (parts: readonly WorkflowEvidence[]): CiFailureEvidence => {
    const [only] = parts;
    if (parts.length === 1 && only !== undefined) {
        return only.evidence;
    }
    const named = (part: WorkflowEvidence): string => `${part.workflow} (run ${part.runId}${part.url === undefined ? "" : `, ${part.url}`})`;
    return {
        failedJobs: parts.flatMap((part) => part.evidence.failedJobs.map((job) => `${job} in ${part.workflow}`)),
        failedJobIds: parts.flatMap((part) => part.evidence.failedJobIds),
        logs: parts
            .filter((part) => part.evidence.logs !== "")
            .map((part) => `=== ${named(part)} ===\n${part.evidence.logs}`)
            .join("\n\n"),
        infra: parts.length > 0 && parts.every((part) => part.evidence.infra),
        infraReasons: parts.flatMap((part) => (part.evidence.infra ? part.evidence.infraReasons.map((reason) => `${part.workflow}: ${reason}`) : [])),
    };
};

export interface CiFixRequest {
    readonly project: CiProject;
    readonly runId: number;
    // The failure the attempts are at, which the first wears as its id: the run's own (ciFixBase) unless the run
    // is part of a failing streak on main, whose one fix agent every failure goes to, or a release that failed on what an
    // earlier one did, whose fix agent speaks for it (release-failures.ts).
    readonly base?: string;
    // The run, when the caller already read it; looked up otherwise.
    readonly run?: PipelineRun | undefined;
    readonly evidence: CiFailureEvidence;
    // Said first in the opening prompt, when whoever started it knows something the logs do not.
    readonly preface?: string;
    // The main-line branch the agent pushes its fix to itself (the `pushFixes` setting), instead of leaving it on its
    // branch for the owner to land, commit and push. Absent: `pushBranch` says.
    readonly pushTo?: string | undefined;
    // The failing branch the agent pushes its fix to itself (the `pushBranchFixes` setting, branch-push.ts). Absent, and
    // with no `pushTo`: it goes through review.
    readonly pushBranch?: BranchPush | undefined;
    // The job the turn runs as: main's fix agent's turns are the repair job's, whoever started them. Absent: a fix.
    readonly job?: FixJob | undefined;
    // The step outside the repository an earlier turn left the owner, who read it and wants this agent to take it.
    readonly step?: string | undefined;
}

// How the forge's API is reached from here. The token variable holds a placeholder that only the credential gateway
// swaps for the real token, so the same request sent straight to the forge answers a bare 401: three fix agents spent
// four to six calls each on \`Bad credentials\` from api.github.com before finding the gateway's address.
const GATEWAY_VARIABLES = { github: "GITHUB_API_URL", gitlab: "GITLAB_URL" } as const;
const gatewayNote = (provider: keyof typeof GATEWAY_VARIABLES): string =>
    `Send every API request to the credential gateway's address in \`$${GATEWAY_VARIABLES[provider]}_<CONNECTION>\` (\`env | grep ^${GATEWAY_VARIABLES[provider]}_\` lists them; for a connection named github: \`curl -s -H "Authorization: Bearer $GITHUB_TOKEN_GITHUB" "$GITHUB_API_URL_GITHUB/repos/<owner>/<repo>/actions/runs/<id>/jobs"\`), never to the forge's own host: the token variable holds a placeholder the gateway swaps for the real token, and sent anywhere else it answers 401 Bad credentials.`;

// How a step is handed to the owner. The Inbox and the board show that line and nothing of the message around it: "paste the
// justification below" reached the owner with no justification under it (v1.504.0's store publish, 2027-01-01).
const OWNER_STEP_LINE = `begin your final message with one line \`${CI_OWNER_STEP_MARK} <what the owner has to do, in under ten words>. <exactly how, and where>\`. That line is shown to them alone, without the rest of your message: write out in it everything the step needs, a text to paste included, in at most ${STEP_MAX} characters, and never point to something "below"`;

// What no commit fixes (owner-steps.ts): a refusal that names a dashboard, a secret or an account. Said to every attempt,
// fresh or continued, since a "fix it and commit" ask is what made three agents land a docs line as a store's fix. A step
// on one of the owner's own computers is the agent's to take where its tools reach it: a fix agent once handed the owner
// "on omen, run windows-runner-prune.ps1 -Install" and main sat failing for twelve hours on it (2026-12-04).
const OUTSIDE_THE_REPO = `IF THE CAUSE IS OUTSIDE THIS REPOSITORY, no commit fixes it, so make none for its sake: a change landed as "the fix" tells the Pipelines board the failure is handled when it is not. Confirm the cause from the logs or the API. What your tools reach is yours to do, not the owner's: a CI runner, a scheduled task or Docker on one of the owner's connected computers (the devices tools: run the command there yourself), a job to re-run once the cause is gone (the API). Only what nothing here reaches (a field in a store's or vendor's dashboard, a secret's value, an account or billing setting, a service that is down) is the owner's: change the repository only where that genuinely helps too, then ${OWNER_STEP_LINE}. After it, say how to re-run the failed run. The board shows that line on the failed run and offers Re-run.`;

// The owner's yes to such a step ("Have agent do it", 2027-01-01), in place of the words above: those call a store's
// dashboard the owner's, and this agent was just asked to go there. What it may reach is named, since the turn that left the
// step had often tried one way in (the owner's own browser, which a store's dashboard shuts extensions out of) and stopped.
const takeStep = (step: string): string =>
    [
        fixStepGrant(step),
        `HOW TO TAKE IT. Try every way in this sandbox has before you hand it back: its own browser as one of its signed-in accounts (a store's or vendor's dashboard), the owner's connected computers (the devices tools), an API through a connected token. Where only a sign-in or a connection is missing, ask for that one (the accounts tools, \`capabilities request\`) instead of ending your turn. Change the repository only where the step itself needs it. Once it is taken, re-run the failed run through the API: that is part of the step, and what shows it worked. If nothing reaches it after all, ${OWNER_STEP_LINE}. After it, say which ways in you tried and what each was missing.`,
    ].join("\n\n");
const outsideNote = ({ step }: Pick<CiFixRequest, "step">): string => (step === undefined ? OUTSIDE_THE_REPO : takeStep(step));

// The main line's next run is the fix's proof. Told to verify by "dispatching the workflow on your own branch", fix agents
// pushed agent/fix-* and dispatched the whole push pipeline there: a branch dispatch has no base, so every package ran,
// nothing it proved could release, and the owner's push ran it all again (2026-11-25). The owner chose no branch runs at
// all: a scheduled tier's fix is proved by its next run on the main line.
const BRANCH_RUNS = `NEVER RUN CI ON YOUR BRANCH. Do not push your branch and do not dispatch any workflow on it: your landed fix is committed and pushed from the main tree, and the main line's next run is its proof and the only run that can release. A branch run repeats that work with nothing to show for it. For a job you cannot run here, make the change from the logs and the failure's evidence, then end your turn. Say plainly in your summary what you verified here and what only the main line's next run will show (for a scheduled or nightly job, its next run on the main line).`;

// A main-line fix agent pushes its own fix (2026-12-04, the `pushFixes` setting): the owner asked for one agent that owns
// main's CI from the first failure to the next pass, pushing as it goes, instead of fixes that waited on the owner's
// land, commit and push while every failed run on a busy main spent one of three turns. Its checkout is the workspace's main
// tree at the turn's start, which may hold the owner's commits nobody pushed yet: it pushes its own commits alone, rebased
// onto the remote's branch, and leaves its branch empty after, since the remote is where its work landed and the main
// tree follows the remote by itself (the sandbox's followOrigin).
export const pushNote = (repo: string, branch: string): string =>
    [
        `YOU PUSH YOUR FIX TO ${branch} YOURSELF. The owner turned this on (the Pipelines "Push main's fixes" setting), so commit and push without asking. Work in the repository "${repo}"'s own checkout, and push only your own commits, never anyone else's: your checkout is the workspace's main tree as it stood when your turn began, which may hold commits nobody has pushed yet.`,
        `1. As your turn begins, before you commit anything: run \`git rev-parse HEAD\` and note the commit it prints as START (each shell call starts afresh, so keep the sha itself, not a variable), then \`git fetch origin ${branch}\` and read \`git log --oneline HEAD..origin/${branch}\`: what ${branch} already has that your checkout lacks (a push since, your own earlier fix among them), so you do not fix what is fixed.`,
        `2. Commit your fix, with a conventional commit message; a commit the sandbox made on your branch meanwhile (\`Agent: …\`) is squashed into yours.`,
        `3. \`git fetch origin ${branch} && git rebase --onto origin/${branch} <START>\`: your commits alone, on top of ${branch} as the remote has it. Resolve any conflict, and run the failing package's checks again if the rebase changed files you touched.`,
        `4. \`git push origin HEAD:${branch}\`. Refused because ${branch} moved meanwhile: step 3 again, then push. Never force-push, and never push any other branch.`,
        `5. Once the push went through: \`git reset --hard <START>\`, so nothing is left on your branch to land (the workspace's main tree takes your commit from the remote within minutes), and end your final message with one line \`${CI_PUSHED_MARK} <the full sha of the commit you pushed last>\`.`,
        `The run your push sets off measures it: do not wait on it or watch it, end your turn. Every later failure on ${branch} is sent to you, and its next pass ends the failure. A failing workflow that a push does not run (a nightly, a scheduled job): after pushing, dispatch it on ${branch} through the API (\`POST /repos/<owner>/<repo>/actions/workflows/<file>/dispatches\` with \`{"ref":"${branch}"}\`), so its run measures your fix now rather than tomorrow. Never run CI on your own branch.`,
    ].join("\n");

// How the agent pushes its fix itself, and where to: a main line, or the branch that failed; undefined when it goes
// through review.
const ownPush = (request: CiFixRequest): { readonly to: string; readonly note: string } | undefined => {
    const { project, pushTo, pushBranch } = request;
    if (pushTo !== undefined) {
        return { to: pushTo, note: pushNote(project.repo, pushTo) };
    }
    return pushBranch === undefined ? undefined : { to: pushBranch.branch, note: branchPushNote(project.repo, pushBranch) };
};

const promptOf = (request: CiFixRequest, where: string): string =>
    [
        ...(request.preface === undefined ? [] : [request.preface]),
        `The CI pipeline for the workspace repo "${request.project.repo}" failed ${where}. Investigate and fix it.`,
        ...(request.evidence.failedJobs.length > 0 ? [`Failed jobs: ${request.evidence.failedJobs.join(", ")}.`] : []),
        `What failed is below, read out of the failed jobs' logs: how failed tasks ended (an exit code that is a signal's, a heap that ran out, a memory ceiling's kill, a timeout), every error once with every job that printed it (one cause often fails several jobs), then each failed step's last lines with the passing tests left out. Read it first; it is usually enough to name each cause. Fix every cause in it, not only the first. Each job's whole log is kept on this machine at the path its \`whole log:\` line names: search that file (\`rg -n 'heap|Killed|exit code|\\(fail\\)' <path>\`) before re-running anything to find out why a task failed.`,
        `REPRODUCE LOCALLY ONLY IF THIS SANDBOX CAN, AND ONLY WHAT FAILED. Re-run the failing job's own step for the package it names (that package's tests or typecheck, the failing test files alone), never the whole repository's suite: this sandbox is shared with other conversations, and a repository-wide run takes the memory they need. Jobs that need Docker, a fresh CI image, a desktop runner, a GPU, Windows or Xcode DO NOT: this sandbox has none of them, and an hour spent standing one up is an hour that ends in a guess anyway.`,
        ownPush(request)?.note ?? BRANCH_RUNS,
        `NO \`gh\` OR \`glab\` IS INSTALLED IN THIS SANDBOX — the ${request.project.host} REST API is how you reach a run, and the \`${request.project.host}\` skill carries the connected token and the curl form for it. ${gatewayNote(request.project.host)}`,
        outsideNote(request),
        ...(ownPush(request) === undefined ? [`You are in an isolated worktree: commit your fix and it goes through review.`] : []),
        ...(request.evidence.logs !== "" ? [`--- what failed ---\n${request.evidence.logs}`] : []),
    ].join("\n\n");

// One run of a project: one the CI feed told of, else the core's picture of the board (usually fresh, from the view a
// click came from), else the project's newest runs asked of the forge.
export const runOf = async (repair: Pick<Repair, "daemon" | "logger" | "knownRun">, project: CiProject, runId: number): Promise<PipelineRun | undefined> => {
    const known = repair.knownRun(project.repo, runId);
    if (known !== undefined) {
        return known;
    }
    const pictured = await repair.daemon.runs().then(
        (answer) => answer.runs,
        () => [],
    );
    const found = pictured.find((candidate) => candidate.repo === project.repo && candidate.runId === runId);
    if (found !== undefined) {
        return found;
    }
    try {
        return (await repair.daemon.listRuns(project.repo, RUNS_PER_PROJECT)).find((candidate) => candidate.runId === runId);
    } catch (error) {
        repair.logger.warn({ err: errorMessage(error), repo: project.repo, runId }, "ci fix: the project's runs could not be listed");
        return undefined;
    }
};

// Every conversation id the sandbox knows, archived ones included: what decides which spelling a run's fix attempts share
// (ciFixBase), since a failure fixed before the ids were shortened keeps the family it began.
export const knownConversationIds = async (repair: Pick<Repair, "daemon">): Promise<string[]> => [
    ...(await repair.daemon.roster()).map((agent) => agent.id),
    ...(await repair.daemon.archivedIds()),
];

const carryOn = (push: ReturnType<typeof ownPush>): string =>
    push === undefined
        ? `Carry on from where you left off, using the current failed job evidence below alongside the earlier conversation. Fix every cause it reports. You are in an isolated worktree: commit your fix and it goes through review.`
        : `Carry on from where you left off, using the current failed job evidence below alongside the earlier conversation. Fix every cause it reports, and push your fix to ${push.to} as below.`;

/** The id the attempts at a failed run share: the streak's the run is part of, else the run's own. */
export const fixBaseOf = async (repair: Pick<Repair, "daemon">, { base, project, runId }: Pick<CiFixRequest, "base" | "project" | "runId">): Promise<string> =>
    base ?? ciFixBase(project.repo, runId, await knownConversationIds(repair));

// A failed run as its agent is handed it. Attempts share an id derived from the run (or the streak it is part of), so the
// board groups them. The model is the request's job's (the Jobs page's setup for it, this extension's declared suggestion
// where the owner placed none), unless a person's pick names one.
export const ciProblem = async (repair: Repair, request: CiFixRequest): Promise<Problem> => {
    const { project, runId } = request;
    const run = request.run ?? (await runOf(repair, project, runId));
    const where = run !== undefined ? `on branch ${run.branch} (${run.url})` : `(run ${runId})`;
    const push = ownPush(request);
    // A continued attempt also receives this press's evidence: newer failures may never have reached its earlier turn.
    const nudge = [
        `The CI failure on "${project.repo}" ${where} is still open, and this conversation is the attempt at it.${request.step === undefined ? " Your earlier turn ended without landing a fix." : ""}`,
        ...(request.step === undefined ? [carryOn(push)] : []),
        ...(push === undefined ? [] : [push.note]),
        outsideNote(request),
        ...(request.evidence.failedJobs.length > 0 ? [`Failed jobs: ${request.evidence.failedJobs.join(", ")}.`] : []),
        ...(request.evidence.logs !== "" ? [`--- what failed ---\n${request.evidence.logs}`] : []),
    ].join("\n\n");
    return {
        id: await fixBaseOf(repair, request),
        title: ciFixTitle({ title: run?.title, repo: project.repo }),
        brief: promptOf(request, where),
        nudge,
        ...opt("parameters", run?.parameters),
        ...opt("url", run?.url),
    };
};

// Starts, continues or declines an attempt at a failed run, at its job's desk: as whoever pressed Fix (`press.as`), else as
// this extension.
export const startCiFix = async (repair: Repair, request: CiFixRequest, press?: ProblemPress): Promise<ProblemAttempt> =>
    repair.desks[request.job ?? PIPELINE_FIX].start(await ciProblem(repair, request), press);

// The jobs its turns run as, this extension's own (`contributes.modelRoles`), each the owner's switch for what starts
// without a press while it is on a rung of the model ladder (Sandbox ▸ Agent ▸ Jobs). `pipeline-fix`: a pressed Fix, and
// the agent a failing branch that is no main line gets by itself (branch-fixer.ts). `pipeline-repair` (2026-12-21, split
// from `pipeline-fix`): main's one fix agent, every turn of it, its start, each message it is told and a press that
// continues it (main-fixer.ts).
export const PIPELINE_FIX = "pipeline-fix";
export const PIPELINE_REPAIR = "pipeline-repair";
export type FixJob = typeof PIPELINE_FIX | typeof PIPELINE_REPAIR;
