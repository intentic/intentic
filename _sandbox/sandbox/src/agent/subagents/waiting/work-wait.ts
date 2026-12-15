import { anySignal, whenAborted } from "@intentic/base/async";
import { DisposableStore } from "@intentic/base/lifecycle";
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import type { PendingChildCard } from "../children.js";
import type { ResultValue } from "../child-result.js";
import { whenFileAppears, whenFileWritten } from "../../tools/file-appears.js";
import {
    type BackgroundJob,
    backgroundJobOf,
    jobCommandLine,
    jobFinished,
    jobHandle,
    jobInputWait,
    jobStatusPath,
    runningJobsOf,
} from "../../tools/jobs/background-jobs.js";
import { type JobReport, jobReport } from "../../tools/jobs/job-report.js";
import { followRun } from "../../tools/jobs/input-wait-follow.js";
import { followOutput, matchShown, type OutputFollow, type OutputMatch, REDIRECT_LOOK_MS } from "./output-lines.js";
import { type SubagentWaitOptions, type SubagentWaitUntil, listSubagentSessions, waitForSubagent } from "../subagents.js";
import { anyWaitedOn, matchMarkOf, noteChildLook, noteMatchMark, progressOf, type WaitedOn } from "./wait-progress.js";
import { type SubagentsWaitOptions, type SubagentsWaitOutcome, waitForSubagents } from "./subagent-waits.js";
import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";
import { whenSteered } from "../../../conversations/actor/conversation-holdings.js";
import { ROSTER, subagentRunning } from "../../../conversations/actor/subagent-roster.js";
import { opt } from "../../../opt.js";
import { withdrawQueuedReport } from "./queued-reports.js";
import { parkOnJobs } from "./job-news.js";

// The one park for work a conversation started here: a child agent, or a background command.

export interface WorkWaitOutcome {
    // `message`: words were said into the waiting turn (a person, a watch, a child's report, the sandbox), which its
    // runtime reads only once this tool call returns. `matched`: a line of the command's output matched the pattern.
    readonly outcome: SubagentWaitUntil | "timeout" | "aborted" | "unknown-target" | "message" | "matched";
    // The child that moved, or the target's snapshot on a timeout.
    readonly agent?: SubagentSession;
    // The command that finished, or the target's snapshot on a timeout.
    readonly job?: JobReport;
    // On an `unknown-target` for "any": the background commands still running, which "any" stops waiting on once no
    // child is left, so the caller can name one.
    readonly running?: readonly RunningCommand[];
    // The first line of the command's output the pattern matched, on `matched` (or on `finished`, when its last output did).
    readonly match?: OutputMatch;
    // On a timeout: what moved on each thing waited on since the last answer about it (wait-progress.ts).
    readonly progress?: readonly string[];
}

/** A wait's options, with the pattern a wait on one command reads its output for. */
export type WorkWaitOptions = SubagentWaitOptions & { readonly pattern?: RegExp };

/** A background command still running, as a wait on "any" names it once no child is left to wait on. */
export interface RunningCommand {
    readonly id: string;
    readonly command: string;
}

// A job's completion is bin/tmux-run's status file appearing; polled at this cadence, in ms, only where unwatchable.
const JOB_POLL_MS = 500;

// The first of these jobs to finish, or to sit at a prompt (when the wait counts `blocked`), or the timeout, or the abort.
// Where a conversation's children and commands are held: each conversation's actor.
type Actors = Pick<ConversationActors, "holdings">;

// A command at a prompt is blocked the way a child parked on a question is: it moves only once something answers it, and
// nothing in the waiting turn can type into its pane (input-wait.ts). On 2026-10-04 an agent waited 45 minutes, four
// times over, on an `npx` asking "Ok to proceed? (y)", each wait ending in a timeout with the same unchanged tail.
const waitForJobs = (
    actors: Actors,
    jobs: readonly BackgroundJob[],
    options: Pick<WorkWaitOptions, "timeoutMs" | "signal" | "pattern"> & { readonly until?: SubagentWaitOptions["until"] },
): Promise<WorkWaitOutcome> =>
    new Promise((resolve) => {
        if (options.signal?.aborted === true) {
            resolve({ outcome: "aborted" });
            return;
        }
        // What the wait holds (its deadline, the caller's abort, each job's watch and follow, the poll) joins this store
        // as it is made, and the first answer disposes the lot, so every way out tears down alike.
        const held = new DisposableStore();
        // A wait that answers with these jobs' exits: their progress news holds back meanwhile (job-news.ts).
        held.push(parkOnJobs(actors, jobs));
        let settled = false;
        const settle = (outcome: Promise<WorkWaitOutcome>): void => {
            if (settled) {
                return;
            }
            settled = true;
            held.dispose();
            resolve(outcome);
        };
        const reading = patternReading(actors, jobs, options.pattern);
        const look = (): void => {
            const done = jobs.find(jobFinished);
            if (done !== undefined) {
                settle(reading.ended(done));
                return;
            }
            const asking = options.until?.includes("blocked") === true ? jobs.find((job) => jobInputWait(job) !== undefined) : undefined;
            if (asking !== undefined) {
                settle(jobReport(actors, asking).then((job) => ({ outcome: "blocked", job })));
            }
        };
        const deadline = setTimeout(
            () => {
                look();
                const only = jobs.length === 1 ? jobs[0] : undefined;
                settle(
                    only === undefined
                        ? Promise.resolve({ outcome: "timeout" })
                        : jobReport(actors, only).then((job) => ({ outcome: "timeout", job })),
                );
            },
            Math.max(0, options.timeoutMs),
        );
        deadline.unref();
        held.push(() => clearTimeout(deadline));
        held.push(whenAborted(options.signal, () => settle(Promise.resolve({ outcome: "aborted" }))));
        let poll: ReturnType<typeof setInterval> | undefined;
        for (const job of jobs) {
            // Held before anything can answer: a look below that answers (a job already at a prompt) disposes it too.
            const watch = whenFileAppears(jobStatusPath(job), look);
            if (watch !== undefined) {
                held.push(watch);
            }
            if (settled) {
                return;
            }
            // Hears the job start waiting for input the moment the daemon is sure of it; one already waiting answers now.
            held.push(followRun(job.dir, look, { owner: job.conversationId }));
            look();
            if (settled) {
                return;
            }
            if (watch === undefined && poll === undefined) {
                // allow(product-polling): inotify refused the job's directory, so its status file appearing cannot be heard; armed only then, for this wait alone.
                poll = setInterval(look, JOB_POLL_MS);
                poll.unref();
                held.push(() => clearInterval(poll));
            }
        }
        held.push(reading.scan(settle));
    });

// What a wait reads of one command's output for a pattern (the tool refuses one on anything else), from its start or just
// past the line a pattern last matched there: how an ending is answered, with the match its last output made if it made one, and the
// reading itself, which answers through `hand` once a line matches. Without a pattern, an ending is its report alone.
const patternReading = (actors: Actors, jobs: readonly BackgroundJob[], pattern: RegExp | undefined) => {
    const only = jobs.length === 1 ? jobs[0] : undefined;
    const follow = pattern === undefined || only === undefined ? undefined : followOutput(only.dir, matchMarkOf(actors, only), pattern);
    // A match handed over is filed, so the next pattern wait reads on past it.
    const answer = async (job: BackgroundJob, outcome: "finished" | "matched", match: OutputMatch | undefined): Promise<WorkWaitOutcome> => {
        if (follow !== undefined && match !== undefined) {
            noteMatchMark(actors, job, follow.mark());
        }
        return { outcome, job: await jobReport(actors, job), ...opt("match", match) };
    };
    const ended = async (job: BackgroundJob): Promise<WorkWaitOutcome> => answer(job, "finished", await follow?.look(true));
    const scan = (hand: (outcome: Promise<WorkWaitOutcome>) => void): (() => void) =>
        follow === undefined || only === undefined
            ? () => undefined
            : scanOutput(follow, JOB_POLL_MS, (match) => hand(jobFinished(only) ? ended(only) : answer(only, "matched", match)));
    return { ended, scan };
};

// Reads a followed command's output each time the file it reads from is written, until the pattern matches, then hands
// the match over once; answers the stop. A clock reads again only where no write can be heard: a file whose directory
// cannot be watched (every `ms`), or a capture still empty while only /proc can say where the output went instead
// (followOutput's `seeking`, on its own cadence). Until 2026-12-07 every pattern wait read the file every half second.
const scanOutput = (follow: OutputFollow, ms: number, matched: (match: OutputMatch) => void): (() => void) => {
    let busy = false;
    let again = false;
    let stopped = false;
    let watched: { readonly path: string; readonly stop: (() => void) | undefined } | undefined;
    let later: ReturnType<typeof setTimeout> | undefined;
    const stop = (): void => {
        stopped = true;
        watched?.stop?.();
        clearTimeout(later);
    };
    // Watches the file the reading stands in, up before the look that reads it so no write falls between the two; answers
    // whether it moved to another file (a redirect found), which the next look reads from the start.
    const rewatch = (): boolean => {
        const path = follow.mark().path;
        if (watched?.path === path) {
            return false;
        }
        watched?.stop?.();
        watched = { path, stop: whenFileWritten(path, () => scan()) };
        return true;
    };
    const unheard = (): void => {
        clearTimeout(later);
        later = undefined;
        const wait = watched?.stop === undefined ? ms : follow.seeking() ? REDIRECT_LOOK_MS : undefined;
        if (wait !== undefined) {
            // allow(product-polling): nothing is written that a watch could hear (an unwatchable directory, or output going to a file only /proc names); armed only then, again after each look.
            later = setTimeout(() => scan(), wait);
            later.unref();
        }
    };
    const scan = (): void => {
        if (stopped) {
            return;
        }
        if (busy) {
            again = true;
            return;
        }
        busy = true;
        void follow.look(false).then(
            (match) => {
                busy = false;
                if (stopped) {
                    return;
                }
                if (match !== undefined) {
                    stop();
                    matched(match);
                    return;
                }
                const moved = rewatch();
                unheard();
                if (again || moved) {
                    again = false;
                    scan();
                }
            },
            () => {
                busy = false;
                if (!stopped) {
                    unheard();
                }
            },
        );
    };
    rewatch();
    scan();
    return stop;
};

// What a wait was parked on, for the progress its timeout says.
const waitedOn = (actors: Actors, conversationId: string, options: SubagentWaitOptions): WaitedOn => {
    if (options.target === undefined) {
        return anyWaitedOn(actors, conversationId, options.until.includes("finished"));
    }
    const job = backgroundJobOf(actors, conversationId, options.target);
    return job === undefined ? { jobs: [], children: [options.target] } : { jobs: [job], children: [] };
};

// A timeout says what moved on everything it waited on; any other answer about a child files it as the last look.
const described = async (actors: Actors, conversationId: string, options: SubagentWaitOptions, result: WorkWaitOutcome): Promise<WorkWaitOutcome> => {
    if (result.outcome !== "timeout") {
        if (result.agent !== undefined) {
            noteChildLook(actors, result.agent);
        }
        return result;
    }
    const progress = await progressOf(actors, conversationId, waitedOn(actors, conversationId, options));
    return progress.length === 0 ? result : { ...result, progress };
};

const fromSubagent = async (actors: Actors, conversationId: string, options: SubagentWaitOptions): Promise<WorkWaitOutcome> => {
    const result = await waitForSubagent(actors, conversationId, options);
    return { outcome: result.outcome, ...(result.matched === undefined ? {} : { agent: result.matched }) };
};

// How long a wait lets words said into its turn travel to the runtime before it hands the turn back, so they arrive with
// its answer rather than after the next tool call.
const HEARD_GRACE_MS = 1_500;

// Settles `message` once words are said into the waiting conversation's live turn; never, until then. The signal ends the
// listening with the wait.
export const wordsSaid = (actors: Actors, conversationId: string, signal: AbortSignal): Promise<WorkWaitOutcome> =>
    new Promise((resolve) => {
        let grace: ReturnType<typeof setTimeout> | undefined;
        const stop = whenSteered(actors, conversationId, () => {
            if (grace !== undefined) {
                return;
            }
            grace = setTimeout(() => resolve({ outcome: "message" }), HEARD_GRACE_MS);
            grace.unref();
        });
        // whenAborted, not a bare listener: one added to a signal that has already aborted never fires, and would hold
        // the steer listener for good.
        whenAborted(signal, () => {
            stop();
            clearTimeout(grace);
        });
    });

/**
 * Parks until the named child or command (by the id its Bash call returned) moves, or for "any" whichever moves first;
 * words said into the waiting turn meanwhile hand it back at once, with outcome `message`.
 */
export const waitForWork = async (
    actors: Pick<ConversationActors, "holdings" | "queued" | "send">,
    conversationId: string,
    options: WorkWaitOptions,
): Promise<WorkWaitOutcome> => described(actors, conversationId, options, await awaitWork(actors, conversationId, options));

// The same, answered without the progress a timeout says: a wait on several says it once, for all of them.
const awaitWork = async (
    actors: Pick<ConversationActors, "holdings" | "queued" | "send">,
    conversationId: string,
    options: WorkWaitOptions,
): Promise<WorkWaitOutcome> => {
    if (options.signal?.aborted === true) {
        return { outcome: "aborted" };
    }
    // The wait's own end joined with the caller's stop: whichever comes first ends the park and the listening alike.
    const heard = new AbortController();
    const signal = anySignal(heard.signal, options.signal);
    try {
        const result = await Promise.race([parkOnWork(actors, conversationId, { ...options, signal }), wordsSaid(actors, conversationId, signal)]);
        // This wait hands the child's ending over, so a copy of its report still queued for this conversation would
        // arrive a second time: it comes back out.
        if ((result.outcome === "finished" || result.outcome === "blocked") && result.agent !== undefined) {
            withdrawQueuedReport(actors, result.agent.id);
        }
        return result;
    } finally {
        heard.abort();
    }
};

// A wait's answer with what moved on each thing it waited on, said when it timed out (wait-progress.ts).
type WithProgress<T> = T & { readonly progress?: readonly string[] };

// The progress a timed-out wait on several says, once for all of them.
const withProgress = async <T extends { readonly outcome: string }>(actors: Actors, conversationId: string, waited: WaitedOn, result: T): Promise<WithProgress<T>> => {
    if (result.outcome !== "timeout") {
        return result;
    }
    const progress = await progressOf(actors, conversationId, waited);
    return progress.length === 0 ? result : { ...result, progress };
};

/** A wait on several children as one (subagent-waits.ts waitForSubagents), handed back early for words said into the turn. */
export const waitForChildren = async (
    actors: Pick<ConversationActors, "holdings" | "queued" | "send">,
    conversationId: string,
    options: SubagentsWaitOptions,
): Promise<WithProgress<SubagentsWaitOutcome | { readonly outcome: "message"; readonly agents: readonly SubagentSession[] }>> => {
    const heard = new AbortController();
    const signal = anySignal(heard.signal, options.signal);
    // Fixed here, as the wait fixes them: words said into the turn hand back the children waited on as they stand, not an
    // empty list that reads as nothing being waited on (2026-11-17, the shinobi-society audit).
    const targets = options.targets ?? actors.holdings(ROSTER).of(conversationId).filter(subagentRunning).map((record) => record.id);
    const standing = (): readonly SubagentSession[] =>
        listSubagentSessions(actors).filter((agent) => agent.conversationId === conversationId && targets.includes(agent.id));
    try {
        const result = await Promise.race([
            waitForSubagents(actors, conversationId, { ...options, targets, signal }),
            wordsSaid(actors, conversationId, signal).then(() => ({ outcome: "message" as const, agents: standing() })),
        ]);
        // Every ending this wait hands over comes back out of the queue, or it arrives a second time.
        if (result.outcome !== "message" && result.outcome !== "timeout") {
            for (const agent of result.agents) {
                if (ENDED.has(agent.status) || agent.status === "blocked") {
                    withdrawQueuedReport(actors, agent.id);
                }
                noteChildLook(actors, agent);
            }
        }
        return await withProgress(actors, conversationId, { jobs: [], children: targets }, result);
    } finally {
        heard.abort();
    }
};

/** Explicit targets may mix runtime agent ids, spawned children and Bash job ids. */
export interface NamedWorkOutcome {
    readonly outcome: SubagentsWaitOutcome["outcome"] | "message";
    readonly agents: readonly SubagentSession[];
    readonly jobs: readonly JobReport[];
    readonly matched?: SubagentSession;
    readonly job?: JobReport;
    readonly progress?: readonly string[];
}

export const waitForNamedWork = async (
    actors: Pick<ConversationActors, "holdings" | "queued" | "send">,
    conversationId: string,
    options: SubagentWaitOptions & { readonly targets: readonly string[] },
): Promise<NamedWorkOutcome> => {
    const targets = [...new Set(options.targets)];
    if (targets.length === 0) {
        return { outcome: "unknown-target", agents: [], jobs: [] };
    }
    const ended = new AbortController();
    const signal = anySignal(ended.signal, options.signal);
    const jobs = targets.flatMap((id) => backgroundJobOf(actors, conversationId, id) ?? []);
    const children = targets.filter((id) => backgroundJobOf(actors, conversationId, id) === undefined);
    try {
        const result = await new Promise<WorkWaitOutcome>((resolve, reject) => {
            let remaining = targets.length;
            for (const target of targets) {
                void awaitWork(actors, conversationId, { ...options, target, signal }).then((answer) => {
                    remaining -= 1;
                    const failed = answer.agent?.status === "failed" || answer.agent?.status === "killed" ||
                        (answer.job?.exitCode !== undefined && answer.job.exitCode !== 0);
                    const paused = answer.agent?.status === "paused";
                    if (answer.outcome !== "finished" || failed || paused || remaining === 0) {
                        resolve(answer);
                    }
                }, reject);
            }
        });
        const failed = result.agent?.status === "failed" || result.agent?.status === "killed" ||
            (result.job?.exitCode !== undefined && result.job.exitCode !== 0);
        if (result.agent !== undefined) {
            noteChildLook(actors, result.agent);
        }
        const outcome = failed ? "failed" : result.agent?.status === "paused" ? "blocked" : result.outcome === "matched" ? "finished" : result.outcome;
        return await withProgress(actors, conversationId, { jobs, children }, {
            outcome,
            agents: listSubagentSessions(actors).filter((agent) => agent.conversationId === conversationId &&
                children.some((id) => id === agent.id || actors.holdings(ROSTER).get(agent.id)?.agentId === id)),
            jobs: await Promise.all([...new Set(jobs)].map((job) => jobReport(actors, job))),
            ...opt("matched", result.agent),
            ...opt("job", result.job),
        });
    } finally {
        ended.abort();
    }
};

/** One child as a wait on several hands it over: its row, its whole report and where its work went, once it ended, and
 *  its result where it was spawned with a schema. */
export type WaitedChild = SubagentSession & {
    readonly report?: string;
    readonly landing?: string;
    readonly machine?: string;
    readonly result?: ResultValue;
    readonly resultError?: string;
};

/** What a wait on several answers. */
export interface ChildrenWaitAnswer {
    readonly outcome: SubagentsWaitOutcome["outcome"] | "message";
    // The child that brought the wait back early, and the question it is parked on where it is one.
    readonly agent?: SubagentSession;
    readonly question?: PendingChildCard;
    readonly agents: readonly WaitedChild[];
    readonly note?: string;
    // On a timeout: what moved on each child since the last answer about it (wait-progress.ts).
    readonly progress?: readonly string[];
}

const waitedChild = (agent: SubagentSession, lookups: ChildLookups): WaitedChild => {
    const ended = ENDED.has(agent.status);
    return {
        ...agent,
        ...opt("report", ended ? lookups.report(agent.id) : undefined),
        ...opt("landing", ended ? lookups.landing(agent.id) : undefined),
        ...opt("machine", lookups.machine?.(agent.id)),
        ...resultFields(lookups, agent),
    };
};

/** The answer a wait on several gives: each child with its whole report and where its work went, once it has ended. */
export const childrenWaitAnswer = (
    result: WithProgress<SubagentsWaitOutcome | { readonly outcome: "message"; readonly agents: readonly SubagentSession[] }>,
    lookups: ChildLookups,
): ChildrenWaitAnswer => {
    const matched = "matched" in result ? result.matched : undefined;
    return {
        outcome: result.outcome,
        ...opt("agent", matched),
        ...opt("question", matched !== undefined && result.outcome === "blocked" ? lookups.pendingQuestion(matched.id) : undefined),
        agents: result.agents.map((agent) => waitedChild(agent, lookups)),
        ...opt("note", result.outcome === "message" ? WORDS_SAID : undefined),
        ...opt("progress", result.progress),
    };
};

// The commands of this conversation still running, as an answer names them.
const stillRunning = (actors: Actors, conversationId: string): readonly RunningCommand[] =>
    runningJobsOf(actors, conversationId).map((job) => ({ id: jobHandle(actors, job), command: jobCommandLine(job.command) }));

/* "ANY" WAITS ON COMMANDS ONLY WHILE A CHILD RUNS. Parents call "any" to hear from their children, and a command they
   left running in the background (a dev server, a watcher) never ends by itself: once every child had ended and been
   reported, such a wait sat out its whole timeout, up to half an hour, on a server (2026-10-20). A command that ends
   while a child is still running still answers it; with no child left the wait answers at once and names the commands. */
const parkOnWork = async (actors: Actors, conversationId: string, options: WorkWaitOptions): Promise<WorkWaitOutcome> => {
    // A command finishes, which answers a named wait whatever `until` asks for, or sits at a prompt, which answers one
    // that counts `blocked`.
    const named = options.target === undefined ? undefined : backgroundJobOf(actors, conversationId, options.target);
    if (named !== undefined) {
        return waitForJobs(actors, [named], options);
    }
    const jobs = options.target === undefined && options.until.includes("finished") ? runningJobsOf(actors, conversationId) : [];
    // The loser of the race is stopped with the winner's answer, or with the caller's stop.
    const race = new AbortController();
    const signal = anySignal(race.signal, options.signal);
    try {
        const children = fromSubagent(actors, conversationId, { ...options, signal }).then((result) =>
            result.outcome === "unknown-target" && options.target === undefined ? { ...result, running: stillRunning(actors, conversationId) } : result,
        );
        return await (jobs.length === 0
            ? children
            : Promise.race([children, waitForJobs(actors, jobs, { timeoutMs: options.timeoutMs, signal, until: options.until })]));
    } finally {
        race.abort();
    }
};

// What a wait on a command at a prompt tells the model: waiting again cannot end it, and what can.
const AT_A_PROMPT = (id: string): string =>
    `This command is waiting for input: the process named in waitingForInput is blocked reading its terminal and nothing has moved, and nothing in your turn can type into it, so waiting again will not end it. The \`stop\` tool (target "${id}") ends it. A run that cannot ask does not block: a flag that answers for it (--yes, --no-input), its answer piped in, or prompting turned off (npm_config_yes, GIT_TERMINAL_PROMPT=0). request_help hands its terminal to a person, for what only a person can answer (a password, a one-time code).`;

// What a wait handed back for words said into its turn tells the model, since the words themselves come after it.
export const WORDS_SAID =
    "Something was said into your turn while you waited (the owner, a watch that fired, a child's report or the sandbox): it follows this result. Read it, then wait again if you still need to; nothing you were waiting on has moved.";

// What a wait on "any" tells the model when no child is left but commands still run, which it no longer waits on.
const ONLY_COMMANDS_LEFT =
    "No subagent of this conversation is still running or has an ending left to hand over. \"any\" waits on background commands only while a child runs, since a server never ends by itself: the ones still running are in `running`. Wait on one by its ID if you need it to end.";

// What a wait door reads of a spawned child beyond its roster row.
export interface ChildLookups {
    // The whole question a blocked child is parked on, so the caller can answer it.
    readonly pendingQuestion: (childId: string) => PendingChildCard | undefined;
    // Its last turn's whole closing message, where the row's summary had to cut it.
    readonly report: (childId: string) => string | undefined;
    // Where its work went: into the waiter's own checkout, or held off it by a clash (child-lands.ts childLandingWords).
    readonly landing: (childId: string) => string | undefined;
    // The runner it runs on, undefined for this sandbox: said so a parent never infers the machine from a hostname.
    readonly machine?: (childId: string) => string | undefined;
    // What its last turn handed back against the schema it was spawned with (child-result.ts); undefined without one.
    readonly result?: (childId: string) => { readonly value: ResultValue } | { readonly error: string } | undefined;
}

/** A child's result as a wait hands it over: `result` the value, or `resultError` why there is none. */
export interface ResultFields {
    readonly result?: ResultValue;
    readonly resultError?: string;
}

// Only for a child that completed and was spawned with a schema; every other ending hands nothing back.
const resultFields = (lookups: ChildLookups, agent: SubagentSession | undefined): ResultFields => {
    const result = agent?.status === "completed" ? lookups.result?.(agent.id) : undefined;
    if (result === undefined) {
        return {};
    }
    return "value" in result ? { result: result.value } : { resultError: result.error };
};

// A child whose turn has ended (or paused for the sandbox's re-run) has a report to hand over whole.
const ENDED: ReadonlySet<string> = new Set(["completed", "failed", "killed", "paused"]);

// The commands an "any" answered with no child left still names, where there are any.
const commandsLeft = (result: WorkWaitOutcome): readonly RunningCommand[] | undefined =>
    result.outcome === "unknown-target" && result.running !== undefined && result.running.length > 0 ? result.running : undefined;

// What the answer adds in words, where its fields alone would mislead the next step.
const answerNote = (result: WorkWaitOutcome): string | undefined => {
    if (result.outcome === "message") {
        return WORDS_SAID;
    }
    if (result.outcome === "blocked" && result.job?.waitingForInput !== undefined) {
        return AT_A_PROMPT(result.job.id);
    }
    return commandsLeft(result) === undefined ? undefined : ONLY_COMMANDS_LEFT;
};

/** A command as a timed-out wait hands it over: its progress already says its last lines, which its 4 KB tail repeats. */
export const untailed = (job: JobReport): Omit<JobReport, "outputTail"> => {
    const { outputTail: _said, ...rest } = job;
    return rest;
};

/** The answer every wait door gives: a blocked child's whole question, and an ended one's whole report where its row cut it. */
export const workWaitAnswer = (result: WorkWaitOutcome, lookups: ChildLookups): Record<string, unknown> => {
    const agent = result.agent;
    const question = result.outcome === "blocked" && agent !== undefined ? lookups.pendingQuestion(agent.id) : undefined;
    const whole = agent !== undefined && ENDED.has(agent.status) ? lookups.report(agent.id) : undefined;
    // Only where it says more than the row's summary, which is its head.
    const report = whole !== undefined && whole.trim().length > (agent?.summary?.length ?? 0) ? whole : undefined;
    const landing = agent !== undefined && ENDED.has(agent.status) ? lookups.landing(agent.id) : undefined;
    return {
        outcome: result.outcome,
        ...(agent === undefined ? {} : { agent }),
        ...resultFields(lookups, agent),
        ...(result.job === undefined ? {} : { job: result.progress === undefined ? result.job : untailed(result.job) }),
        ...opt("match", result.match === undefined ? undefined : matchShown(result.match)),
        ...opt("progress", result.progress),
        ...opt("running", commandsLeft(result)),
        ...(question === undefined ? {} : { question }),
        ...opt("report", report),
        ...opt("landing", landing),
        ...opt("machine", agent === undefined ? undefined : lookups.machine?.(agent.id)),
        ...opt("note", answerNote(result)),
    };
};
