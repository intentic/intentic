import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SteeringQueue } from "../../../checkpoints/agent-steering.js";
import { type BackgroundJob, noteJobShell, openBackgroundJob } from "../../../tools/jobs/background-jobs.js";
import { noteSpawnedChild, openSpawnedChild, resetSubagents, settleSpawnedChild, subagentEndingReporter } from "../../subagents.js";
import { noteChildWork } from "../../child-verification.js";
import { noteQueuedReport } from "../queued-reports.js";
import { waitForChildren, waitForWork, workWaitAnswer } from "../work-wait.js";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import { noteRunnerLink } from "../../../../conversations/actor/subagent-roster.js";

// One fleet's actors, which hold every record the registry under test files.
const actors = memoryFleet().conversations;

// A background command is waitable work, not an unknown target.

const dirs: string[] = [];
beforeEach(() => resetSubagents(actors));
afterEach(() => {
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

const job = (conversationId: string, toolUseId: string, shellId: string): BackgroundJob => {
    const opened = openBackgroundJob(
        { conversationId, profile: {}, conversations: actors },
        { command: "pnpm build", session: `agent-${conversationId}`, toolUseId },
    );
    if (opened === undefined) {
        throw new Error("the job dir could not be minted");
    }
    dirs.push(opened.dir);
    noteJobShell(actors, toolUseId, shellId);
    return opened;
};

const finish = (target: BackgroundJob, code: string, output: string): void => {
    writeFileSync(join(target.dir, "out"), output);
    writeFileSync(join(target.dir, "status"), `${code}\n`);
};

describe("waitForWork", () => {
    it("parks on a background command named by the id its Bash call returned, and answers with how it ended", async () => {
        const build = job("conv-w1", "tu-w1", "bsh-w1");
        const wait = waitForWork(actors, "conv-w1", { target: "bsh-w1", until: ["blocked", "finished"], timeoutMs: 5_000 });
        finish(build, "1", "error TS2345\n");
        expect(await wait).toMatchObject({ outcome: "finished", job: { id: "bsh-w1", exitCode: 1, running: false, outputTail: "error TS2345\n" } });
    });

    it("answers a timeout with the command's state so far", async () => {
        const build = job("conv-w2", "tu-w2", "bsh-w2");
        writeFileSync(join(build.dir, "out"), "compiling…\n");
        expect(await waitForWork(actors, "conv-w2", { target: "bsh-w2", until: ["finished"], timeoutMs: 20 })).toMatchObject({
            outcome: "timeout",
            job: { id: "bsh-w2", running: true, outputTail: "compiling…\n" },
        });
    });

    // A server left running never ends by itself: a wait on "any" once every child had ended sat out its whole timeout.
    it("with no target and no child left, answers at once and names the commands still running", async () => {
        job("conv-w3", "tu-w3", "bsh-w3");
        expect(await waitForWork(actors, "conv-w3", { until: ["blocked", "finished"], timeoutMs: 5_000 })).toEqual({
            outcome: "unknown-target",
            running: [{ id: "bsh-w3", command: "pnpm build" }],
        });
    });

    it("with no target, a child that ended and was reported leaves nothing to park on, whatever still runs", async () => {
        job("conv-w3b", "tu-w3b", "bsh-w3b");
        openSpawnedChild(
            { conversationId: "conv-w3b", conversations: actors, subagentsDir: undefined },
            { id: "sub-w3b", description: "port it" },
        );
        settleSpawnedChild(actors, "sub-w3b", { status: "completed", report: "ported" });
        expect(await waitForWork(actors, "conv-w3b", { until: ["finished"], timeoutMs: 5_000 })).toMatchObject({ outcome: "finished", agent: { id: "sub-w3b" } });
        expect(await waitForWork(actors, "conv-w3b", { until: ["finished"], timeoutMs: 5_000 })).toMatchObject({
            outcome: "unknown-target",
            running: [{ id: "bsh-w3b" }],
        });
    });

    it("with no target, a command finishing while a child still runs ends the wait", async () => {
        const build = job("conv-w3c", "tu-w3c", "bsh-w3c");
        openSpawnedChild(
            { conversationId: "conv-w3c", conversations: actors, subagentsDir: undefined },
            { id: "sub-w3c", description: "port it" },
        );
        const wait = waitForWork(actors, "conv-w3c", { until: ["blocked", "finished"], timeoutMs: 5_000 });
        finish(build, "0", "built\n");
        expect(await wait).toMatchObject({ outcome: "finished", job: { id: "bsh-w3c", exitCode: 0 } });
    });

    it("with no target, a child moving first ends the wait, not the command still running", async () => {
        job("conv-w4", "tu-w4", "bsh-w4");
        openSpawnedChild(
            { conversationId: "conv-w4", conversations: actors, subagentsDir: undefined },
            { id: "sub-w4", description: "port it" },
        );
        const wait = waitForWork(actors, "conv-w4", { until: ["finished"], timeoutMs: 5_000 });
        settleSpawnedChild(actors, "sub-w4", { status: "completed", report: "ported" });
        expect(await wait).toMatchObject({ outcome: "finished", agent: { id: "sub-w4" } });
    });

    it("never parks on another conversation's command", async () => {
        job("conv-w5-other", "tu-w5", "bsh-w5");
        expect(await waitForWork(actors, "conv-w5", { target: "bsh-w5", until: ["finished"], timeoutMs: 5_000 })).toMatchObject({
            outcome: "unknown-target",
        });
    });

    // A runtime reads steered words only between tool calls, so a wait parked for half an hour would sit on the owner's
    // message, a watch that fired or a land for that long.
    it("words said into the waiting turn hand it back with outcome `message`, leaving the child it waited on unreported", async () => {
        const unregister = actors.registerTurn("conv-w7", { abort: () => {}, steering: new SteeringQueue() });
        openSpawnedChild(
            { conversationId: "conv-w7", conversations: actors, subagentsDir: undefined },
            { id: "sub-w7", description: "port it" },
        );
        try {
            const wait = waitForWork(actors, "conv-w7", { until: ["finished"], timeoutMs: 10_000 });
            expect(actors.steer("conv-w7", "Stop after this phase, I need to review it.")).toBe(true);
            expect(await wait).toEqual({ outcome: "message" });
            settleSpawnedChild(actors, "sub-w7", { status: "completed", report: "ported" });
            expect(await waitForWork(actors, "conv-w7", { until: ["finished"], timeoutMs: 5_000 })).toMatchObject({ outcome: "finished", agent: { id: "sub-w7" } });
        } finally {
            unregister();
        }
    });

    // 2026-11-17, the shinobi-society audit: `wait all` came back `message` with `agents: []`, which read as nothing waited on.
    it("a wait on all that words hand back still names the children it waited on, as they stand", async () => {
        const unregister = actors.registerTurn("conv-w7b", { abort: () => {}, steering: new SteeringQueue() });
        openSpawnedChild({ conversationId: "conv-w7b", conversations: actors, subagentsDir: undefined }, { id: "sub-w7b", description: "port it" });
        try {
            const wait = waitForChildren(actors, "conv-w7b", { timeoutMs: 10_000 });
            expect(actors.steer("conv-w7b", "How far along is it?")).toBe(true);
            const answered = await wait;
            expect(answered.outcome).toBe("message");
            expect(answered.agents.map((agent) => [agent.id, agent.status])).toEqual([["sub-w7b", "running"]]);
        } finally {
            unregister();
        }
    });

    it("words said into another conversation's turn leave the wait parked", async () => {
        const unregister = actors.registerTurn("conv-w8-other", { abort: () => {}, steering: new SteeringQueue() });
        openSpawnedChild(
            { conversationId: "conv-w8", conversations: actors, subagentsDir: undefined },
            { id: "sub-w8", description: "port it" },
        );
        try {
            const wait = waitForWork(actors, "conv-w8", { until: ["finished"], timeoutMs: 2_500 });
            expect(actors.steer("conv-w8-other", "Not for you.")).toBe(true);
            expect(await wait).toMatchObject({ outcome: "timeout" });
        } finally {
            unregister();
        }
    });

    it("the turn's abort settles a wait on a command", async () => {
        job("conv-w6", "tu-w6", "bsh-w6");
        const controller = new AbortController();
        const wait = waitForWork(actors, "conv-w6", { target: "bsh-w6", until: ["finished"], timeoutMs: 5_000, signal: controller.signal });
        controller.abort();
        expect(await wait).toMatchObject({ outcome: "aborted" });
    });
});

describe("a child's ending reaches its parent once", () => {
    const opened = (conversationId: string, id: string): void =>
        openSpawnedChild(
            { conversationId, conversations: actors, subagentsDir: undefined },
            { id, description: "port it" },
        );

    // The parent was busy with a turn that takes no words, so the report waited in its queue; a wait that hands the same
    // ending over takes the queued copy back out.
    it("a wait that hands over an ending takes the copy of its report still queued for the parent back out", async () => {
        opened("conv-q1", "sub-q1");
        await actors.send("conv-q1", {
            kind: "queue-joined",
            item: { id: "child-report-1", voice: "sandbox", queuedAt: 1, turn: { conversationId: "conv-q1", prompt: "Report from a subagent", messageId: "child-report-1" } },
        }).settled;
        noteQueuedReport(actors, "sub-q1", { parent: "conv-q1", messageId: "child-report-1" });
        settleSpawnedChild(actors, "sub-q1", { status: "completed", report: "ported" });
        expect(await waitForWork(actors, "conv-q1", { until: ["finished"], timeoutMs: 5_000 })).toMatchObject({ outcome: "finished", agent: { id: "sub-q1" } });
        expect(actors.queued("conv-q1").items.map((item) => item.id)).toEqual([]);
    });

    // The turn's own ending can reach the parent as a report a moment before the child's row settles: the row then
    // settles as handed over, and a wait on "any" does not hand it over a second time.
    it("a report delivered before the row settles files its ending as handed over when it does", async () => {
        opened("conv-q2", "sub-q2");
        subagentEndingReporter(actors, "sub-q2")();
        settleSpawnedChild(actors, "sub-q2", { status: "failed", report: "", error: "boom" });
        expect(await waitForWork(actors, "conv-q2", { until: ["finished"], timeoutMs: 20 })).toMatchObject({ outcome: "unknown-target" });
    });

    it("a report about a turn a follow-up has since replaced leaves the follow-up's ending to be told", async () => {
        opened("conv-q3", "sub-q3");
        const reported = subagentEndingReporter(actors, "sub-q3");
        settleSpawnedChild(actors, "sub-q3", { status: "completed", report: "first" });
        // The follow-up reopens the row before the first turn's report finished its delivery.
        openSpawnedChild(
            { conversationId: "conv-q3", conversations: actors, subagentsDir: undefined },
            { id: "sub-q3", description: "port it", again: true },
        );
        reported();
        settleSpawnedChild(actors, "sub-q3", { status: "completed", report: "second" });
        expect(await waitForWork(actors, "conv-q3", { until: ["finished"], timeoutMs: 5_000 })).toMatchObject({
            outcome: "finished",
            agent: { id: "sub-q3", summary: "second" },
        });
    });

    it("a paused child is a move a wait hands over, never an ending: a wait for `finished` alone keeps parking", async () => {
        opened("conv-q4", "sub-q4");
        noteSpawnedChild(actors, "sub-q4", { status: "paused", summary: "Paused, not finished.", error: "out of usage" });
        expect(await waitForWork(actors, "conv-q4", { until: ["finished"], timeoutMs: 20 })).toMatchObject({ outcome: "timeout" });
        expect(await waitForWork(actors, "conv-q4", { until: ["blocked", "finished"], timeoutMs: 5_000 })).toMatchObject({
            outcome: "blocked",
            agent: { id: "sub-q4", status: "paused", error: "out of usage" },
        });
    });
});

describe("what a wait answers with", () => {
    const agent = { id: "sub-a", kind: "spawned", conversationId: "conv-a", startedAt: 1, activityAt: 2, summary: "Head of it" } as const;
    const lookups = (report: string | undefined, landing?: string) => ({ pendingQuestion: () => undefined, report: () => report, landing: () => landing });

    it("hands an ended child's whole report over where its row's summary cut it", () => {
        expect(workWaitAnswer({ outcome: "finished", agent: { ...agent, status: "completed" } }, lookups("Head of it, and the whole rest of it."))).toEqual({
            outcome: "finished",
            agent: { ...agent, status: "completed" },
            report: "Head of it, and the whole rest of it.",
        });
    });

    // Where its work went rides beside the report, once the child has ended: in the waiter's checkout, or held off it.
    it("hands an ended child's landing over, and none for one still working", () => {
        const landing = "Its changes (1 file) are in your checkout now.";
        expect(workWaitAnswer({ outcome: "finished", agent: { ...agent, status: "completed" } }, lookups("Head of it", landing))).toEqual({
            outcome: "finished",
            agent: { ...agent, status: "completed" },
            landing,
        });
        expect(workWaitAnswer({ outcome: "timeout", agent: { ...agent, status: "running" } }, lookups("Head of it", landing))).toEqual({
            outcome: "timeout",
            agent: { ...agent, status: "running" },
        });
    });

    it("adds nothing where the summary already is the whole report, or the child has not ended", () => {
        expect(workWaitAnswer({ outcome: "finished", agent: { ...agent, status: "completed" } }, lookups("Head of it"))).toEqual({
            outcome: "finished",
            agent: { ...agent, status: "completed" },
        });
        expect(workWaitAnswer({ outcome: "timeout", agent: { ...agent, status: "running" } }, lookups("Head of it, and more."))).toEqual({
            outcome: "timeout",
            agent: { ...agent, status: "running" },
        });
    });

    it("names the commands still running when no child is left, and says why it did not wait on them", () => {
        const said = workWaitAnswer({ outcome: "unknown-target", running: [{ id: "bsh-1", command: "pnpm dev" }] }, lookups(undefined));
        expect(said).toMatchObject({ outcome: "unknown-target", running: [{ id: "bsh-1", command: "pnpm dev" }] });
        expect(said["note"]).toContain("only while a child runs");
        expect(workWaitAnswer({ outcome: "unknown-target", running: [] }, lookups(undefined))).toEqual({ outcome: "unknown-target" });
    });
});

// 2026-11-19, the shinobi-society audit: children built "until this line" waits by hand (`tail -f log | grep -m1 "done
// in|FAILED"`) and read their logs with tail and cat between waits, 164 times.
describe("a wait on a command for a line of its output", () => {
    const BOTH = ["blocked", "finished"] as const;
    const print = (target: BackgroundJob, text: string): void => appendFileSync(join(target.dir, "out"), text);

    it("returns at the first line that matches, with the lines around it, while the command runs on", async () => {
        const build = job("conv-p1", "tu-p1", "bsh-p1");
        print(build, "Compiling a\n");
        const wait = waitForWork(actors, "conv-p1", { target: "bsh-p1", until: BOTH, timeoutMs: 5_000, pattern: /Finished|error/u });
        print(build, "Compiling b\n    Finished dev in 3.1s\n     Running target/debug/app\n");
        const answered = await wait;
        expect(answered).toMatchObject({ outcome: "matched", job: { id: "bsh-p1", running: true } });
        expect(workWaitAnswer(answered, { pendingQuestion: () => undefined, report: () => undefined, landing: () => undefined })["match"]).toEqual({
            line: "    Finished dev in 3.1s",
            lineNumber: 3,
            context: "  1: Compiling a\n  2: Compiling b\n> 3:     Finished dev in 3.1s\n  4:      Running target/debug/app",
        });
    });

    it("counts a line printed before the first wait, and after a match reads on to the next one", async () => {
        const server = job("conv-p2", "tu-p2", "bsh-p2");
        print(server, "ready on :3000\nreloaded\nready on :3000\n");
        const wait = (): ReturnType<typeof waitForWork> => waitForWork(actors, "conv-p2", { target: "bsh-p2", until: BOTH, timeoutMs: 300, pattern: /^ready/u });
        expect((await wait()).match?.line.number).toBe(1);
        expect((await wait()).match?.line.number).toBe(3);
        expect(await wait()).toMatchObject({ outcome: "timeout" });
    });

    it("still finds a line a timeout's progress read past without showing it", async () => {
        const server = job("conv-p4", "tu-p4", "bsh-p4");
        print(server, `listening on :3000\n${"GET / 200\n".repeat(10)}`);
        const timedOut = await waitForWork(actors, "conv-p4", { target: "bsh-p4", until: ["finished"], timeoutMs: 20 });
        expect(timedOut.progress?.[0]).not.toContain("listening");
        expect(await waitForWork(actors, "conv-p4", { target: "bsh-p4", until: BOTH, timeoutMs: 300, pattern: /^listening/u })).toMatchObject({
            outcome: "matched",
            match: { line: { number: 1 } },
        });
    });

    it("ends when the command exits, with the match its last output made", async () => {
        const test = job("conv-p3", "tu-p3", "bsh-p3");
        const wait = waitForWork(actors, "conv-p3", { target: "bsh-p3", until: BOTH, timeoutMs: 5_000, pattern: /(\d+) failed/u });
        finish(test, "1", "12 passed, 2 failed");
        expect(await wait).toMatchObject({ outcome: "finished", job: { exitCode: 1 }, match: { line: { text: "12 passed, 2 failed" } } });
    });
});

// 2026-11-19, the shinobi-society audit: parents hit the 1800 s cap 66 times and read their children with `agents show`
// between waits; a timeout now says what moved.
describe("what a wait that ran out says", () => {
    const opened = (conversationId: string, id: string): void =>
        openSpawnedChild({ conversationId, conversations: actors, subagentsDir: undefined }, { id, description: "port the parser" });

    it("for a command: its new lines and bytes since the last look, and its last lines, in place of its whole tail", async () => {
        const build = job("conv-t1", "tu-t1", "bsh-t1");
        writeFileSync(join(build.dir, "out"), "step 1\nstep 2\n");
        const first = await waitForWork(actors, "conv-t1", { target: "bsh-t1", until: ["finished"], timeoutMs: 20 });
        expect(first.progress?.[0]).toContain("2 new lines (14 B) so far");
        expect(first.progress?.[0]).toContain("\n  step 2");
        appendFileSync(join(build.dir, "out"), "step 3\n");
        const second = await waitForWork(actors, "conv-t1", { target: "bsh-t1", until: ["finished"], timeoutMs: 20 });
        expect(second.progress?.[0]).toContain("1 new line (7 B) since your last look");
        expect(second.progress?.[0]).not.toContain("step 2");
        const said = workWaitAnswer(second, { pendingQuestion: () => undefined, report: () => undefined, landing: () => undefined });
        expect(said["job"]).not.toHaveProperty("outputTail");
    });

    it("for a child: its tool calls since the last look, its last tool and the files it changed", async () => {
        opened("conv-t2", "sub-t2");
        noteSpawnedChild(actors, "sub-t2", { toolUses: 5, lastTool: "Edit" });
        noteChildWork(actors, { kind: "tool_call", id: "call-t2", name: "Edit", category: "edit", status: "completed", locations: [{ path: "src/parser.ts" }] }, "sub-t2");
        const first = await waitForWork(actors, "conv-t2", { target: "sub-t2", until: ["finished"], timeoutMs: 20 });
        expect(first.progress?.[0]).toMatch(/^child sub-t2 \("port the parser"\): running \d+s · 5 tool calls, last Edit · 1 file changed \(src\/parser\.ts\)$/u);
        noteSpawnedChild(actors, "sub-t2", { toolUses: 9, lastTool: "Bash" });
        const second = await waitForWork(actors, "conv-t2", { target: "sub-t2", until: ["finished"], timeoutMs: 20 });
        expect(second.progress?.[0]).toContain("9 tool calls (4 since your last look), last Bash");
    });

    // 2026-12-08: a child whose runner dropped off read "running 1h · 0 tool calls", its runner's loss said nowhere here.
    it("for a child whose runner dropped off: how long it has been out of reach and when its turn gives up on it", async () => {
        opened("conv-t4", "sub-t4");
        noteRunnerLink(actors, "sub-t4", { runner: "omen", lostAt: Date.now() - 14 * 60_000, givesUpAt: Date.UTC(2026, 11, 8, 15, 2) });
        const lost = await waitForWork(actors, "conv-t4", { target: "sub-t4", until: ["finished"], timeoutMs: 20 });
        expect(lost.progress?.[0]).toContain("running 0s · runner omen unreachable 14m; its turn gives up on it at 15:02 UTC unless it reconnects · 0 tool calls");
        noteRunnerLink(actors, "sub-t4", undefined);
        const back = await waitForWork(actors, "conv-t4", { target: "sub-t4", until: ["finished"], timeoutMs: 20 });
        expect(back.progress?.[0]).not.toContain("unreachable");
    });

    it("for a child held for room: what holds it, read off its row", async () => {
        opened("conv-t3", "sub-t3");
        noteSpawnedChild(actors, "sub-t3", { status: "pending", summary: "Waiting for memory: 1.2 GiB free, it needs 4 GiB." });
        const answered = await waitForWork(actors, "conv-t3", { until: ["blocked", "finished"], timeoutMs: 20 });
        expect(answered.progress).toEqual([expect.stringContaining("pending 0s · held: Waiting for memory: 1.2 GiB free, it needs 4 GiB.")]);
    });
});

// 2026-11-19, the shinobi-society audit: `wait` handed a parent the same `blocked` four times in 0 s while the child ran.
describe("a move a named wait already handed over", () => {
    const opened = (conversationId: string, id: string): void =>
        openSpawnedChild({ conversationId, conversations: actors, subagentsDir: undefined }, { id, description: "port it" });
    const BOTH = ["blocked", "finished"] as const;
    // Whether the wait is still parked a moment later, or has answered.
    const parked = async (wait: Promise<unknown>): Promise<boolean> =>
        Promise.race([wait.then(() => false), new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 100))]);

    it("a question it handed over is not handed back while the answer lands; the child's next move is", async () => {
        opened("conv-s1", "sub-s1");
        noteSpawnedChild(actors, "sub-s1", { status: "blocked", summary: "Which database?" });
        expect(await waitForWork(actors, "conv-s1", { target: "sub-s1", until: BOTH, timeoutMs: 5_000 })).toMatchObject({ outcome: "blocked" });
        // The parent answered; the child's runtime has not said so yet, so its row still reads blocked.
        const again = waitForWork(actors, "conv-s1", { target: "sub-s1", until: BOTH, timeoutMs: 5_000 });
        expect(await parked(again)).toBe(true);
        noteSpawnedChild(actors, "sub-s1", { status: "running" });
        settleSpawnedChild(actors, "sub-s1", { status: "completed", report: "used postgres" });
        expect(await again).toMatchObject({ outcome: "finished", agent: { id: "sub-s1", status: "completed" } });
    });

    it("a pause it handed over parks the next wait instead of answering paused at once", async () => {
        opened("conv-s2", "sub-s2");
        noteSpawnedChild(actors, "sub-s2", { status: "paused", summary: "Paused, not finished.", error: "out of usage until 14:00" });
        expect(await waitForWork(actors, "conv-s2", { target: "sub-s2", until: BOTH, timeoutMs: 5_000 })).toMatchObject({ outcome: "blocked", agent: { status: "paused" } });
        expect(await waitForWork(actors, "conv-s2", { target: "sub-s2", until: BOTH, timeoutMs: 50 })).toMatchObject({ outcome: "timeout" });
    });

    it("a second question, after the first was answered, is handed over too", async () => {
        opened("conv-s3", "sub-s3");
        noteSpawnedChild(actors, "sub-s3", { status: "blocked", summary: "First?" });
        expect(await waitForWork(actors, "conv-s3", { target: "sub-s3", until: BOTH, timeoutMs: 5_000 })).toMatchObject({ outcome: "blocked" });
        noteSpawnedChild(actors, "sub-s3", { status: "running" });
        noteSpawnedChild(actors, "sub-s3", { status: "blocked", summary: "Second?" });
        expect(await waitForWork(actors, "conv-s3", { target: "sub-s3", until: BOTH, timeoutMs: 5_000 })).toMatchObject({
            outcome: "blocked",
            agent: { summary: "Second?" },
        });
    });

    it("an ending answers a named wait however often it is asked", async () => {
        opened("conv-s4", "sub-s4");
        settleSpawnedChild(actors, "sub-s4", { status: "completed", report: "done" });
        expect(await waitForWork(actors, "conv-s4", { target: "sub-s4", until: BOTH, timeoutMs: 5_000 })).toMatchObject({ outcome: "finished" });
        expect(await waitForWork(actors, "conv-s4", { target: "sub-s4", until: BOTH, timeoutMs: 5_000 })).toMatchObject({ outcome: "finished" });
    });
});
