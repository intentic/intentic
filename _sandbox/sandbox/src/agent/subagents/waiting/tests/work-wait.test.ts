import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SteeringQueue } from "../../../checkpoints/agent-steering.js";
import { type BackgroundJob, noteJobShell } from "../../../tools/jobs/background-jobs.js";
import { openJobNow } from "../../../tools/jobs/background-jobs.testing.js";
import { noteLinkedStanding, noteSpawnedChild, openLinkedChild, openSpawnedChild, resetSubagents, settleSpawnedChild, subagentEndingReporter } from "../../subagents.js";
import { noteQueuedReport } from "../queued-reports.js";
import { HEARD_GRACE_MS, waitForChildren, waitForWork, workWaitAnswer } from "../work-wait.js";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";

const actors = memoryFleet().conversations;
const BOTH = ["blocked", "finished"] as const;
const FINISHED = ["finished"] as const;

const dirs: string[] = [];
beforeEach(() => resetSubagents(actors));
afterEach(() => {
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

const job = (conversationId: string, shellId: string): BackgroundJob => {
    const toolUseId = `tu-${shellId}`;
    const opened = openJobNow({ conversationId, profile: {}, conversations: actors }, { command: "pnpm build", session: `agent-${conversationId}`, toolUseId });
    if (opened === undefined) {
        throw new Error("the job dir could not be minted");
    }
    dirs.push(opened.dir);
    noteJobShell(actors, toolUseId, shellId);
    return opened;
};
const print = (target: BackgroundJob, text: string): void => appendFileSync(join(target.dir, "out"), text);
const finish = (target: BackgroundJob, code: string, output: string): void => {
    print(target, output);
    writeFileSync(join(target.dir, "status"), `${code}\n`);
};
const child = (conversationId: string, id: string, again?: true): void =>
    openSpawnedChild({ conversationId, conversations: actors, subagentsDir: undefined }, { id, description: "port it", ...(again === undefined ? {} : { again }) });
const wait = (conversationId: string, options: Partial<Parameters<typeof waitForWork>[2]> = {}): ReturnType<typeof waitForWork> =>
    waitForWork(actors, conversationId, { until: BOTH, timeoutMs: 5_000, ...options });

describe("waitForWork", () => {
    afterEach(() => jest.useRealTimers());

    it("parks on a background command named by the id its Bash call returned, and answers with how it ended", async () => {
        const build = job("conv-w1", "bsh-w1");
        const waited = wait("conv-w1", { target: "bsh-w1" });
        finish(build, "1", "error TS2345\n");
        expect(await waited).toMatchObject({ outcome: "finished", job: { id: "bsh-w1", exitCode: 1, running: false, outputTail: "error TS2345\n" } });
        // Another conversation's command is nobody's to wait on.
        expect(await wait("conv-other", { target: "bsh-w1" })).toMatchObject({ outcome: "unknown-target" });
    });

    // A server left running never ends by itself: a wait on "any" once every child had ended sat out its whole timeout.
    it("with no target, a child that ended and was reported leaves nothing to park on, whatever still runs", async () => {
        job("conv-w2", "bsh-w2");
        child("conv-w2", "sub-w2");
        settleSpawnedChild(actors, "sub-w2", { status: "completed", report: "ported" });
        expect(await wait("conv-w2")).toMatchObject({ outcome: "finished", agent: { id: "sub-w2" } });
        expect(await wait("conv-w2")).toMatchObject({ outcome: "unknown-target", running: [{ id: "bsh-w2" }] });
    });

    it("with no target, a command finishing while a child still runs ends the wait", async () => {
        const build = job("conv-w3", "bsh-w3");
        child("conv-w3", "sub-w3");
        const waited = wait("conv-w3");
        finish(build, "0", "built\n");
        expect(await waited).toMatchObject({ outcome: "finished", job: { id: "bsh-w3", exitCode: 0 } });
    });

    // A runtime reads steered words only between tool calls, so a wait parked for half an hour would sit on the owner's
    // message, a watch that fired or a land for that long.
    it("words said into the waiting turn hand it back with outcome `message`, leaving the child it waited on unreported", async () => {
        jest.useFakeTimers();
        actors.registerTurn("conv-w4", { abort: () => {}, steering: new SteeringQueue() });
        child("conv-w4", "sub-w4");
        const waited = wait("conv-w4");
        expect(actors.steer("conv-w4", "Stop after this phase, I need to review it.")).toBe(true);
        jest.advanceTimersByTime(HEARD_GRACE_MS);
        expect(await waited).toEqual({ outcome: "message" });
        // 2026-11-17: `wait all` came back `message` with `agents: []`, which read as nothing waited on.
        const all = waitForChildren(actors, "conv-w4", { timeoutMs: 5_000 });
        expect(actors.steer("conv-w4", "How far along is it?")).toBe(true);
        jest.advanceTimersByTime(HEARD_GRACE_MS);
        expect(await all).toMatchObject({ outcome: "message", agents: [{ id: "sub-w4", status: "running" }] });
        settleSpawnedChild(actors, "sub-w4", { status: "completed", report: "ported" });
        expect(await wait("conv-w4")).toMatchObject({ outcome: "finished", agent: { id: "sub-w4" } });
    });
});

describe("a child's ending reaches its parent once", () => {
    // The parent was busy with a turn that takes no words, so the report waited in its queue; a wait that hands the same
    // ending over takes the queued copy back out.
    it("a wait that hands over an ending takes the copy of its report still queued for the parent back out", async () => {
        child("conv-q1", "sub-q1");
        await actors.send("conv-q1", {
            kind: "queue-joined",
            item: { id: "child-report-1", voice: "sandbox", queuedAt: 1, turn: { conversationId: "conv-q1", prompt: "Report from a subagent", messageId: "child-report-1" } },
        }).settled;
        noteQueuedReport(actors, "sub-q1", { parent: "conv-q1", messageId: "child-report-1" });
        settleSpawnedChild(actors, "sub-q1", { status: "completed", report: "ported" });
        expect(await wait("conv-q1")).toMatchObject({ outcome: "finished", agent: { id: "sub-q1" } });
        expect(actors.queued("conv-q1").items).toEqual([]);
    });

    // The turn's own ending can reach the parent as a report a moment before the child's row settles: the row then
    // settles as handed over, and a wait on "any" does not hand it over a second time.
    it("a report delivered before the row settles files its ending as handed over when it does", async () => {
        child("conv-q2", "sub-q2");
        subagentEndingReporter(actors, "sub-q2")();
        settleSpawnedChild(actors, "sub-q2", { status: "failed", report: "", error: "boom" });
        expect(await wait("conv-q2")).toMatchObject({ outcome: "unknown-target" });
    });

    it("a report about a turn a follow-up has since replaced leaves the follow-up's ending to be told", async () => {
        child("conv-q3", "sub-q3");
        const reported = subagentEndingReporter(actors, "sub-q3");
        settleSpawnedChild(actors, "sub-q3", { status: "completed", report: "first" });
        // The follow-up reopens the row before the first turn's report finished its delivery.
        child("conv-q3", "sub-q3", true);
        reported();
        settleSpawnedChild(actors, "sub-q3", { status: "completed", report: "second" });
        expect(await wait("conv-q3")).toMatchObject({ outcome: "finished", agent: { id: "sub-q3", summary: "second" } });
    });

    it("carries its whole report and where its work went once it has ended, and neither while it works", () => {
        const agent = { id: "sub-a", kind: "spawned", conversationId: "conv-a", startedAt: 1, activityAt: 2, summary: "Head of it" } as const;
        const lookups = { pendingQuestion: () => undefined, report: () => "Head of it, and the rest.", landing: () => "In your checkout." };
        expect(workWaitAnswer({ outcome: "finished", agent: { ...agent, status: "completed" } }, lookups)).toMatchObject({
            report: "Head of it, and the rest.",
            landing: "In your checkout.",
        });
        expect(workWaitAnswer({ outcome: "timeout", agent: { ...agent, status: "running" } }, lookups)).toEqual({ outcome: "timeout", agent: { ...agent, status: "running" } });
    });
});

// 2026-11-19, the shinobi-society audit: `wait` handed a parent the same `blocked` four times in 0 s while the child ran.
it("says of a task in another sandbox how many subagents it has at work there, not the tool calls nobody tells it", async () => {
    const linked = { link: "contact:shop", sandbox: "shop", conversationId: "link-shop" };
    openLinkedChild({ conversationId: "conv-far", conversations: actors, subagentsDir: undefined }, { id: "linked-1", description: "Add French", linked, status: "running" });
    noteLinkedStanding(actors, "linked-1", { ...linked, workers: { working: 2, started: 3 } });

    const { progress } = await wait("conv-far", { target: "linked-1", timeoutMs: 20 });

    expect(progress?.[0]).toContain('in the sandbox "shop", 2 of its 3 subagents at work');
    expect(progress?.[0]).not.toContain("tool call");
});

describe("a move a named wait already handed over", () => {
    it.each(["blocked", "paused"] as const)("parks the next wait while the child still reads %s, and its next move ends it", async (status) => {
        child("conv-s1", "sub-s1");
        noteSpawnedChild(actors, "sub-s1", { status, summary: "Which database?" });
        // Never an ending: a wait for `finished` alone keeps parking.
        expect(await wait("conv-s1", { target: "sub-s1", until: FINISHED, timeoutMs: 20 })).toMatchObject({ outcome: "timeout" });
        expect(await wait("conv-s1", { target: "sub-s1" })).toMatchObject({ outcome: "blocked", agent: { status } });
        // The parent answered; the child's runtime has not said so yet, so its row still reads as it did.
        expect(await wait("conv-s1", { target: "sub-s1", timeoutMs: 20 })).toMatchObject({ outcome: "timeout" });
        noteSpawnedChild(actors, "sub-s1", { status: "running" });
        noteSpawnedChild(actors, "sub-s1", { status: "blocked", summary: "Second?" });
        expect(await wait("conv-s1", { target: "sub-s1" })).toMatchObject({ outcome: "blocked", agent: { summary: "Second?" } });
        settleSpawnedChild(actors, "sub-s1", { status: "completed", report: "used postgres" });
        // An ending answers a named wait however often it is asked.
        const asked = [await wait("conv-s1", { target: "sub-s1" }), await wait("conv-s1", { target: "sub-s1" })];
        expect(asked).toMatchObject([{ outcome: "finished", agent: { status: "completed" } }, { outcome: "finished", agent: { status: "completed" } }]);
    });
});

// 2026-11-19, the shinobi-society audit: children built "until this line" waits by hand (`tail -f log | grep -m1 "done
// in|FAILED"`) and read their logs with tail and cat between waits, 164 times.
describe("a wait on a command for a line of its output", () => {
    it("ends at the first line that matches while the command runs on, and the next wait reads on from it", async () => {
        const server = job("conv-p1", "bsh-p1");
        print(server, "ready on :3000\n");
        const ready = (timeoutMs = 5_000): ReturnType<typeof waitForWork> => wait("conv-p1", { target: "bsh-p1", timeoutMs, pattern: /^ready/u });
        // One printed before the first wait counts.
        expect(await ready()).toMatchObject({ outcome: "matched", job: { running: true }, match: { line: { number: 1 } } });
        const next = ready();
        print(server, "reloaded\nready on :3000\n");
        expect(await next).toMatchObject({ outcome: "matched", match: { line: { number: 3 } } });
        expect(await ready(20)).toMatchObject({ outcome: "timeout" });
    });

    it("still finds a line a timeout's progress read past without showing it", async () => {
        print(job("conv-p2", "bsh-p2"), `listening on :3000\n${"GET / 200\n".repeat(10)}`);
        expect((await wait("conv-p2", { target: "bsh-p2", until: FINISHED, timeoutMs: 20 })).progress?.[0]).not.toContain("listening");
        expect(await wait("conv-p2", { target: "bsh-p2", pattern: /^listening/u })).toMatchObject({ outcome: "matched", match: { line: { number: 1 } } });
    });

    it("ends when the command exits, with the match its last output made", async () => {
        const test = job("conv-p3", "bsh-p3");
        const waited = wait("conv-p3", { target: "bsh-p3", pattern: /(\d+) failed/u });
        finish(test, "1", "12 passed, 2 failed");
        expect(await waited).toMatchObject({ outcome: "finished", job: { exitCode: 1 }, match: { line: { text: "12 passed, 2 failed" } } });
    });
});

test("a wait that ran out says what a command printed since the last look, in place of its whole tail", async () => {
    const build = job("conv-t1", "bsh-t1");
    const ranOut = (): ReturnType<typeof waitForWork> => wait("conv-t1", { target: "bsh-t1", timeoutMs: 20 });
    print(build, "step 1\nstep 2\n");
    expect((await ranOut()).progress?.[0]).toContain("step 2");
    print(build, "step 3\n");
    const second = await ranOut();
    expect(second.progress?.[0]).toContain("step 3");
    expect(second.progress?.[0]).not.toContain("step 2");
    expect(workWaitAnswer(second, { pendingQuestion: () => undefined, report: () => undefined, landing: () => undefined })["job"]).not.toHaveProperty("outputTail");
});
