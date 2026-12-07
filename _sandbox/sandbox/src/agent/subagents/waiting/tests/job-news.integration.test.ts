import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { type LiveRun, RUNS } from "../../../../conversations/actor/conversation-holdings.js";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import { type BackgroundJob, openBackgroundJob, settledBackgroundJobs } from "../../../tools/jobs/background-jobs.js";
import { openSpawnedChild, resetSubagents, settleSpawnedChild } from "../../subagents.js";
import {
    CACHE_MARGIN_MS,
    type CacheClock,
    cacheLeftMs,
    FIRST_GAP_MS,
    HELD,
    type JobNews,
    jobNewsOf,
    jobNewsStarter,
    MAX_GAP_MS,
    NEWS_BYTES,
    nextWake,
    SHOWN_FILE,
} from "../job-news.js";
import { waitForWork } from "../work-wait.js";

/* 2026-12-03: a foreground call that comes back still running is filed as a job, and the turn that filed it is told how it
   goes by itself (job-news.ts) on a doubling schedule, instead of the agent polling its log. */

const fleet = memoryFleet().conversations;
const dirs: string[] = [];
beforeEach(() => resetSubagents(fleet));
afterEach(() => {
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

// The soft timeout a job is filed at, from its call's start.
const FILED_MS = 20_000;

const assistantCalling = (id: string): TranscriptRow => ({ role: "assistant", text: "", tools: [{ id, name: "Bash", category: "execute", status: "in_progress" }] });

interface Stage {
    readonly job: BackgroundJob;
    readonly news: JobNews;
    readonly steered: string[];
    // The live run's rows: the last assistant row's call is the one in flight.
    readonly rows: TranscriptRow[];
    readonly out: string;
    readonly at: (ms: number) => number;
}

// A job filed FILED_MS into its call, in a live turn whose model sits in one tool call, its news read with no cleaning.
const stage = (conversationId: string, options: { readonly out?: string; readonly shown?: boolean; readonly clock?: () => CacheClock | undefined; readonly takes?: boolean } = {}): Stage => {
    const steered: string[] = [];
    const conversations = {
        ...fleet,
        steer: (_id: string, text: string): boolean => {
            if (options.takes === false) {
                return false;
            }
            steered.push(text);
            return true;
        },
    };
    const job = openBackgroundJob({ conversationId, profile: {}, conversations: fleet }, { command: "pnpm test", session: `agent-${conversationId}`, description: "Run the tests" });
    if (job === undefined) {
        throw new Error("the job dir could not be minted");
    }
    dirs.push(job.dir);
    const out = join(job.dir, "out");
    writeFileSync(join(job.dir, "cmd"), "pnpm test\n");
    writeFileSync(out, options.out ?? "");
    if (options.shown === true) {
        writeFileSync(join(job.dir, SHOWN_FILE), `${String(Buffer.byteLength(options.out ?? ""))}\n`);
    }
    const rows = [assistantCalling("tu-1")];
    fleet.holdings(RUNS).hold(conversationId, conversationId, unstubbed<LiveRun>("run", { id: `run-${conversationId}`, rows, done: false, expired: () => false, push: () => undefined }));
    const at = (ms: number): number => job.startedAt + ms;
    const news = jobNewsOf({ conversations, cacheClock: options.clock ?? (() => undefined), clean: (lines) => lines }, job, at(FILED_MS));
    if (news === undefined) {
        throw new Error("no news for a job filed in a live turn");
    }
    return { job, news, steered, rows, out, at };
};

// The call that carried the last news got its result, and the model is in its next one.
const nextCall = (rows: TranscriptRow[], id: string): void => {
    for (const tool of rows.flatMap((row) => row.tools ?? [])) {
        tool.status = "completed";
    }
    rows.push(assistantCalling(id));
};

describe("the schedule", () => {
    it("wakes each time the job has run twice as long, never sooner than the first gap, at most five minutes apart", () => {
        expect(nextWake(FILED_MS)).toEqual({ delayMs: FILED_MS, forced: false, byCache: false });
        expect(nextWake(5_000).delayMs).toBe(FIRST_GAP_MS);
        expect(nextWake(400_000)).toEqual({ delayMs: MAX_GAP_MS, forced: true, byCache: false });
        const wakes: number[] = [];
        for (let at = FILED_MS; wakes.length < 6; ) {
            at += nextWake(at).delayMs;
            wakes.push(at / 1000);
        }
        expect(wakes).toEqual([40, 80, 160, 320, 620, 920]);
    });

    it("brings a wake forward to just before the prompt cache would lapse", () => {
        const now = 10_000_000;
        const clock = { at: now - 200_000, ttlMs: 300_000 };
        const left = cacheLeftMs(clock, now);
        expect(left).toBe(100_000 - CACHE_MARGIN_MS);
        expect(nextWake(160_000, left)).toEqual({ delayMs: left, forced: true, byCache: true });
        // One due sooner anyway stays paced; a cache already cold, or none known, bounds nothing.
        expect(nextWake(FILED_MS, left)).toEqual({ delayMs: FILED_MS, forced: false, byCache: false });
        expect(cacheLeftMs({ at: now - 400_000, ttlMs: 300_000 }, now)).toBe(Number.POSITIVE_INFINITY);
        expect(cacheLeftMs(undefined, now)).toBe(Number.POSITIVE_INFINITY);
    });

    it("a wake the cache pulled forward says so even with nothing new, unless a request warmed the cache since", () => {
        let clock: CacheClock | undefined;
        const { news, steered, at, rows } = stage("conv-news-cache", { clock: () => clock });
        // Armed at filing with no clock: its first wake is paced, at 40 s. Then the clock says the cache lapses at 100 s.
        clock = { at: at(0), ttlMs: 100_000 };
        expect(news.wake(at(40_000))).toBe(at(100_000 - CACHE_MARGIN_MS));
        expect(steered).toEqual([]);
        expect(news.wake(at(70_000))).toBe(at(140_000));
        expect(steered).toEqual([expect.stringContaining("(no new output)")]);
        // Pulled forward again by the clock as it stands, then a request warms the cache: the wake goes back to paced.
        nextCall(rows, "tu-2");
        clock = { at: at(100_000), ttlMs: 100_000 };
        expect(news.wake(at(140_000))).toBe(at(200_000 - CACHE_MARGIN_MS));
        clock = { at: at(165_000), ttlMs: 100_000 };
        news.wake(at(170_000));
        expect(steered).toHaveLength(1);
    });
});

describe("what a piece of news says", () => {
    it("only what was printed since the agent last saw the output, with the elapsed time, as the sandbox's words", () => {
        const { job, news, steered, rows, out, at } = stage("conv-news-unseen", { out: "compiling a\ncompiling b\n", shown: true });
        appendFileSync(out, "test 1 ok\ntest 2 ok\n");
        expect(news.wake(at(40_000))).toBe(at(80_000));
        expect(steered).toHaveLength(1);
        expect(steered[0]).toBe(
            `[sandbox: background job ${job.id} ("Run the tests") still running after 40s; automatic progress, not the user's words]\ntest 1 ok\ntest 2 ok`,
        );
        nextCall(rows, "tu-2");
        appendFileSync(out, "test 3 ok\n");
        news.wake(at(80_000));
        expect(steered[1]).toContain("test 3 ok");
        expect(steered[1]).not.toContain("test 1 ok");
    });

    it("skips a paced wake with nothing new, and says `(no new output)` at the five-minute cap", () => {
        const { news, steered, at } = stage("conv-news-quiet");
        let next = news.wake(at(40_000));
        while (next !== undefined && next !== HELD && next < at(620_000)) {
            next = news.wake(next);
        }
        expect(steered).toEqual([]);
        expect(next).toBe(at(620_000));
        news.wake(at(620_000));
        expect(steered).toEqual([expect.stringMatching(/still running after 10m; .*\]\n\(no new output\)$/u)]);
    });

    it("keeps the last lines within the bound and says how many earlier ones it left in the capture", () => {
        const { job, news, steered, out, at } = stage("conv-news-long");
        appendFileSync(out, Array.from({ length: 200 }, (_, line) => `line ${String(line).padStart(3, "0")} ${"x".repeat(40)}\n`).join(""));
        news.wake(at(40_000));
        const [header, first, ...rest] = (steered[0] ?? "").split("\n");
        expect(header).toContain("still running after 40s");
        expect(first).toMatch(new RegExp(`^… \\d+ earlier new lines in ${join(job.dir, "out")}$`, "u"));
        expect(Buffer.byteLength(rest.join("\n"))).toBeLessThanOrEqual(NEWS_BYTES);
        expect(rest.at(-1)).toContain("line 199");
    });

    it("says the elapsed time alone for a capture it cannot read", () => {
        const { news, steered, out, at } = stage("conv-news-unreadable");
        rmSync(out);
        let next = news.wake(at(40_000));
        while (next !== undefined && next !== HELD && next < at(620_000)) {
            next = news.wake(next);
        }
        news.wake(at(620_000));
        expect(steered).toEqual([expect.stringMatching(/still running after 10m; automatic progress, not the user's words\]$/u)]);
    });
});

describe("when nothing is said", () => {
    it("while a wait that returns on the job's exit is parked, on the job itself or on any", async () => {
        const { job, news, steered, out, at } = stage("conv-news-wait");
        appendFileSync(out, "progress\n");
        const parked = new AbortController();
        const onJob = waitForWork(fleet, job.conversationId, { target: job.id, until: ["finished"], timeoutMs: 30_000, signal: parked.signal });
        expect(news.wake(at(40_000))).toBe(HELD);
        parked.abort();
        await onJob;
        openSpawnedChild({ conversationId: job.conversationId, conversations: fleet, subagentsDir: undefined }, { id: "sub-news", description: "port it" });
        const any = new AbortController();
        const onAny = waitForWork(fleet, job.conversationId, { until: ["finished"], timeoutMs: 30_000, signal: any.signal });
        expect(news.wake(at(45_000))).toBe(HELD);
        expect(steered).toEqual([]);
        any.abort();
        await onAny;
        settleSpawnedChild(fleet, "sub-news", { status: "completed", report: "ported" });
        news.wake(at(50_000));
        expect(steered).toEqual([expect.stringContaining("progress")]);
    });

    it("while a wait on something else is parked, which the words would hand back for nothing", async () => {
        const { job, news, steered, out, at } = stage("conv-news-other-wait");
        appendFileSync(out, "progress\n");
        openSpawnedChild({ conversationId: job.conversationId, conversations: fleet, subagentsDir: undefined }, { id: "sub-other", description: "review it" });
        const parked = new AbortController();
        const onChild = waitForWork(fleet, job.conversationId, { target: "sub-other", until: ["finished"], timeoutMs: 30_000, signal: parked.signal });
        expect(news.wake(at(40_000))).toBe(HELD);
        expect(steered).toEqual([]);
        parked.abort();
        await onChild;
        settleSpawnedChild(fleet, "sub-other", { status: "completed", report: "reviewed" });
        news.wake(at(45_000));
        expect(steered).toEqual([expect.stringContaining("progress")]);
    });

    it("while no tool call is in flight, and not twice behind the same call", () => {
        const { news, steered, rows, out, at } = stage("conv-news-flight");
        appendFileSync(out, "one\n");
        const call = rows[0]?.tools?.[0];
        if (call === undefined) {
            throw new Error("no call staged");
        }
        call.status = "completed";
        expect(news.wake(at(40_000))).toBe(HELD);
        call.status = "in_progress";
        news.wake(at(45_000));
        expect(steered).toHaveLength(1);
        appendFileSync(out, "two\n");
        expect(news.wake(at(90_000))).toBe(HELD);
        nextCall(rows, "tu-2");
        news.wake(at(95_000));
        expect(steered).toHaveLength(2);
    });

    it("once the job exited: its end is the exit path's to report", () => {
        const { job, news, steered, out, at } = stage("conv-news-exit");
        appendFileSync(out, "done\n");
        writeFileSync(join(job.dir, "status"), "0\n");
        expect(news.wake(at(40_000))).toBeUndefined();
        expect(news.wake(at(80_000))).toBeUndefined();
        expect(steered).toEqual([]);
    });

    it("once the turn that filed it ended, or another run took its place", () => {
        const ended = stage("conv-news-ended");
        appendFileSync(ended.out, "more\n");
        settledBackgroundJobs(fleet, ended.job.conversationId);
        expect(ended.news.wake(ended.at(40_000))).toBeUndefined();
        const replaced = stage("conv-news-replaced");
        appendFileSync(replaced.out, "more\n");
        fleet.holdings(RUNS).hold(replaced.job.conversationId, replaced.job.conversationId, unstubbed<LiveRun>("run", { id: "a-later-run", rows: replaced.rows, done: false, expired: () => false }));
        expect(replaced.news.wake(replaced.at(40_000))).toBeUndefined();
        expect([...ended.steered, ...replaced.steered]).toEqual([]);
    });

    it("on a runtime that takes no words mid-turn, or once no steerable turn takes them", () => {
        expect(capabilitiesOf("devin", "native").steering).toBe(false);
        expect(jobNewsStarter(fleet, { agent: "devin", harness: "native" })).toBeUndefined();
        expect(jobNewsStarter(fleet, { agent: "claude", harness: "native" })).toEqual(expect.any(Function));
        const { news, out, at } = stage("conv-news-unsteered", { takes: false });
        appendFileSync(out, "more\n");
        expect(news.wake(at(40_000))).toBeUndefined();
    });
});

// A wake held back waits for its conversation to move, not for a clock: until 2026-12-07 it looked again every five
// seconds for as long as a wait stayed parked.
describe("the follower of a filed job", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it("holds its news while a wait is parked, asks nothing meanwhile, and says it once the conversation moves", async () => {
        const conversationId = "conv-news-follow";
        const steered: string[] = [];
        const conversations = {
            ...fleet,
            steer: (_id: string, text: string): boolean => {
                steered.push(text);
                return true;
            },
        };
        const job = openBackgroundJob({ conversationId, profile: {}, conversations: fleet }, { command: "pnpm build", session: `agent-${conversationId}`, description: "Build" });
        if (job === undefined) {
            throw new Error("the job dir could not be minted");
        }
        dirs.push(job.dir);
        writeFileSync(join(job.dir, "cmd"), "pnpm build\n");
        writeFileSync(join(job.dir, "out"), "compiling\n");
        fleet.holdings(RUNS).hold(conversationId, conversationId, unstubbed<LiveRun>("run", { id: `run-${conversationId}`, rows: [assistantCalling("tu-1")], done: false, expired: () => false, push: () => undefined }));
        const parked = new AbortController();
        const waiting = waitForWork(fleet, conversationId, { target: job.id, until: ["finished"], timeoutMs: 60 * 60_000, signal: parked.signal });
        jobNewsStarter(conversations, { agent: "claude", harness: "native" })?.(job);
        // Past every wake the schedule would make in ten minutes: each one finds the wait parked.
        await advanceTimersByTimeAsync(10 * 60_000);
        expect(steered).toEqual([]);
        parked.abort();
        await waiting;
        // The wait's own tool result is what the conversation hears next.
        fleet.send(conversationId, { kind: "jobs-shown", jobs: [] });
        await advanceTimersByTimeAsync(1);
        expect(steered).toEqual([expect.stringContaining("compiling")]);
    });
});
