import { oneLine } from "@intentic/base/one-line";
import { fnvDigest } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { type CiFailure, type CiFinding, type CiMainFailure, MAIN_FAILURE_STALE_MS, type MainFailureDecision } from "@intentic/sandbox-contract/schemas/ci";
import { excerptOf, type JobExcerpt } from "./failure-digest.js";
import { TIMEOUT_REASONS } from "./fleet-verdict.js";
import { isReadLog } from "./job-logs.js";
import { opt } from "./opt.js";

/* MAIN'S STREAK, AS A RECORD. What main-fixer.ts keeps in its record (repair-store.ts) about one failing main line, built up one failed
   job at a time and told apart by workflow: the pure half of the fixer, which reads no forge and starts no agent. */

// Failed jobs one streak remembers having heard of.
const HEARD_KEPT = 200;
// The workflow of a run whose forge runs one pipeline per commit (GitLab), or that named none.
const ONE_PIPELINE = "ci";

// What sets off a GitHub run that is none of main's CI: `dynamic` is GitHub's own workflows run on the repository's
// default branch (Dependabot's updates, CodeQL's default setup, Copilot's sessions). Each Dependabot update is a
// workflow of its own name, so one that failed never ran again to pass, and held main's failure open for weeks.
const NOT_MAINS: ReadonlySet<string> = new Set(["dynamic"]);

// One job that failed, as the fixer hears of it: from the job's own webhook, from its run's, or from a runs list.
export interface FailedJob {
    readonly runId: number;
    readonly jobId: number;
    readonly name: string;
    readonly branch: string;
    // The workflow it is a job of, where a push starts several (GitHub).
    readonly workflow?: string | undefined;
    readonly sha?: string | undefined;
    // The job's page, else its run's.
    readonly url?: string | undefined;
    // The first step it failed in, where the forge names steps (GitHub).
    readonly step?: string | undefined;
    // Every step it failed in, in order, where the forge names steps.
    readonly steps?: readonly string[] | undefined;
    // Why it failed, in the forge's own word, where it says (GitLab's `failure_reason`), or why GitHub's cancel of it is a
    // failure (forge/github-cancels.ts).
    readonly reason?: string | undefined;
    // What set its run off, in the forge's word, where it is known.
    readonly trigger?: string | undefined;
    // What its check run annotations say (GitHub), where they were read: a job's own webhook carries none.
    readonly annotations?: readonly string[] | undefined;
    // The runner that ran it, where the forge says.
    readonly runner?: string | undefined;
}

// Whether a conversation has a turn live (running, parked on its person, unwinding a stop, or coming back from a repair),
// read off its card as the daemon serves it: what the fixer asked the daemon's actors while it was the daemon's.
const IN_FLIGHT: ReadonlySet<AgentSummary["status"]> = new Set(["running", "awaiting", "resuming", "stopping", "dismissing"]);
export const runningOf = (agent: Pick<AgentSummary, "status">): boolean => IN_FLIGHT.has(agent.status);

// Whether a run set off this way is main's CI at all (NOT_MAINS).
export const isMainsOwn = (trigger: string | undefined): boolean => trigger === undefined || !NOT_MAINS.has(trigger);

export const heardOf = (job: Pick<FailedJob, "runId" | "jobId">): string => `${job.runId}/${job.jobId}`;
export const workflowOf = (workflow: string | undefined): string => (workflow === undefined || workflow === "" ? ONE_PIPELINE : workflow);
// The one conversation on a streak: the newest a fix-up decision named.
export const fixerOf = (streak: CiFailure): string | undefined => streak.decisions.findLast((decision) => decision.kind === "fix-up")?.conversationId;

// Whether a decision hands the failure to a person. Since 2026-12-04 main's fix agent owns its failure until main passes,
// so only a person's stop does; a hand-back kept from before (its turns spent, a turn that changed nothing, failed or was
// cut off, an agent gone) is nobody's wait, and the next news or the backend's next start picks the failure up again.
const handsToOwner = (decision: MainFailureDecision | undefined): boolean => decision?.kind === "spent" && decision.reason === "stopped";

// Whether the failure waits for a person: nothing more is sent to its fix agent until somebody presses Fix.
export const waitsForOwner = (streak: CiFailure): boolean => handsToOwner(streak.decisions.at(-1));

// The decision that stands: the newest, past any hand-back kept from before that no longer holds.
const standingDecision = (streak: CiFailure): MainFailureDecision | undefined =>
    streak.decisions.findLast((decision) => decision.kind !== "spent" || handsToOwner(decision));

// The branch's current failure as the Pipelines board reads it, with each workflow's newest failed run.
export const mainFailureOf = ([key, streak]: readonly [string, CiFailure]): CiMainFailure => {
    const [repo = "", branch = ""] = key.split("\n");
    const attempts = new Set(streak.decisions.flatMap((decision) => (decision.kind === "fix-up" ? [decision.conversationId] : []))).size;
    return {
        repo,
        branch,
        since: streak.since,
        runId: streak.runId,
        jobs: streak.findings.map(({ text }) => text),
        workflows: Object.entries(streak.workflows).map(([name, runId]) => {
            const findings = streak.findings.filter((finding) => finding.source === name);
            const timedOut = findings.filter((finding) => finding.timedOut === true).map(({ text }) => text);
            const span = streak.spans[name];
            return {
                name,
                runId,
                jobs: findings.map(({ text }) => text),
                ...opt("since", span?.since),
                ...opt("failedAt", span?.failedAt),
                ...opt("trigger", span?.trigger),
                ...opt("timedOut", timedOut.length > 0 ? timedOut : undefined),
            };
        }),
        ...opt("fixer", fixerOf(streak)),
        ...opt("decision", standingDecision(streak)),
        ...opt("attempts", attempts > 0 ? attempts : undefined),
        ...opt("pushed", streak.pushed),
        ...opt("retryAt", streak.retryAt),
    };
};
export const findingOf = (workflow: string, job: string): CiFinding => ({
    id: fnvDigest(`${workflow}\n${job}`),
    source: workflow,
    text: job,
});

// The streak once a run's jobs are handed over: heard, so no later news of them is handed over again.
export const withHeard = (current: CiFailure, jobs: readonly Pick<FailedJob, "runId" | "jobId">[]): CiFailure => ({
    ...current,
    heard: [...new Set([...current.heard, ...jobs.map(heardOf)])].slice(-HEARD_KEPT),
});

// A failed job with what its log said, as far as telling a repeat needs it: what main-words.ts parks.
interface ToldJob {
    readonly job: Pick<FailedJob, "runId" | "jobId" | "name" | "workflow">;
    readonly excerpt: Pick<JobExcerpt, "errors" | "ends">;
    readonly read: boolean;
}

// What a job's log named, whole: every error and how its tasks ended, each by digest, so a repeat is told from a failure
// with one line more. None when the forge would not serve the log.
const namedBy = ({ excerpt, read }: ToldJob): string[] => (read ? [...excerpt.errors, ...excerpt.ends].map(fnvDigest) : []);

// Errors one job remembers its agent was told of, the newest told kept: five failures of the most a digest names.
const TOLD_KEPT = 260;

// The streak once its fix agent was told of these jobs: heard, and each with the errors it was told and when.
export const withTold = (current: CiFailure, told: readonly ToldJob[], at: number): CiFailure => {
    const named = new Map(told.map((each) => [findingOf(workflowOf(each.job.workflow), each.job.name).id, namedBy(each)]));
    return {
        ...withHeard(current, told.map(({ job }) => job)),
        findings: current.findings.map((finding) => {
            const errors = named.get(finding.id) ?? [];
            if (errors.length === 0) {
                return finding;
            }
            const fresh = Object.fromEntries(errors.map((error) => [error, at]));
            const before = Object.entries(finding.told ?? {}).filter(([error]) => fresh[error] === undefined);
            return { ...finding, told: Object.fromEntries([...before, ...Object.entries(fresh)].slice(-TOLD_KEPT)) };
        }),
    };
};

// When the fix agent had last been told everything this job failed with: undefined for a job whose log names nothing, or
// one thing it was never told. A run of a commit older than a fix it made since fails on nothing new.
export const toldAllAt = (streak: CiFailure, parked: ToldJob): number | undefined => {
    const { told = {} } = streak.findings.find(({ id }) => id === findingOf(workflowOf(parked.job.workflow), parked.job.name).id) ?? {};
    const times = namedBy(parked).map((error) => told[error]);
    return times.length === 0 || times.includes(undefined) ? undefined : Math.max(...times.filter((at) => at !== undefined));
};

// The conversations that have been this streak's fix agent, in the order they took it.
export const fixersOf = (streak: CiFailure): string[] => [
    ...new Set(streak.decisions.flatMap((decision) => (decision.kind === "fix-up" && decision.conversationId !== undefined ? [decision.conversationId] : []))),
];

// A successful manual start puts the agent it started on the streak, a person's stop lifted with it, ends any retry
// waiting (the press is the turn it would have started), and acknowledges only the evidence its prompt received.
export const withFixPressed = (
    current: CiFailure,
    press: { readonly jobs: readonly Pick<FailedJob, "runId" | "jobId">[]; readonly conversationId: string; readonly at: number },
): CiFailure => {
    const { retryAt: _retry, ...rest } = withHeard(current, press.jobs);
    return {
        ...rest,
        retries: 0,
        decisions: [
            ...current.decisions,
            { kind: "fix-up", conversationId: press.conversationId, at: press.at, detail: "A person pressed Fix: the fix agent carries on until main passes." },
        ],
    };
};

// Error lines kept on a failing job, and the length each is cut to: enough to match a failing test by name against
// main's (`agents ci`), bounded so a job printing hundreds costs the repair record a few kilobytes.
const ERRORS_KEPT = 10;
const ERROR_CHARS = 240;

// What a job's excerpt names, as its finding keeps it: the errors its failed steps printed (failing tests by name among
// them), then how its tasks ended, which explain a job that printed no error. Undefined when its log was not read.
const keptErrors = (excerpt: Pick<JobExcerpt, "errors" | "ends"> | undefined): string[] | undefined =>
    excerpt === undefined ? undefined : [...excerpt.errors, ...excerpt.ends].slice(0, ERRORS_KEPT).map((line) => oneLine(line, ERROR_CHARS));

// What is kept of a failed job's log, read once: the fix agent's digest of it, and what its finding names for `agents ci`
// (main-known.ts), which only a log the forge served has.
export const excerptOfJob = (job: FailedJob, log: string, logPath: string | undefined): { readonly excerpt: JobExcerpt; readonly named?: JobExcerpt } => {
    const excerpt = excerptOf({ name: job.name, url: job.url, steps: job.steps ?? (job.step === undefined ? [] : [job.step]), log, logPath });
    return isReadLog(log) ? { excerpt, named: excerpt } : { excerpt };
};

// The streak after one more failed job: begun at it when there was none. What the banner shows moves now; the job is
// heard only once it is handed over (withHeard). `excerpt` is what its log said, when it was read.
export const withJob = (current: CiFailure | undefined, job: FailedJob, now: number, excerpt?: Pick<JobExcerpt, "errors" | "ends">): CiFailure => {
    const workflow = workflowOf(job.workflow);
    const streak: CiFailure = current ?? {
        since: now,
        findings: [],
        decisions: [],
        firstRunId: job.runId,
        runId: job.runId,
        count: 0,
        workflows: {},
        spans: {},
        heard: [],
        turns: 0,
        changed: false,
    };
    const newest = streak.workflows[workflow];
    const timedOut = job.reason !== undefined && TIMEOUT_REASONS.has(job.reason);
    const errors = keptErrors(excerpt);
    const finding: CiFinding = {
        ...findingOf(workflow, job.name),
        ...opt("timedOut", timedOut ? true : undefined),
        runId: job.runId,
        ...opt("sha", job.sha),
        readAt: now,
        ...opt("errors", errors),
    };
    // What it last failed with replaces what was kept, unless an older run's news of it arrives after a newer run's; a
    // second hearing of the same run whose log could not be read again keeps the errors the first read.
    const updated = (owed: CiFinding): CiFinding =>
        (owed.runId ?? 0) > job.runId
            ? owed
            : { ...finding, ...opt("errors", errors ?? (owed.runId === job.runId ? owed.errors : undefined)), ...opt("told", owed.told) };
    const span = streak.spans[workflow];
    // A workflow kept before workflows were timed apart was failing already, at most since the streak began.
    const since = span?.since ?? (newest === undefined ? now : streak.since);
    const trigger = job.trigger ?? span?.trigger;
    return {
        ...streak,
        runId: Math.max(streak.runId, job.runId),
        count: streak.count + (newest === undefined || job.runId > newest ? 1 : 0),
        workflows: { ...streak.workflows, [workflow]: Math.max(newest ?? 0, job.runId) },
        spans: { ...streak.spans, [workflow]: { since, failedAt: now, ...opt("trigger", trigger) } },
        // In place, so the jobs keep the order they began failing in; only what it last failed with moves.
        findings: streak.findings.some((owed) => owed.id === finding.id)
            ? streak.findings.map((owed) => (owed.id === finding.id ? updated(owed) : owed))
            : [...streak.findings, finding],
    };
};

// One workflow's times on a streak (`spans`).
export type WorkflowSpan = CiFailure["spans"][string];

// The streak once the boot learned what the forge says of the workflows it kept with no times (main-ends.ts timedApart):
// each gets its times, one whose run is not main's CI comes off, and so does one stale by them. Undefined when nothing is
// left.
export const withLearnedSpans = (
    streak: CiFailure,
    learned: Readonly<Record<string, WorkflowSpan | "not-mains">>,
    now: number,
): CiFailure | undefined => {
    let next: CiFailure | undefined = streak;
    for (const [workflow, span] of Object.entries(learned)) {
        if (next === undefined || next.workflows[workflow] === undefined || next.spans[workflow] !== undefined) {
            continue;
        }
        next = span === "not-mains" ? withoutWorkflow(next, workflow) : { ...next, spans: { ...next.spans, [workflow]: span } };
    }
    return next === undefined ? undefined : withoutStale(next, now);
};

// The streak without every workflow that has neither failed nor passed for MAIN_FAILURE_STALE_MS: nothing measures it
// (a one-off run, a workflow renamed or no longer scheduled). The same streak when none is, undefined when none is left.
export const withoutStale = (streak: CiFailure, now: number): CiFailure | undefined => {
    let next: CiFailure | undefined = streak;
    for (const [workflow, span] of Object.entries(streak.spans)) {
        if (next !== undefined && now - span.failedAt > MAIN_FAILURE_STALE_MS) {
            next = withoutWorkflow(next, workflow);
        }
    }
    return next;
};

// The streak without a workflow: its newest failed run, its jobs failing and its times. Undefined when it was the last.
export const withoutWorkflow = (streak: CiFailure, workflow: string): CiFailure | undefined => {
    const { [workflow]: _run, ...workflows } = streak.workflows;
    const { [workflow]: _span, ...spans } = streak.spans;
    return Object.keys(workflows).length === 0
        ? undefined
        : { ...streak, workflows, spans, findings: streak.findings.filter((owed) => owed.source !== workflow) };
};

// What a finished run of a workflow says that did not pass as a whole (cancelled, or failed elsewhere): each of the
// workflow's jobs failing on main that passed in it is fixed, and a workflow with no job left failing comes off, since
// every job that failed on it has passed since. A run older than the workflow's newest failure says nothing. Then the
// stale come off (withoutStale). The same streak when nothing changed, undefined when nothing is left.
export const withRecovered = (
    streak: CiFailure,
    run: { readonly workflow: string; readonly runId: number; readonly passed: readonly string[] },
    now: number,
): CiFailure | undefined => {
    let next: CiFailure | undefined = streak;
    const newest = streak.workflows[run.workflow];
    if (newest !== undefined && run.runId >= newest) {
        const passed = new Set(run.passed);
        const findings = streak.findings.filter((owed) => owed.source !== run.workflow || !passed.has(owed.text));
        next = findings.length === streak.findings.length ? streak : { ...streak, findings };
        if (!next.findings.some((owed) => owed.source === run.workflow)) {
            next = withoutWorkflow(next, run.workflow);
        }
    }
    return next === undefined ? undefined : withoutStale(next, now);
};
