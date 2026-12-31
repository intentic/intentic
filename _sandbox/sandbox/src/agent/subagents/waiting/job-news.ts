import { briefDuration } from "@intentic/base/format";
import { CLEANERS, cleanLines, type SecretValue, secretValues } from "@intentic/output-cleaners/cleaners";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { type JobNewsFields, jobNewsPrompt } from "@intentic/sandbox-contract/events/arrivals/job-news";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";
import type { ConversationEvent } from "../../../conversations/actor/conversation-decide.js";
import { type Holding, steerHeard, turnRunOf } from "../../../conversations/actor/conversation-holdings.js";
import { steerTurn } from "../../checkpoints/agent-steering.js";
import { type BackgroundJob, jobFinished, jobHandle, jobInputWait, jobOutputPath, JOBS, lastModelRequestAt } from "../../tools/jobs/background-jobs.js";
import { OUTPUT_FILE } from "../../tools/jobs/job-files.js";
import { readRunFile, readRunFileAt } from "../../tools/jobs/run-files.js";
import { captureStart, newlines, type OutputMark, type OutputRead, readOutputOn, shownLine } from "./output-lines.js";
import { noteOutputLook, outputLookOf } from "./wait-progress.js";

/* PROGRESS NEWS FOR A COMMAND THAT CAME BACK STILL RUNNING (2026-12-03). A foreground call that runs past bin/tmux-run's
   soft timeout comes back early and is filed as a job (fileOverrunCommand); until then the agent heard nothing more of it
   before it exited, so it polled the log (1,916 polling calls behind 922 early returns, 2026-09-26..10-02), and the soft
   timeout was raised to 110 s to make that rarer, which held every such turn for 110 s. Now the turn that filed the job
   is told how it is going without asking, on the reference design's schedule (sagent's WakeSchedule): a wake each time
   the job has run twice as long, at most five minutes apart, and before the prompt cache would lapse. Each says only what
   the command printed since the agent last saw its output, cleaned as shell output is and cut to its last 2 KB, as the
   sandbox's own words between two tool calls, never as the owner's. With the news pushed, the soft timeout came down.

   Never while a `wait` is parked: one on this job says the end itself, and any other would be handed back by the words
   at the cost of a model step (a wait on a child while a build runs). Never once the turn that filed
   it is over or the job exited (the exit path reports that), never on a runtime that takes no words mid-turn, and never a
   turn started for it. Only while one of the agent's tool calls is in flight, and not twice behind the same call: a runtime
   reads steered words with the next tool result, while words that arrive after the model's last answer would start a run
   of their own. A wake that finds nothing new is skipped unless a cap set it (the five-minute gap or the cache), which
   says `(no new output)`; a capture it cannot read is said as the elapsed time alone. */

// The gap to the next wake is as long as the job has run, never under the first: so a wake comes each time it has run
// twice as long. At most MAX_GAP_MS apart, and CACHE_MARGIN_MS before the prompt cache would lapse (sagent's figures).
export const FIRST_GAP_MS = 15_000;
export const MAX_GAP_MS = 5 * 60_000;
export const CACHE_MARGIN_MS = 30_000;

// What a wake held back answers (a wait parked, the model answering, the last news not read yet): it looks again on the
// conversation's next tool call or move rather than on a clock. Until 2026-12-07 it looked again every five seconds,
// for as long as a wait stayed parked.
export const HELD = "held";

// Most bytes of output one piece of news says, and how many lines are read from the end before that bound cuts.
export const NEWS_BYTES = 2_000;
const NEWS_LINES = 80;

/** When the next wake comes, and whether a cap set it: such a wake says something even when nothing was printed. */
export interface NextWake {
    readonly delayMs: number;
    readonly forced: boolean;
    // The cache's deadline set it, as the clock stood at `cachedAt`: a request since warmed the cache again.
    readonly byCache: boolean;
}

/** The next wake after a job has run `elapsedMs`, with `cacheLeftMs` until the prompt cache must be kept warm. */
export const nextWake = (elapsedMs: number, cacheLeftMs: number = Number.POSITIVE_INFINITY): NextWake => {
    const paced = Math.max(FIRST_GAP_MS, elapsedMs);
    const cap = Math.min(cacheLeftMs, MAX_GAP_MS);
    return { delayMs: Math.min(paced, cap), forced: cap <= paced, byCache: cacheLeftMs < MAX_GAP_MS && cacheLeftMs <= paced };
};

/** A conversation's prompt-cache clock: its last main-thread request and the TTL its entry was written under (prompt-cache.ts). */
export interface CacheClock {
    readonly at: number;
    readonly ttlMs: number;
}

/** How long until a wake must come to keep the cache warm; unbounded with no clock, or once it lapsed (nothing keeps it). */
export const cacheLeftMs = (clock: CacheClock | undefined, now: number): number => {
    if (clock === undefined) {
        return Number.POSITIVE_INFINITY;
    }
    const left = clock.at + clock.ttlMs - CACHE_MARGIN_MS - now;
    return left > 0 ? left : Number.POSITIVE_INFINITY;
};

/* ---- the waits that say a job's end themselves ---- */

// The jobs each parked `wait` returns on, by park: such a wait answers with the exit, so news meanwhile would only cut it
// short (work-wait.ts parks here).
const JOB_WAITS: Holding<readonly string[]> = { name: "job waits" };
let parks = 0;

/** Files a wait parked on these jobs until the stop it answers; nothing for none. */
export const parkOnJobs = (actors: Pick<ConversationActors, "holdings">, jobs: readonly BackgroundJob[]): (() => void) => {
    const first = jobs[0];
    if (first === undefined) {
        return () => undefined;
    }
    parks += 1;
    const id = `park-${String(parks)}`;
    actors.holdings(JOB_WAITS).hold(first.conversationId, id, jobs.map((job) => job.id));
    return () => {
        actors.holdings(JOB_WAITS).drop(id);
    };
};

/** Whether a parked wait returns on this job's exit. */
const jobAwaited = (actors: Pick<ConversationActors, "holdings">, job: BackgroundJob): boolean =>
    actors
        .holdings(JOB_WAITS)
        .of(job.conversationId)
        .some((ids) => ids.includes(job.id));

/* ---- reading what is new ---- */

// The top-level tool calls of a live run still waiting on their results: words steered now arrive with one of them.
const toolsInFlight = (rows: readonly TranscriptRow[]): readonly string[] =>
    rows.flatMap((row) => (row.role === "assistant" ? (row.tools ?? []).filter((tool) => tool.status === "pending" || tool.status === "in_progress").map((tool) => tool.id) : []));

// What the shell's own filter does with a still-running command's lines (output-cleaners' cleanLines on a non-zero code:
// repeats folded, a generous tail, secrets masked), with the sandbox's stored values.
const cleanRunning = (lines: readonly string[], command: string): readonly string[] => {
    let values: readonly SecretValue[];
    try {
        values = secretValues();
    } catch {
        // an unreadable vault leaves the name-shaped masking, as the shell filter does
        values = [];
    }
    return cleanLines(lines, { command, exitCode: "running", enabled: new Set(CLEANERS), values }).lines;
};

// The mark just past what the early return showed: tmux-run writes the capture's size as it returns (`shown`), cut back to
// the last whole line, which is said again rather than lost. The capture's start where it wrote none.
const shownMarkOf = async (dir: string): Promise<OutputMark> => {
    try {
        const offset = Number((await readRunFile(dir, SHOWN_FILE)).text.trim());
        if (!Number.isInteger(offset) || offset <= 0) {
            return captureStart(dir);
        }
        const head = (await readRunFileAt(dir, OUTPUT_FILE, 0, offset)).data;
        const cut = head.lastIndexOf(10) + 1;
        return { path: captureStart(dir).path, offset: cut, lines: newlines(head, cut) };
    } catch {
        // an early return that wrote no size is read from the capture's start
        return captureStart(dir);
    }
};

/** What bin/tmux-run writes beside the capture as a call comes back early: how many bytes of it that answer showed. */
export const SHOWN_FILE = "shown";

// Whether the capture can be read at all: one that cannot is said as the elapsed time alone.
const readable = async (dir: string): Promise<boolean> => {
    try {
        await readRunFileAt(dir, OUTPUT_FILE, 0, 0);
        return true;
    } catch {
        // a capture swept or never written is exactly what this asks
        return false;
    }
};

// The lines kept from the end within NEWS_BYTES; a line is never cut, since shownLine already bounds each.
const lastWithin = (lines: readonly string[]): readonly string[] => {
    const kept: string[] = [];
    let bytes = 0;
    for (const line of lines.toReversed()) {
        const size = Buffer.byteLength(line) + 1;
        if (kept.length > 0 && bytes + size > NEWS_BYTES) {
            break;
        }
        kept.unshift(line);
        bytes += size;
    }
    return kept;
};

/** What one piece of news carries: what was printed since `read` started, its last lines within NEWS_BYTES. */
const printedOf = (job: BackgroundJob, read: OutputRead, clean: (lines: readonly string[], command: string) => readonly string[]): NonNullable<JobNewsFields["printed"]> => {
    const file = jobOutputPath(job);
    if (read.bytes === 0) {
        return { lines: [], skipped: 0, file };
    }
    const lines = clean([...read.last.map(shownLine), ...(read.unfinished === undefined ? [] : [read.unfinished])], job.command);
    const kept = lastWithin(lines);
    return { lines: kept, skipped: Math.max(0, read.lines - kept.length), file };
};

/* ---- one job's news ---- */

export interface JobNewsDeps {
    readonly conversations: Pick<ConversationActors, "steer" | "send" | "holdings" | "observe">;
    // The conversation's prompt-cache clock, undefined where nobody knows its TTL.
    readonly cacheClock: (conversationId: string) => CacheClock | undefined;
    // How a still-running command's lines are cleaned before they are said; the shell filter's own by default.
    readonly clean?: (lines: readonly string[], command: string) => readonly string[];
}

// The next wake as it was armed: when, and what forces it to say something: the five-minute gap, or the cache's deadline
// as the clock stood then (a request since warmed the cache again, and the wake goes back to being paced).
interface WakePlan {
    readonly at: number;
    readonly byGap: boolean;
    readonly byCacheAt: number | undefined;
}

/**
 * One job's news, driven from outside: `wake` looks once at `now` and answers when to look next, HELD to look again once
 * the conversation moves, undefined once it stopped.
 */
export interface JobNews {
    readonly wake: (now: number) => Promise<number | typeof HELD | undefined>;
    readonly stop: () => void;
}

/**
 * The news of a job filed in a live turn, armed for its first wake; undefined where no turn is running to hear it. `now`
 * is the moment it was filed.
 */
export const jobNewsOf = (deps: JobNewsDeps, job: BackgroundJob, now: number): JobNews | undefined => {
    const actors = deps.conversations;
    const run = turnRunOf(actors, job.conversationId);
    if (run === undefined || run.done) {
        return undefined;
    }
    const filedIn = run.id;
    const clean = deps.clean ?? cleanRunning;
    // Read with the first news: what the early return showed stands beside the capture for as long as the capture does.
    let mark: OutputMark | undefined;
    let stopped = false;
    // The tool calls in flight when the last news went: until each has its result, that news is still on its way.
    let carriers: readonly string[] = [];
    let plan: WakePlan = { at: 0, byGap: false, byCacheAt: undefined };
    const arm = (at: number): number => {
        const clock = deps.cacheClock(job.conversationId);
        const next = nextWake(at - job.startedAt, cacheLeftMs(clock, at));
        plan = { at: at + next.delayMs, byGap: next.forced && !next.byCache, byCacheAt: next.byCache ? clock?.at : undefined };
        return plan.at;
    };
    arm(now);
    const stop = (): void => {
        stopped = true;
    };
    // Its turn is the one that filed it and still running, and the job neither ended nor was decided about.
    const live = (): boolean => {
        const record = actors.holdings(JOBS).get(job.id);
        const current = turnRunOf(actors, job.conversationId);
        return record !== undefined && !record.ended && record.fate === undefined && !jobFinished(job) && current?.id === filedIn && !current.done;
    };
    // Any parked wait holds it back, not only one on this job: steered words hand a wait back at once (work-wait.ts
    // wordsSaid), so news of a build said while the agent waits on a child would cost a model step to say nothing it asked.
    const held = (): boolean => {
        if (jobAwaited(actors, job) || steerHeard(actors, job.conversationId)) {
            return true;
        }
        const flying = toolsInFlight(turnRunOf(actors, job.conversationId)?.rows ?? []);
        return flying.length === 0 || carriers.some((id) => flying.includes(id));
    };
    // From the farther of its own mark and the last look a wait filed on the same capture.
    const readFrom = (own: OutputMark): OutputMark => {
        const look = outputLookOf(actors, job);
        return look !== undefined && look.path === own.path && look.offset > own.offset ? look : own;
    };
    // What was printed since, or undefined for a capture that cannot be read.
    const readNew = async (): Promise<OutputRead | undefined> => {
        if (!(await readable(job.dir))) {
            return undefined;
        }
        mark ??= await shownMarkOf(job.dir);
        return readOutputOn(job.dir, readFrom(mark), { last: NEWS_LINES });
    };
    const say = (read: OutputRead | undefined, at: number, forced: boolean): boolean | undefined => {
        const news: JobNewsFields = {
            job: jobHandle(actors, job),
            label: job.label,
            elapsed: briefDuration(Math.round((at - job.startedAt) / 1000)),
            waiting: jobInputWait(job)?.program,
        };
        if (read === undefined) {
            return forced ? steerTurn(actors, job.conversationId, { text: jobNewsPrompt(news), voice: "sandbox" }) : undefined;
        }
        if (read.bytes === 0 && !forced) {
            return undefined;
        }
        const said = steerTurn(actors, job.conversationId, { text: jobNewsPrompt({ ...news, printed: printedOf(job, read, clean) }), voice: "sandbox" });
        if (said) {
            mark = read.mark;
            const look = outputLookOf(actors, job);
            if (look === undefined || look.path === read.mark.path) {
                noteOutputLook(actors, job, read.mark);
            }
        }
        return said;
    };
    // What keeps a wake from saying anything, asked before its output is read and again once it was: a wait may have
    // parked, or the turn ended, in between.
    const barred = (at: number): { readonly answer: number | typeof HELD | undefined } | undefined => {
        if (stopped || !live()) {
            stopped = true;
            return { answer: undefined };
        }
        if (at < plan.at) {
            return { answer: plan.at };
        }
        return held() ? { answer: HELD } : undefined;
    };
    const wake = async (at: number): Promise<number | typeof HELD | undefined> => {
        const before = barred(at);
        if (before !== undefined) {
            return before.answer;
        }
        const read = await readNew();
        const since = barred(at);
        if (since !== undefined) {
            return since.answer;
        }
        const forced = plan.byGap || (plan.byCacheAt !== undefined && deps.cacheClock(job.conversationId)?.at === plan.byCacheAt);
        const said = say(read, at, forced);
        if (said === false) {
            // No steerable turn took the words: the runtime takes none mid-turn, or the turn is closing.
            stopped = true;
            return undefined;
        }
        if (said === true) {
            carriers = toolsInFlight(turnRunOf(actors, job.conversationId)?.rows ?? []);
        }
        return arm(at);
    };
    return { wake, stop };
};

// Each job's news while it runs, held by its conversation: a dispose clears its timer and its listening.
const NEWS: Holding<JobNews> = { name: "job news", dropped: (news) => news.stop() };

// The moves of a conversation that can end a hold: any of its own events but the frames between tool calls (the model's
// words as they stream), since what holds news back is a wait parked, or a tool call not begun or not answered yet.
const mayRelease = (event: ConversationEvent): boolean =>
    event.kind !== "frame" || event.frame.kind === "tool_call" || event.frame.kind === "tool_call_update";

/** Starts a filed job's news on timers of its own; nothing where no turn is running to hear it. */
const followJobNews = (deps: JobNewsDeps, job: BackgroundJob): void => {
    const news = jobNewsOf(deps, job, Date.now());
    if (news === undefined) {
        return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unhear: (() => void) | undefined;
    const holdings = deps.conversations.holdings(NEWS);
    holdings.hold(job.conversationId, job.id, {
        wake: news.wake,
        stop: () => {
            news.stop();
            clearTimeout(timer);
            unhear?.();
        },
    });
    const next = (answer: number | typeof HELD | undefined): void => {
        if (answer === undefined) {
            holdings.drop(job.id);
            return;
        }
        if (answer === HELD) {
            // Heard inside the actor's `send`: the look waits for the turn of the loop after it.
            unhear = deps.conversations.observe((id, event) => {
                if (id !== job.conversationId || !mayRelease(event)) {
                    return;
                }
                unhear?.();
                unhear = undefined;
                setImmediate(look);
            });
            return;
        }
        // allow(product-polling): a schedule, not a look for a change: news each time the job has run twice as long, at most five minutes apart and before the prompt cache lapses (nextWake).
        timer = setTimeout(look, Math.max(0, answer - Date.now()));
        timer.unref();
    };
    // A look never rejects: what it reads answers for a file it cannot.
    const look = (): void => void news.wake(Date.now()).then(next);
    look();
};

// The clock a conversation's cache keeps: the TTL its last measured request was written under, from the later of that
// request and the last main-thread request this turn made (background-jobs.ts lastModelRequestAt); none without a TTL.
const cacheClockOf =
    (conversations: Pick<ConversationActors, "state" | "holdings">) =>
    (conversationId: string): CacheClock | undefined => {
        const cache = conversations.state(conversationId)?.turn.promptCache;
        return cache === undefined ? undefined : { at: Math.max(cache.at, lastModelRequestAt(conversations, conversationId) ?? 0), ttlMs: cache.ttlMs };
    };

/**
 * What a turn's job seed starts each filed job's news with (BackgroundJobSeed.news), for a runtime that takes words
 * mid-turn; undefined for one that takes none (AgentCapabilities.steering), whose jobs hear nothing until they end.
 */
export const jobNewsStarter = (
    conversations: Pick<ConversationActors, "steer" | "send" | "holdings" | "state" | "observe">,
    runtime: { readonly agent: Parameters<typeof capabilitiesOf>[0]; readonly harness: Parameters<typeof capabilitiesOf>[1] },
): ((job: BackgroundJob) => void) | undefined =>
    capabilitiesOf(runtime.agent, runtime.harness).steering ? (job) => followJobNews({ conversations, cacheClock: cacheClockOf(conversations) }, job) : undefined;
