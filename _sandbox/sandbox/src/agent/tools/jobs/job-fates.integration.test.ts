import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WORKSPACE_ROOT } from "@intentic/constants";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { requires } from "@intentic/testing/requires";
import { pino } from "pino";
import { type LiveRun, RUNS } from "../../../conversations/actor/conversation-holdings.js";
import type { ListeningPort } from "../../../ports/port-scan.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { bashTmuxHooks } from "../agent-terminals.js";
import {
    type BackgroundJob,
    jobStatusPath,
    keepBackgroundJob,
    noteJobShell,
    noteJobWatch,
    settledBackgroundJobs,
    settleLostRuns,
    stopBackgroundJob,
    sweepJobEnds,
} from "./background-jobs.js";
import { openJobNow } from "./background-jobs.testing.js";
import { endJobTheCliStopped } from "./job-stop-reasons.js";
import { jobReport } from "./job-report.js";
import { completionCheck } from "./background-adoption.js";
import { onJobEnded } from "./job-ended.js";
import { INPUT_WAIT_MS } from "./input-wait.js";
import { lookAtRuns } from "./input-wait-follow.js";
import { jobFate, resolveTurnJobs, stopJob } from "./job-fates.js";
import { quietHalted } from "../../subagents/family/halt-quiet.js";
import { settleRunnerlessJobs } from "./job-files.js";
import { jobRunnerPids } from "./job-processes.js";
import { portlessHandedJobs, reattributeHandedPorts } from "./handed-ports.js";

// What a turn's ending does with what it left running, over real processes: each job here runs under a runner shaped
// exactly like the one bin/tmux-run writes into its pane, leading a session of its own as a tmux pane's root does.

const actors = memoryFleet().conversations;
const logger = pino({ level: "silent" });

const dirs: string[] = [];
const leaders: number[] = [];
afterEach(() => {
    for (const pid of leaders.splice(0)) {
        try {
            process.kill(-pid, "SIGKILL");
        } catch {
            // the session already ended, which is what most tests here make happen.
        }
    }
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

// bin/tmux-run's runner, minus the tmux options: the command teed into `out`, then its code published by rename.
const RUNNER = (dir: string): string =>
    [
        `bash ${dir}/cmd 2>&1 | tee -a ${dir}/out`,
        "code=${PIPESTATUS[0]}",
        `echo "$code" > ${dir}/status.part`,
        `mv ${dir}/status.part ${dir}/status`,
        "exit $code",
    ].join("\n");

// `script` gives the runner a terminal of its own, as a tmux pane does; its stdin is a pipe held open, so it never hands
// the program an end of input. SHELL=bash: script runs `$SHELL -c`, and bash execs a lone command, so the runner itself
// leads the session.
const terminal = requires(existsSync("/usr/bin/script"), "util-linux script at /usr/bin/script");
const onTerminal = (runner: string) =>
    spawn("script", ["-qfc", `bash ${runner}`, "/dev/null"], { detached: true, stdio: ["pipe", "ignore", "ignore"], env: { ...process.env, SHELL: "/bin/bash" } });
// detached is setsid: the runner leads a session, as a pane's root process does.
const onNothing = (runner: string) => spawn("bash", [runner], { detached: true, stdio: "ignore" });

// A running job, and the pid leading its session (its pane, as far as anything here can tell).
const running = async (conversationId: string, command = "exec sleep 60", toolUseId?: string, start = onNothing): Promise<{ job: BackgroundJob; leader: number }> => {
    const job = openJobNow(
        { conversationId, profile: {}, conversations: actors },
        { command, session: `agent-${conversationId}`, ...(toolUseId === undefined ? {} : { toolUseId }) },
    );
    if (job === undefined) {
        throw new Error("the job dir could not be minted");
    }
    dirs.push(job.dir);
    writeFileSync(join(job.dir, "cmd"), `${command}\n`);
    writeFileSync(join(job.dir, "runner"), RUNNER(job.dir));
    const child = start(join(job.dir, "runner"));
    child.unref();
    const leader = child.pid;
    if (leader === undefined) {
        throw new Error("the runner did not start");
    }
    leaders.push(leader);
    // Its command is up once the runner has forked it.
    await waitFor(() => expect(existsSync(join(job.dir, "out"))).toBe(true), { timeout: 5_000, interval: 10 });
    return { job, leader };
};

// Looks at the job on a clock running ahead of the real one, past the stillness a prompt needs, until its card says it is
// waiting.
const untilWaiting = async (conversationId: string, job: BackgroundJob): Promise<void> => {
    let ahead = Date.now() + 10_000;
    await waitFor(
        async () => {
            await lookAtRuns("/proc", ahead);
            ahead += INPUT_WAIT_MS;
            expect(card(conversationId, job.id)?.inputWait).toMatchObject({ program: `bash ${join(job.dir, "cmd")}` });
        },
        { timeout: 15_000 },
    );
};

// A turn's run as the conversation holds it: its rows, under an id each ending judges once.
const turnWith = (conversationId: string, rows: readonly TranscriptRow[], id = `run-${conversationId}`): void => {
    const run = unstubbed<LiveRun>("run", { id, rows, done: false, expired: () => false });
    actors.holdings(RUNS).hold(conversationId, conversationId, run);
};

const said = (text: string): TranscriptRow => ({ role: "assistant", text });
const called = (target: string, id = "call-look"): TranscriptRow => ({
    role: "assistant",
    text: "",
    tools: [{ id, name: "Browser navigate", category: "fetch", status: "completed", target }],
});

// The job's pane listening on `port`, the one listener the scan finds.
const listening = (leader: number, port: number) => ({
    conversations: actors,
    logger,
    scanPorts: (): Promise<ListeningPort[]> => Promise.resolve([{ port, host: "127.0.0.1", forwardable: true, pane: leader }]),
});

const card = (conversationId: string, jobId: string) => actors.state(conversationId)?.jobs?.find((entry) => entry.id === jobId);

const ended = async (job: BackgroundJob): Promise<void> => {
    await waitFor(() => expect(existsSync(jobStatusPath(job))).toBe(true), { timeout: 8_000, interval: 20 });
    sweepJobEnds(actors);
};

describe("a job's fate, from what its turn did", () => {
    const idle = { kept: false, ports: [], targets: [], reachedBefore: new Set<number>(), waiting: false };

    it.each<[string, Partial<Parameters<typeof jobFate>[0]>, ReturnType<typeof jobFate>]>([
        ["the agent kept it, though its turn reached it", { kept: true, ports: [5173], targets: ["curl -s localhost:5173"] }, "handed"],
        ["the agent kept it and it listens on nothing", { kept: true }, "handed"],
        ["the agent kept it at a prompt: answering it is the person's", { kept: true, waiting: true }, "handed"],
        ["the agent kept it, though a cut-off turn left it", { kept: true, leftover: true }, "handed"],
        ["the agent kept it, though a cancel stopped the turn", { kept: true, halted: true }, "handed"],
        ["the turn reached a port previously handed to another job", { ports: [5173], targets: ["curl localhost:5173"] }, "stopped"],
        ["it listens on nothing", { targets: ["curl localhost:5173"] }, "awaited"],
        ["it is a test suite's own server, never reached", { ports: [34_567], targets: ["pnpm test"], reachedBefore: new Set([47_148]) }, "awaited"],
        ["only a longer port or its own flag names it", { ports: [5173], targets: ["pnpm dev --port 5173", "curl localhost:51730"] }, "awaited"],
        ["the turn reached it", { ports: [47_148], targets: ["http://127.0.0.1:47148/demo/kit"] }, "stopped"],
        ["the turn reached it over IPv6", { ports: [5173], targets: ["curl -s http://[::1]:5173/"] }, "stopped"],
        ["an earlier turn reached its port", { ports: [47_148], targets: ["pnpm test"], reachedBefore: new Set([47_148]) }, "stopped"],
        ["it sits at a prompt nobody will answer", { waiting: true }, "stopped"],
        ["a cut-off turn left it and the clean run never reached it", { leftover: true }, "stopped"],
        // 2026-11-24: a cancelled subagent's close handed its builds and benches to watches, and their exits woke it again.
        ["a cancel stopped the turn", { ports: [34_567], targets: ["pnpm test"], halted: true }, "stopped"],
    ])("when %s", (_why, fact, fate) => {
        expect(jobFate({ ...idle, ...fact })).toBe(fate);
    });
});

describe("keeping a job for the person", () => {
    it("records the keep on a running job by the id its Bash call returned, and refuses what cannot be kept", async () => {
        const { job } = await running("conv-keep", "exec sleep 60", "tu-keep");
        noteJobShell(actors, "tu-keep", "bkeep1");
        expect(keepBackgroundJob(actors, "conv-keep", "bkeep1", "dev server")).toBe("kept");
        expect(keepBackgroundJob(actors, "conv-keep", "b-nobody", "dev server")).toBe("unknown");
        expect(keepBackgroundJob(actors, "conv-other", "bkeep1", "dev server")).toBe("unknown");
        expect(await stopBackgroundJob(actors, job, "agent")).toBe(true);
        expect(keepBackgroundJob(actors, "conv-keep", "bkeep1", "dev server")).toBe("ended");
    });
});

describe("a turn's ending, over a real job", () => {
    // 2026-10-04: an `npx eslint` asked "Ok to proceed? (y)" into a `| tail`, the turn ended on it, and a six-hour watch
    // held the conversation's land behind a question nobody would answer.
    test.skipIf(!terminal.runs)(terminal.title("stops a job left at a prompt instead of waiting six hours on it, and the card said why first"), async () => {
        const { job } = await running("conv-fate-prompt", `read -p "Ok to proceed? (y) " answer 2>&1 | tail -10`, undefined, onTerminal);
        await untilWaiting("conv-fate-prompt", job);
        turnWith("conv-fate-prompt", [said("The typecheck is still running; I'll report when it finishes.")]);
        await resolveTurnJobs({ conversations: actors, logger, scanPorts: () => Promise.resolve([]) }, "conv-fate-prompt");
        expect(card("conv-fate-prompt", job.id)?.stoppedBy).toBe("turn");
        // Nothing left to hand a watch, so nothing holds the land.
        expect(settledBackgroundJobs(actors, "conv-fate-prompt").running).toEqual([]);
        await ended(job);
        expect(card("conv-fate-prompt", job.id)).toMatchObject({ stoppedBy: "turn", exitCode: 143 });
        expect(card("conv-fate-prompt", job.id)?.inputWait).toBeUndefined();
    });

    it("stops a server the turn used and handed to nobody, frees the land, and wakes nothing", async () => {
        const { job, leader } = await running("conv-fate-stop");
        turnWith("conv-fate-stop", [called("http://127.0.0.1:47148/demo/kit"), said("HTML blocks are highlighted now.")]);
        await resolveTurnJobs(listening(leader, 47_148), "conv-fate-stop");
        // Decided before the processes are gone: the close arms wakes next, and this one is handed to none.
        expect(card("conv-fate-stop", job.id)?.stoppedBy).toBe("turn");
        expect(settledBackgroundJobs(actors, "conv-fate-stop").running).toEqual([]);
        await ended(job);
        expect(readFileSync(jobStatusPath(job), "utf8").trim()).toBe("143");
        expect(card("conv-fate-stop", job.id)).toMatchObject({ stoppedBy: "turn", exitCode: 143 });
        expect(settledBackgroundJobs(actors, "conv-fate-stop")).toEqual({ running: [], unseen: [] });
    });

    // 2026-10-12: the turn looked at its demo server only through Playwright code, whose URL rides the call's input and no
    // target, and the server was left awaited behind a six-hour watch.
    it("stops a server the turn reached only through a call's input, such as Playwright code", async () => {
        const { job, leader } = await running("conv-fate-code");
        const code: TranscriptRow = {
            role: "assistant",
            text: "",
            tools: [
                {
                    id: "call-code",
                    name: "Browser run code unsafe",
                    category: "execute",
                    status: "completed",
                    input: JSON.stringify({ code: "async (page) => { await page.goto('http://127.0.0.1:47148/demo/sandbox'); }" }),
                },
            ],
        };
        turnWith("conv-fate-code", [code, said("All dialogs are on one design now.")]);
        await resolveTurnJobs(listening(leader, 47_148), "conv-fate-code");
        expect(card("conv-fate-code", job.id)?.stoppedBy).toBe("turn");
        expect(settledBackgroundJobs(actors, "conv-fate-code").running).toEqual([]);
    });

    // 2026-10-09: a conflict turn restarted the demo server an earlier turn had looked at, never opened it again, and left
    // it awaited.
    it("stops a server restarted on the port an earlier turn reached, though this turn never opened it", async () => {
        turnWith("conv-fate-again", [called("http://127.0.0.1:47148/demo/kit"), said("Looks right.")], "run-first");
        await resolveTurnJobs(listening(0, 47_148), "conv-fate-again");
        const { job, leader } = await running("conv-fate-again", "exec sleep 60", "tu-restart");
        turnWith("conv-fate-again", [said("Rebase is clean.")], "run-second");
        await resolveTurnJobs(listening(leader, 47_148), "conv-fate-again");
        expect(card("conv-fate-again", job.id)?.stoppedBy).toBe("turn");
    });

    it("leaves a server the agent kept running for the person, then stops it when they ask", async () => {
        const { job, leader } = await running("conv-fate-hand");
        expect(keepBackgroundJob(actors, "conv-fate-hand", job.id, "the app for the person")).toBe("kept");
        turnWith("conv-fate-hand", [called("curl -s localhost:5173"), said("Done.")]);
        await resolveTurnJobs(listening(leader, 5173), "conv-fate-hand");
        expect(card("conv-fate-hand", job.id)).toMatchObject({ handed: true, ports: [5173] });
        // Not handed to a watch: its exit is the person's business now.
        expect(settledBackgroundJobs(actors, "conv-fate-hand").running).toEqual([]);
        expect(existsSync(jobStatusPath(job))).toBe(false);

        expect(await stopJob({ conversations: actors, logger }, job, "person")).toBe(true);
        await ended(job);
        expect(card("conv-fate-hand", job.id)).toMatchObject({ stoppedBy: "person", exitCode: 143 });
        expect(card("conv-fate-hand", job.id)?.handed).toBeUndefined();
    });

    // 2026-11-05: four servers kept together were handed over before they listened, with `ports: []` for good, and the
    // card's "Open in Preview" opened nothing.
    it("names the port of a server kept before it listened, once a later scan sees its pane listen", async () => {
        const { job, leader } = await running("conv-fate-late");
        expect(keepBackgroundJob(actors, "conv-fate-late", job.id, "the app for the person")).toBe("kept");
        turnWith("conv-fate-late", [said("Started the staff panel.")]);
        await resolveTurnJobs({ conversations: actors, logger, scanPorts: () => Promise.resolve([]) }, "conv-fate-late");
        expect(card("conv-fate-late", job.id)).toMatchObject({ handed: true, ports: [] });
        expect(portlessHandedJobs(actors).map((entry) => entry.id)).toContain(job.id);

        // Another pane's listener is not its port.
        await reattributeHandedPorts({ conversations: actors, logger }, [{ port: 8080, host: "127.0.0.1", forwardable: true, pane: leader + 1 }]);
        expect(card("conv-fate-late", job.id)?.ports).toEqual([]);
        await reattributeHandedPorts({ conversations: actors, logger }, [{ port: 47_173, host: "127.0.0.1", forwardable: true, pane: leader }]);
        expect(card("conv-fate-late", job.id)).toMatchObject({ handed: true, ports: [47_173] });

        const moved = { port: 47_174, host: "::1" as const, forwardable: true, pane: leader };
        const old = { ...moved, port: 47_173, session: "agent-another" };
        const claims = await reattributeHandedPorts({ conversations: actors, logger }, [old, moved]);
        expect(claims.get(old)).toEqual({ uncertain: true });
        expect(claims.get(moved)?.job?.jobId).toBe(job.id);
        expect(card("conv-fate-late", job.id)?.ports).toEqual([47_174]);

        // Whose it is cannot be told, so the card keeps what it last knew; the owner's own terminal says it is theirs.
        const unknown = { port: 47_174, host: "127.0.0.1" as const, forwardable: true };
        expect((await reattributeHandedPorts({ conversations: actors, logger }, [unknown])).get(unknown)).toEqual({ uncertain: true });
        expect(card("conv-fate-late", job.id)?.ports).toEqual([47_174]);
        const theirs = { ...unknown, session: "web-1", pane: leader + 1 };
        expect((await reattributeHandedPorts({ conversations: actors, logger }, [theirs])).get(theirs)).toBeUndefined();
        expect(card("conv-fate-late", job.id)?.ports).toEqual([]);
        await reattributeHandedPorts({ conversations: actors, logger }, [moved]);
        expect(portlessHandedJobs(actors).map((entry) => entry.id)).not.toContain(job.id);
    });

    // 2026-11-05: a job whose runner was killed with its pane published no status, and read "running" with no process left.
    it("ends a job whose runner is gone without a status, once past its grace, and leaves a live one running", async () => {
        const gone = await running("conv-fate-gone");
        const live = await running("conv-fate-gone");
        process.kill(-gone.leader, "SIGKILL");
        await waitFor(() => expect(existsSync(`/proc/${String(gone.leader)}`)).toBe(false), { timeout: 5_000, interval: 20 });
        expect(existsSync(jobStatusPath(gone.job))).toBe(false);

        // Inside its grace, a missing runner may be a pane still opening.
        expect(await settleRunnerlessJobs([gone.job, live.job], gone.job.startedAt)).toEqual([]);
        expect(await settleRunnerlessJobs([gone.job, live.job], gone.job.startedAt + 60_000)).toEqual([gone.job.dir]);
        sweepJobEnds(actors);
        expect(readFileSync(jobStatusPath(gone.job), "utf8").trim()).toBe("lost");
        expect(card("conv-fate-gone", gone.job.id)).toMatchObject({ endedAt: expect.any(Number) });
        expect(existsSync(jobStatusPath(live.job))).toBe(false);
        expect(card("conv-fate-gone", live.job.id)?.endedAt).toBeUndefined();
    });

    // One judgement per run is the close's (turn-placement.test.ts); a later run's ending judges an awaited job again.
    it("leaves a listener the turn never reached awaited, and a later run that kept it hands it over", async () => {
        const { job, leader } = await running("conv-fate-await");
        turnWith("conv-fate-await", [said("The suite is still running; I'll pick it up when it finishes.")]);
        await resolveTurnJobs(listening(leader, 34_567), "conv-fate-await");
        expect(card("conv-fate-await", job.id)?.stoppedBy).toBeUndefined();
        expect(settledBackgroundJobs(actors, "conv-fate-await").running.map((entry) => entry.id)).toEqual([job.id]);
        expect(keepBackgroundJob(actors, "conv-fate-await", job.id, "the app for the person")).toBe("kept");
        turnWith("conv-fate-await", [called("curl -s localhost:34567"), said("It's up.")]);
        await resolveTurnJobs(listening(leader, 34_567), "conv-fate-await");
        expect(card("conv-fate-await", job.id)).toMatchObject({ handed: true, ports: [34_567] });
    });

    it("disarms the watch an awaited job was handed to before a person's stop ends it", async () => {
        const { job } = await running("conv-fate-watch");
        settledBackgroundJobs(actors, "conv-fate-watch");
        expect(noteJobWatch(actors, job, "watch-ab12")).toBe(true);
        expect(card("conv-fate-watch", job.id)?.watch).toBe("watch-ab12");
        const disarmed: string[] = [];
        await stopBackgroundJob(actors, job, "person", (_conversation, watch) => {
            disarmed.push(watch);
            return Promise.resolve();
        });
        expect(disarmed).toEqual(["watch-ab12"]);
        await ended(job);
        // A watch that arms after the stop has nobody to wake: the adoption is told so, and disarms it.
        expect(noteJobWatch(actors, job, "watch-late")).toBe(false);
    });
});

// 2026-10-20: a transcript scan an architect ran in the foreground overran into a job, the turn died on a usage limit
// and handed it to a six-hour watch, and the re-run that finished the work ended cleanly without it. Four hours on it
// was still scanning, and its exit would have woken a conversation that was done.
describe("what a cut-off turn left awaited", () => {
    const quiet = { conversations: actors, logger, scanPorts: () => Promise.resolve([]) };

    it("is stopped once the run that carried the work on ends cleanly without reaching it", async () => {
        const { job } = await running("conv-cut-left");
        settledBackgroundJobs(actors, "conv-cut-left", true);
        turnWith("conv-cut-left", [said("All six tasks are done.")], "run-cut-left-2");
        await resolveTurnJobs(quiet, "conv-cut-left", { clean: true });
        expect(card("conv-cut-left", job.id)?.stoppedBy).toBe("turn");
        await ended(job);
        expect(card("conv-cut-left", job.id)).toMatchObject({ stoppedBy: "turn", exitCode: 143 });
    });

    it("stays awaited through a run that was cut off too", async () => {
        const { job } = await running("conv-cut-again");
        settledBackgroundJobs(actors, "conv-cut-again", true);
        turnWith("conv-cut-again", [said("Picking the audit back up.")], "run-cut-again-2");
        await resolveTurnJobs(quiet, "conv-cut-again", { clean: false });
        expect(card("conv-cut-again", job.id)?.stoppedBy).toBeUndefined();
        expect(existsSync(jobStatusPath(job))).toBe(false);
        await stopBackgroundJob(actors, job, "agent");
    });

    it("becomes the wait of a clean run that reached it, which a later run's ending leaves alone", async () => {
        const { job } = await running("conv-cut-reached");
        settledBackgroundJobs(actors, "conv-cut-reached", true);
        turnWith("conv-cut-reached", [called(`wait ${job.id}`), said("Still scanning; I'll read it when it ends.")], "run-cut-reached-2");
        await resolveTurnJobs(quiet, "conv-cut-reached", { clean: true });
        expect(card("conv-cut-reached", job.id)?.stoppedBy).toBeUndefined();
        turnWith("conv-cut-reached", [said("Answered the question.")], "run-cut-reached-3");
        await resolveTurnJobs(quiet, "conv-cut-reached", { clean: true });
        expect(card("conv-cut-reached", job.id)?.stoppedBy).toBeUndefined();
        expect(existsSync(jobStatusPath(job))).toBe(false);
        await stopBackgroundJob(actors, job, "agent");
    });

    it("leaves a job a clean ending awaited alone, as before: that turn ended to wait on it", async () => {
        const { job } = await running("conv-ended-on");
        settledBackgroundJobs(actors, "conv-ended-on");
        turnWith("conv-ended-on", [said("Fixed the typo while the build runs.")], "run-ended-on-2");
        await resolveTurnJobs(quiet, "conv-ended-on", { clean: true });
        expect(card("conv-ended-on", job.id)?.stoppedBy).toBeUndefined();
        await stopBackgroundJob(actors, job, "agent");
    });
});

// 2026-11-24, shinobi-society: a cancelled subagent's builds and benches were handed to watches by its own close, and each
// exit woke it into a turn again; one ran a full turn after three cancels.
describe("a conversation a cancel stopped", () => {
    const quiet = { conversations: actors, logger, scanPorts: () => Promise.resolve([]) };

    it("stops what its turn left running, and one an earlier turn left awaited, as the cancel's", async () => {
        const earlier = await running("conv-halted-close");
        settledBackgroundJobs(actors, "conv-halted-close");
        const { job } = await running("conv-halted-close", "exec sleep 60", "tu-halted-bench");
        turnWith("conv-halted-close", [said("Running the bench in the quiet lane.")], "run-halted-close-2");
        await resolveTurnJobs(quiet, "conv-halted-close", { clean: true, halted: "agent" });
        expect([card("conv-halted-close", earlier.job.id)?.stoppedBy, card("conv-halted-close", job.id)?.stoppedBy]).toEqual(["agent", "agent"]);
        expect(settledBackgroundJobs(actors, "conv-halted-close").running).toEqual([]);
        await ended(job);
        await ended(earlier.job);
        expect(card("conv-halted-close", job.id)).toMatchObject({ stoppedBy: "agent", exitCode: 143 });
    });

    it("at rest, has the jobs it waits on stopped as the cancel's, and a second quieting finds nothing left", async () => {
        const { job } = await running("conv-halted-rest");
        settledBackgroundJobs(actors, "conv-halted-rest");
        expect(await quietHalted({ conversations: actors, logger }, "conv-halted-rest", "person")).toEqual({ jobs: 1, watches: 0, rerun: false, promise: false, words: 0 });
        expect(card("conv-halted-rest", job.id)?.stoppedBy).toBe("person");
        await ended(job);
        expect(await quietHalted({ conversations: actors, logger }, "conv-halted-rest", "person")).toEqual({ jobs: 0, watches: 0, rerun: false, promise: false, words: 0 });
    });
});

describe("the agent's own TaskStop", () => {
    it("ends the job it names, where the CLI's stop only reached tmux-run, and leaves an id it does not hold alone", async () => {
        const { job } = await running("conv-taskstop", "exec sleep 60", "tu-taskstop");
        noteJobShell(actors, "tu-taskstop", "btaskstop1");
        const hook = bashTmuxHooks({ jobs: { conversationId: "conv-taskstop", profile: {}, conversations: actors } }).PostToolUse?.[0]?.hooks[0];
        const taskStop = (id: string) =>
            hook?.(
                { hook_event_name: "PostToolUse", tool_name: "TaskStop", tool_input: { task_id: id }, tool_response: {}, tool_use_id: "tu-stop", session_id: "s", transcript_path: "", cwd: WORKSPACE_ROOT },
                "tu-stop",
                { signal: new AbortController().signal },
            );
        // A subagent's, say.
        await taskStop("a1b2c3");
        expect(existsSync(jobStatusPath(job))).toBe(false);
        let heard = 0;
        const stopHearing = onJobEnded(() => (heard += 1));
        await taskStop("btaskstop1");
        await ended(job);
        stopHearing();
        expect(card("conv-taskstop", job.id)).toMatchObject({ stoppedBy: "agent", exitCode: 143 });
        // The memory budget looks again for work held for room on this.
        expect(heard).toBe(1);
    });
});

// 2026-10-12: the CLI "stopped" a demo server at its background time limit and told the agent so, while the pane served on
// for 29 more minutes and a six-hour watch held the conversation's land.
describe("a stop the CLI made by itself", () => {
    it("ends the job for real, so what the agent was told is true", async () => {
        const { job } = await running("conv-cli-stop", "exec sleep 60", "tu-cli-stop");
        noteJobShell(actors, "tu-cli-stop", "bclistop1");
        expect(await endJobTheCliStopped(actors, "bclistop1", "Background command stopped after reaching its time limit", job.startedAt + 7_200_000)).toBe(true);
        await ended(job);
        expect(card("conv-cli-stop", job.id)).toMatchObject({ stoppedBy: "agent", exitCode: 143 });
        // 2026-11-17, the shinobi-society audit: a bare 143 after two hours read as a crash; its report says why.
        const report = await jobReport(actors, job);
        expect(report.exitCode).toBe(143);
        expect(report.stoppedBecause).toMatch(/^stopped by Claude Code at its background time limit after 2h 0m \(it said: "Background command stopped/);
        expect(spawnSync("sh", ["-c", completionCheck(job)], { encoding: "utf8" }).stdout).toContain("stopped by Claude Code at its background time limit after 2h 0m");
        // Nothing left for the turn's ending to judge, so nothing for a watch to wait on.
        expect(settledBackgroundJobs(actors, "conv-cli-stop").running).toEqual([]);
    });

    it("leaves alone a job the agent kept for the person, one an ending already judged, and an id it does not hold", async () => {
        const kept = await running("conv-cli-stop-kept", "exec sleep 60", "tu-cli-kept");
        noteJobShell(actors, "tu-cli-kept", "bclikept1");
        expect(keepBackgroundJob(actors, "conv-cli-stop-kept", "bclikept1", "dev server")).toBe("kept");
        const judged = await running("conv-cli-stop-judged", "exec sleep 60", "tu-cli-judged");
        noteJobShell(actors, "tu-cli-judged", "bclijudged1");
        settledBackgroundJobs(actors, "conv-cli-stop-judged");
        expect(["bclikept1", "bclijudged1", "b-nobody"].map((id) => endJobTheCliStopped(actors, id))).toEqual([undefined, undefined, undefined]);
        expect([kept, judged].map(({ job }) => existsSync(jobStatusPath(job)))).toEqual([false, false]);
    });
});

// 2026-10-04: a container restart killed an overrun `npm exec` mid-prompt, and the daemon re-armed the watch on it for two
// and a half more hours, waiting on a status no runner was left to write.
describe("a restart under a job", () => {
    it("writes down the end of every run it took down, and leaves the finished, the living and the unfiled alone", async () => {
        const root = mkdtempSync(join(tmpdir(), "settle-lost-"));
        dirs.push(root);
        const run = (name: string, files: Record<string, string>): string => {
            const dir = join(root, `intentic-run-${name}`);
            mkdirSync(dir);
            for (const [file, body] of Object.entries(files)) {
                writeFileSync(join(dir, file), body);
            }
            return dir;
        };
        const lost = run("lost", { "job.json": "{}", cmd: "npx eslint\n", out: "Need to install the following packages:\n" });
        const done = run("done", { "job.json": "{}", cmd: "true\n", out: "", status: "0\n" });
        const unstarted = run("job-unstarted", { "job.json": "{}" });
        const plain = run("plain", { cmd: "ls\n", out: "" });
        const living = run("living", { "job.json": "{}", cmd: "sleep 60\n", out: "", runner: "sleep 60\n" });
        const child = spawn("bash", [join(living, "runner")], { detached: true, stdio: "ignore" });
        child.unref();
        leaders.push(child.pid ?? 0);
        // Its runner stays bash (as tmux-run's does, never exec-ing), whose command line is what marks it alive.
        await waitFor(async () => expect(await jobRunnerPids([living])).toEqual(new Map([[living, child.pid ?? 0]])), { timeout: 5_000 });

        expect((await settleLostRuns(root)).toSorted()).toEqual([lost, unstarted].toSorted());
        expect(readFileSync(join(lost, "status"), "utf8")).toBe("lost\n");
        expect(readFileSync(join(lost, "out"), "utf8")).toBe(
            "Need to install the following packages:\n\n--- intentic: the sandbox restarted while this ran, and the command did not survive the restart\n",
        );
        expect(readFileSync(join(unstarted, "status"), "utf8")).toBe("never-ran\n");
        expect(readFileSync(join(done, "status"), "utf8")).toBe("0\n");
        expect(existsSync(join(plain, "status"))).toBe(false);
        expect(existsSync(join(living, "status"))).toBe(false);
    });
});
