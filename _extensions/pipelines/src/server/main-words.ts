import type { CiFailure } from "@intentic/sandbox-contract/schemas/ci";
import { pushNote } from "./ci-fix.js";
import { digestOf, type JobExcerpt } from "./failure-digest.js";
import { fleetOf, leftOut } from "./main-fleet.js";
import type { FailedJob } from "./main-streak.js";
import type { CiProject } from "./repair.js";

/* WHAT MAIN'S FIX AGENT IS TOLD (main-fixer.ts): its opening, each later run's failures, the words that set it going
   again, and (2026-12-09) a computer its owner step waited on being back, every one of them saying the failure is the
   agent's until the branch passes (2026-12-04) and, with `pushFixes` on, how it pushes its fix itself (ci-fix.ts
   pushNote). Pure: it reads no forge and starts no agent. */

// One failed job handed over, with what is kept of its log.
export interface Parked {
    readonly job: FailedJob;
    readonly excerpt: JobExcerpt;
    // Whether the forge served its log: one it would not serve says nothing of what failed.
    readonly read: boolean;
}

// Why a run's failures are handed over now: the run finished, or it is still going and these are what failed so far.
export type HandOverReason = "finished" | "early";

// A run's failed jobs, in the words a turn reads them by.
const jobsFailed = (runId: number, parked: readonly Parked[]): string =>
    `run ${runId} failed ${parked.length === 1 ? "1 job" : `${parked.length} jobs`}: ${parked.map(({ job }) => `"${job.name}"`).join(", ")}`;

// What the list is: the run's whole word, or what has failed in it so far.
const completeness = (reason: HandOverReason): string =>
    reason === "finished"
        ? `The run has finished, and every verification job in it ran whatever the others concluded, so this is the whole list of what it found wrong.`
        : `The run is still going, so these are the jobs that have failed in it so far; any that fails later in it is sent to you as it fails, so start on these now.`;

// What the fix agent is told of whose failure it is: all of the branch's, until it passes (2026-12-04).
export const owns = (branch: string): string =>
    `You own ${branch}'s CI from now until it passes: every later failure on ${branch} is sent to this conversation, whatever commit brought it (the owner and other agents keep pushing meanwhile), and nobody else is put on it. There is no turn limit, and nothing goes back to the owner unless they stop you, so do not stop at a partial fix or ask for a go-ahead: fix every cause, then end your turn, and the next failure, if there is one, wakes you. Do not wait on runs or watch them.`;

// Where its work goes when it does not push it itself: with `pushFixes` off the owner sends it on, hands-off the sandbox.
const lands = (branch: string): string =>
    `Your work lands in the main tree like any conversation's; it is committed and pushed from there, and the next run on ${branch} measures it.`;

// The fix agent this failure had, and why a fresh one takes it over.
export interface Replaced {
    readonly fixer: string | undefined;
    readonly why: string;
    // It is still on the roster and refuses words: set aside, so the fresh attempt is not that same conversation.
    readonly startOver?: boolean;
}

export const replacedWords = (replaced: Replaced): string =>
    replaced.fixer === undefined ? `You take this failure over.` : `The fix agent this failure had (${replaced.fixer}) ${replaced.why}, so you take it over.`;

// What fails on the branch now, workflow by workflow, from the streak's own record.
export const failingNow = (streak: CiFailure): string => {
    const workflows = [...new Set([...Object.keys(streak.workflows), ...streak.findings.map(({ source }) => source)])];
    return workflows
        .map((workflow) => {
            const jobs = streak.findings.filter(({ source }) => source === workflow).map(({ text }) => `"${text}"`);
            return `${workflow}${jobs.length === 0 ? "" : ` (${jobs.join(", ")})`}`;
        })
        .join("; ");
};

// What a fix agent asked to carry on, or a fresh one, is told the streak's jobs said: each job's errors as its finding
// kept them, since the logs themselves were read when they failed.
export const findingsDigest = (streak: CiFailure): string =>
    streak.findings
        .map((finding) =>
            [
                `- ${finding.source} / ${finding.text}${finding.runId === undefined ? "" : ` (run ${finding.runId}${finding.sha === undefined ? "" : `, commit ${finding.sha.slice(0, 7)}`})`}`,
                ...(finding.errors ?? []).map((error) => `    ${error}`),
            ].join("\n"),
        )
        .join("\n");

export const ASK_MAIN = (branch: string): string =>
    `\`agents ci\` lists every job failing on ${branch} now with the run, commit and errors its log named, beyond what this message carries.`;

// What the fix agent is told first, ahead of the failure's evidence. With `pushTo` the prompt carries how to push
// (ci-fix.ts pushNote); without, where its work lands.
export const openingPreface = (
    project: CiProject,
    branch: string,
    runId: number,
    parked: readonly Parked[],
    reason: HandOverReason,
    pushTo: string | undefined,
    replaced: Replaced | undefined,
): string =>
    [
        `Main's CI is failing: ${jobsFailed(runId, parked)}, on ${branch} of "${project.repo}".`,
        ...(replaced === undefined ? [] : [replacedWords(replaced)]),
        completeness(reason),
        ...leftOut(fleetOf(project.repo, runId)),
        `One cause often fails several jobs (a type error fails every group that compiles it), so group what is below by cause and fix every cause in this turn, not only the first.`,
        ASK_MAIN(branch),
        owns(branch),
        ...(pushTo === undefined ? [lands(branch)] : []),
    ].join(" ");

// What a later run's failures say to the fix agent already on the streak.
export const followUp = (
    project: CiProject,
    streak: CiFailure,
    branch: string,
    runId: number,
    parked: readonly Parked[],
    reason: HandOverReason,
    pushTo: string | undefined,
): string => {
    const sha = parked[0]?.job.sha;
    return [
        [
            `More of main's CI failed: ${jobsFailed(runId, parked)}, on ${branch} of "${project.repo}".`,
            runId === streak.firstRunId
                ? `It is the run this failure began in.`
                : `It is a later run${sha === undefined ? "" : `, at commit ${sha.slice(0, 7)}`}.`,
            completeness(reason),
            ...leftOut(fleetOf(project.repo, runId)),
            `If what you already changed or pushed covers them (the run's commit predates your fix), say so and change nothing; otherwise fix them too, every cause, then end your turn. Every failure on ${branch} is yours until it passes, whatever commit brought it.`,
        ].join(" "),
        ...(pushTo === undefined ? [] : [pushNote(project.repo, pushTo)]),
        `--- what failed ---\n${digestOf(parked.map(({ excerpt }) => excerpt))}`,
    ].join("\n\n");
};

// What a fix agent set going again is told: its turn broke off, or (a hand-back kept from before 2026-12-04) the
// failure it was handed back from is its own again.
export const resumeWords = (project: CiProject, streak: CiFailure, branch: string, broken: boolean, pushTo: string | undefined): string =>
    [
        [
            broken
                ? `Your last turn ended before it finished, so you are set going again on ${branch} of "${project.repo}".`
                : `${branch} of "${project.repo}" still fails, and it is yours again: the turn limit and the hand-back to the owner you ended on are gone.`,
            `Failing on ${branch} now: ${failingNow(streak)}.`,
            ASK_MAIN(branch),
            `Each whole log is kept on this machine at the path an earlier message's \`whole log:\` line names.`,
            owns(branch),
            ...(pushTo === undefined ? [lands(branch)] : []),
        ].join(" "),
        ...(pushTo === undefined ? [] : [pushNote(project.repo, pushTo)]),
        ...(streak.findings.length === 0 ? [] : [`--- what failed, as each job's log named it ---\n${findingsDigest(streak)}`]),
    ].join("\n\n");

// (2026-12-09) What a fix agent whose latest turn ended on an owner step is told once a computer that step waited on is
// connected again (device-return.ts): the step, or some of it, may now be its own to do.
export const reachableWords = (project: CiProject, streak: CiFailure, branch: string, device: string, step: string, pushTo: string | undefined): string =>
    [
        [
            `"${device}" is connected to this sandbox again: it was away when your last turn ended on the owner step below, so that step may now be yours to do.`,
            `Do what of it your tools reach on "${device}" now, then re-run what failed on ${branch} of "${project.repo}" so a run measures it; if any of it is still only a person's to do, end your turn on "Owner step: …" again naming only that part.`,
            `Failing on ${branch} now: ${failingNow(streak)}.`,
            ASK_MAIN(branch),
            owns(branch),
            ...(pushTo === undefined ? [lands(branch)] : []),
        ].join(" "),
        ...(pushTo === undefined ? [] : [pushNote(project.repo, pushTo)]),
        `--- the owner step your last turn ended on ---\n${step}`,
    ].join("\n\n");
