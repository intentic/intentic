import { mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import { type Loop, LOOP_DIR } from "@intentic/sandbox-contract/schemas/loops";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { turnRunOf } from "../conversations/actor/conversation-holdings.js";
import type { Services } from "../composition.js";
import { fileLoopsStore } from "./loops-store.js";
import { loopRunning, resumeLoops, runLoop, stopLoop } from "./loop-runner.js";
import { restartResume } from "../agent/run/turn/recovery/restart-resume-policy.js";
import { drivenBy } from "../seams/turn-starter.testing.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import { unpinnedRouting } from "../agent/run/turn/turn-routing.testing.js";
import type { TurnStarter } from "../seams/turn-starter.js";
import { createDomainEvents } from "../seams/domain-events.js";

// Tests every way the loop stops. Tree is a git-less temp dir, so treeDigest always returns the same empty digest: the
// stall detector is live by default unless a test writes into a repo.

const fakeServices = (root: string): Services => {
    const fleet = memoryFleet();
    return unstubbed<Services>("services", {
        // A loop's turn names its run role, so the door looks for the model that role pins; none does here.
        ...unpinnedRouting(),
        loops: fileLoopsStore(join(root, "loops.json")),
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        // Real actors, since the runner stops a turn through them and publishes the loop's card to them; none is ever
        // registered here, so a conversation of a loop is not on record and its `continue` takes the session it reported.
        agents: fleet.agents,
        conversations: fleet.conversations,
        // Heard by nobody: what reacts to a settled run is composition's to subscribe.
        events: createDomainEvents(() => {}),
        agentWorktrees: unstubbed<Services["agentWorktrees"]>("agentWorktrees", { conversationDir: () => root }),
        transcripts: unstubbed<Services["transcripts"]>("transcripts", { append: async () => {} }),
        logger: unstubbed<Services["logger"]>("logger", { error: () => {}, warn: () => {}, info: () => {} }),
    });
};

// Turn that ends immediately, recording the prompt it was given; `events` lets a test add usage or an error.
const fakeTurn = (prompts: string[], events: AgentEvent[] = [{ kind: "done" }]): TurnStarter["stream"] =>
    async function* fake(input: AgentTurn) {
        prompts.push(input.prompt);
        yield* events;
    };

const baseLoop = (conversationId: string): Loop => ({
    conversationId,
    goal: "the suite passes",
    prompt: "fix the top failure",
    context: "fresh",
    output: { kind: "claim" },
    checks: [],
    maxIterations: 3,
    stallLimit: 99,
    isolated: false,
});

const tempRoot = (): string => mkdtempSync(join(tmpdir(), "loops-"));

test("a loop that never claims done runs to its iteration ceiling and settles `exhausted`", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    const prompts: string[] = [];
    const record = await services.loops.start(baseLoop("c1"), 1);
    await runLoop(drivenBy(services, fakeTurn(prompts)), record);

    expect(prompts).toHaveLength(3);
    const settled = await services.loops.get("c1");
    expect(settled?.state).toBe("exhausted");
    expect(settled?.iterations).toHaveLength(3);
    // The actor's card reading is what the fleet UI reads, so it must match the record's state too.
    expect(services.conversations.state("c1")?.loop).toMatchObject({ state: "exhausted", iteration: 3 });
    expect(loopRunning(services.conversations, "c1")).toBe(false);
});

test("a turn is told the goal and where its memory is, and nothing about being one of several", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    const prompts: string[] = [];
    const record = await services.loops.start({ ...baseLoop("c2"), maxIterations: 2 }, 1);
    await runLoop(drivenBy(services, fakeTurn(prompts)), record);

    expect(prompts).toHaveLength(2);
    for (const prompt of prompts) {
        expect(prompt).toContain("fix the top failure");
        expect(prompt).toContain("the suite passes");
        // Without progress.md a fresh session repeats the last one's dead end.
        expect(prompt).toContain("progress.md");
        expect(prompt).not.toContain("Iteration");
        expect(prompt).not.toContain("at most");
        // The path (`.intentic/records/artifacts/loops/…`) contains "loop", so the assertion targets prose, not the raw
        // string.
        expect(prompt).not.toContain("a loop");
        expect(prompt).not.toContain("this loop");
    }
});

// The common case for a workflow step: its goal defaults to the very request it was handed verbatim.
test("a goal the prompt already contains is not quoted back under it", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    const prompts: string[] = [];
    const same = { ...baseLoop("c2b"), maxIterations: 1, goal: "say hello", prompt: "say hello", context: "continue" as const };
    await runLoop(drivenBy(services, fakeTurn(prompts)), await services.loops.start(same, 1));

    expect(prompts[0]).not.toContain("Done when");
});

test("a written verdict of done stops the loop on that iteration", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    await mkdir(join(root, LOOP_DIR, "c3"), { recursive: true });
    // Extracts the iteration number from the verdict path in the prompt, the only place it appears.
    const turn: TurnStarter["stream"] = async function* claiming(input: AgentTurn) {
        const n = /iteration-(\d+)\.json/.exec(input.prompt)?.[1] ?? "1";
        await writeFile(join(root, LOOP_DIR, "c3", `iteration-${n}.json`), JSON.stringify({ done: n === "2", reason: `pass ${n}` }));
        yield { kind: "done" } as AgentEvent;
    };
    const record = await services.loops.start(baseLoop("c3"), 1);
    await runLoop(drivenBy(services, turn), record);

    const settled = await services.loops.get("c3");
    expect(settled?.state).toBe("done");
    expect(settled?.iterations).toHaveLength(2);
    expect(settled?.iterations.at(-1)).toMatchObject({ outcome: "done", detail: "pass 2" });
});

// 2026-11-19: a backlog worked through by hand in nine conversations, each ending "N groups remain" and the next one
// re-reading the backlog and the history to learn where things stood.
test("a backlog's count ends the loop at zero, and each round is told where the last one left it", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    await mkdir(join(root, LOOP_DIR, "c9"), { recursive: true });
    const prompts: string[] = [];
    const turn: TurnStarter["stream"] = async function* counting(input: AgentTurn) {
        prompts.push(input.prompt);
        const n = Number(/iteration-(\d+)\.json/.exec(input.prompt)?.[1] ?? "1");
        const remaining = 2 - n;
        await writeFile(join(root, LOOP_DIR, "c9", `iteration-${String(n)}.json`), JSON.stringify({ done: false, reason: `group ${String(n)} landed`, remaining }));
        const ended: AgentEvent = { kind: "done" };
        yield ended;
    };
    const record = await services.loops.start({ ...baseLoop("c9"), maxIterations: 5 }, 1);
    await runLoop(drivenBy(services, turn), record);

    const settled = await services.loops.get("c9");
    expect(settled?.state).toBe("done");
    expect(settled?.iterations.map((row) => row.remaining)).toEqual([1, 0]);
    expect(prompts[0]).not.toContain("Where the last round left it");
    expect(prompts[1]).toContain("> group 1 landed");
    expect(prompts[1]).toContain("It counted 1 still open.");
});

test("a missing output file reads as not-done rather than as done, the safe direction", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    const record = await services.loops.start({ ...baseLoop("c4"), maxIterations: 1 }, 1);
    await runLoop(drivenBy(services, fakeTurn([])), record);

    const settled = await services.loops.get("c4");
    expect(settled?.state).toBe("exhausted");
    expect(settled?.iterations[0]?.detail).toContain("No output file");
});

test("an output file that is not valid JSON is named as such, never as a file the iteration did not write", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    await mkdir(join(root, LOOP_DIR, "c5"), { recursive: true });
    const turn: TurnStarter["stream"] = async function* torn(input: AgentTurn) {
        const n = /iteration-(\d+)\.json/.exec(input.prompt)?.[1] ?? "1";
        await writeFile(join(root, LOOP_DIR, "c5", `iteration-${n}.json`), `{"done": true, "reason": "finished"`);
        yield { kind: "done" } as AgentEvent;
    };
    const record = await services.loops.start({ ...baseLoop("c5"), maxIterations: 1 }, 1);
    await runLoop(drivenBy(services, turn), record);

    const settled = await services.loops.get("c5");
    expect(settled?.state).toBe("exhausted");
    expect(settled?.iterations[0]?.detail).toContain("The output file iteration-1.json is not valid JSON");
});

test("consecutive iterations that change nothing trip the stall limit before the iteration ceiling", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    const prompts: string[] = [];
    const record = await services.loops.start({ ...baseLoop("c5"), maxIterations: 20, stallLimit: 2 }, 1);
    await runLoop(drivenBy(services, fakeTurn(prompts)), record);

    expect(prompts).toHaveLength(2);
    const settled = await services.loops.get("c5");
    expect(settled?.state).toBe("stalled");
    expect(settled?.iterations.every((entry) => !entry.changed)).toBe(true);
});

test("the spend ceiling ends the loop, and the iterations' own usage is what counts against it", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    const prompts: string[] = [];
    const spendy = fakeTurn(prompts, [{ kind: "usage", costUsd: 0.4 }, { kind: "done" }]);
    const record = await services.loops.start({ ...baseLoop("c6"), maxIterations: 20, stallLimit: 99, maxSpendUsd: 1 }, 1);
    await runLoop(drivenBy(services, spendy), record);

    // 3 iterations at $0.40 total $1.20, the first sum at or past the $1 ceiling; a 4th never starts.
    expect(prompts).toHaveLength(3);
    const settled = await services.loops.get("c6");
    expect(settled?.state).toBe("overspent");
    expect(settled?.detail).toContain("1.20");
});

test("a spend ceiling on a runtime that reports no cost stops the loop as unpriced rather than running to maxIterations", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    const prompts: string[] = [];
    // Codex/Cursor report tokens but no costUsd: usage frame carries no costUsd field.
    const unpriced = fakeTurn(prompts, [{ kind: "usage", inputTokens: 500, outputTokens: 200 }, { kind: "done" }]);
    const record = await services.loops.start({ ...baseLoop("c6b"), maxIterations: 20, stallLimit: 99, maxSpendUsd: 1 }, 1);
    const settlement = await runLoop(drivenBy(services, unpriced), record);

    // The first unpriced turn ends it: the loop cannot tell whether that turn already crossed the ceiling, and a second
    // could only spend more unseen.
    expect(prompts).toHaveLength(1);
    expect(settlement.state).toBe("unpriced");
    expect(settlement.detail).toBe(
        "This runtime reports no cost, so the $1.00 spend ceiling cannot be held. Use a runtime that reports cost, or remove the ceiling.",
    );
});

test("an errored turn is an iteration outcome, not the end of the loop", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    const prompts: string[] = [];
    const failing = fakeTurn(prompts, [{ kind: "error", message: "provider blipped" }, { kind: "done" }]);
    const record = await services.loops.start({ ...baseLoop("c7"), maxIterations: 2 }, 1);
    await runLoop(drivenBy(services, failing), record);

    expect(prompts).toHaveLength(2);
    const settled = await services.loops.get("c7");
    expect(settled?.state).toBe("exhausted");
    expect(settled?.iterations.every((entry) => entry.outcome === "error")).toBe(true);
});

// A turn the sandbox holds and sends again (a spent allowance at its reset, a stop on its ladder) is still the round's:
// the loop used to start the next one at once against the same wall, and end as stalled seconds later.
const stoppedTurn = (services: Services, conversationId: string, prompts: string[], then: TurnStarter["stream"]): TurnStarter["stream"] =>
    async function* stoppedOnce(input: AgentTurn, signal) {
        prompts.push(input.prompt);
        if (prompts.length > 1) {
            yield* then({ ...input, conversationId }, signal);
            return;
        }
        yield { kind: "usage", costUsd: 1 } as AgentEvent;
        services.conversations.send(conversationId, { kind: "turn-held", held: { input: { conversationId, prompt: input.prompt }, reason: "limit", ran: true } });
        yield { kind: "error", message: "out of usage", code: "rate_limit", autoResume: "scheduled" } as AgentEvent;
        yield { kind: "done" } as AgentEvent;
    };

const heldAndWaited = async (services: Services, conversationId: string): Promise<void> => {
    await waitFor(() => {
        expect(services.conversations.state(conversationId)?.resume.held).toBeDefined();
        expect(turnRunOf(services.conversations, conversationId)?.onRecord).toBe(true);
    }, SETTLES);
    // Long enough for a next round to have started, had the loop taken the stop for the round's end.
    await Bun.sleep(50);
};

test("a round whose turn stopped on a spent allowance lasts until that turn has gone again, and ends as it ends", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    const prompts: string[] = [];
    const again: TurnStarter["stream"] = async function* finished() {
        await mkdir(join(root, LOOP_DIR, "held"), { recursive: true });
        await writeFile(join(root, LOOP_DIR, "held", "iteration-1.json"), JSON.stringify({ done: true, reason: "green" }));
        yield { kind: "delta", text: "All green." } as AgentEvent;
        yield { kind: "usage", costUsd: 2 } as AgentEvent;
        yield { kind: "done" } as AgentEvent;
    };
    const driven = drivenBy(services, stoppedTurn(services, "held", prompts, again));
    const looping = runLoop(driven, await services.loops.start({ ...baseLoop("held"), stallLimit: 1 }, 1));
    await heldAndWaited(services, "held");
    expect(prompts).toHaveLength(1);

    expect(driven.turns.run({ conversationId: "held", prompt: "the same turn" })).not.toBe("busy");

    expect(await looping).toMatchObject({ state: "done", iterations: 1, report: "All green.", costUsd: 3 });
    expect(prompts).toEqual([expect.any(String), "the same turn"]);
});

test("stopping a loop that waits for its stopped turn ends it there, and the turn does not go again", async () => {
    const services = fakeServices(tempRoot());
    const prompts: string[] = [];
    const looping = runLoop(drivenBy(services, stoppedTurn(services, "halted", prompts, fakeTurn([]))), await services.loops.start(baseLoop("halted"), 1));
    await heldAndWaited(services, "halted");

    expect(stopLoop(services.conversations, "halted")).toBe(true);

    expect(await looping).toMatchObject({ state: "stopped", iterations: 1 });
    expect(services.conversations.state("halted")?.resume.held).toBeUndefined();
    expect(prompts).toHaveLength(1);
});

test("a held turn taken away ends the round as the failure it was, and the loop goes on", async () => {
    const services = fakeServices(tempRoot());
    const prompts: string[] = [];
    const looping = runLoop(
        drivenBy(services, stoppedTurn(services, "dropped", prompts, fakeTurn([]))),
        await services.loops.start({ ...baseLoop("dropped"), maxIterations: 2 }, 1),
    );
    await heldAndWaited(services, "dropped");
    jest.useFakeTimers();
    services.conversations.send("dropped", { kind: "resume-dropped" });
    jest.advanceTimersByTime(1_000);
    jest.advanceTimersByTime(4_000);
    jest.useRealTimers();

    expect(await looping).toMatchObject({ state: "exhausted", iterations: 2 });
    expect((await services.loops.get("dropped"))?.iterations.map((round) => [round.outcome, round.detail])).toEqual([
        ["error", "out of usage"],
        ["continue", expect.any(String)],
    ]);
});

// /agent/attach finds a conversation via its live entry in the turn-run registry; a turn not registered there is
// invisible to any browser watching it.
test("a loop's turn is attachable while it runs, exactly as a composer's is", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    let attachable = false;
    const watching: TurnStarter["stream"] = async function* watch(input: AgentTurn) {
        attachable = turnRunOf(services.conversations, input.conversationId ?? "") !== undefined;
        yield { kind: "done" } as AgentEvent;
    };
    await runLoop(
        drivenBy(services, watching),
        await services.loops.start({ ...baseLoop("c13"), output: { kind: "none" }, checks: [], maxIterations: 1 }, 1),
    );

    expect(attachable).toBe(true);
});

// With nothing to produce or check, a turn finishing cleanly is the entire completion condition; a refused turn cannot
// count as done.
test("a loop with nothing to verify ends on its turn's failure rather than calling it done", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    const prompts: string[] = [];
    const refusal = "Your organization has disabled Claude subscription access for Claude Code";
    const refused = fakeTurn(prompts, [{ kind: "error", message: refusal }, { kind: "done" }]);
    // Mirrors workflow-runner's loopForStep shape: no output, no checks, one round.
    const record = await services.loops.start({ ...baseLoop("c11"), output: { kind: "none" }, checks: [], maxIterations: 1 }, 1);
    const settlement = await runLoop(drivenBy(services, refused), record);

    expect(settlement.state).toBe("error");
    expect(settlement.detail).toBe(refusal);
    const settled = await services.loops.get("c11");
    expect(settled?.state).toBe("error");
    expect(settled?.iterations.at(0)?.outcome).toBe("error");
});

test("a loop with nothing to verify is still done the moment a turn finishes cleanly", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    const prompts: string[] = [];
    const record = await services.loops.start({ ...baseLoop("c12"), output: { kind: "none" }, checks: [], maxIterations: 1 }, 1);
    const settlement = await runLoop(drivenBy(services, fakeTurn(prompts)), record);

    expect(prompts).toHaveLength(1);
    expect(settlement.state).toBe("done");
});

test("a `continue` loop resumes the session its last iteration reported; a `fresh` one never does", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    const turns: AgentTurn[] = [];
    const sessioned: TurnStarter["stream"] = async function* withSession(input: AgentTurn) {
        turns.push(input);
        yield { kind: "session", sessionId: `s${turns.length}` } as AgentEvent;
        yield { kind: "done" } as AgentEvent;
    };
    await runLoop(drivenBy(services, sessioned), await services.loops.start({ ...baseLoop("c8"), context: "continue", maxIterations: 3 }, 1));
    expect(turns.map((turn) => turn.sessionId)).toEqual([undefined, "s1", "s2"]);

    turns.length = 0;
    await runLoop(drivenBy(services, sessioned), await services.loops.start({ ...baseLoop("c9"), context: "fresh", maxIterations: 3 }, 1));
    expect(turns.map((turn) => turn.sessionId)).toEqual([undefined, undefined, undefined]);
});

test("a second pump on one conversation is refused rather than raced", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    const record = await services.loops.start({ ...baseLoop("c10"), maxIterations: 1 }, 1);
    let seen = false;
    const slow: TurnStarter["stream"] = async function* watching() {
        seen = loopRunning(services.conversations, "c10");
        const prompts: string[] = [];
        await runLoop(drivenBy(services, fakeTurn(prompts)), record);
        expect(prompts).toHaveLength(0);
        yield { kind: "done" } as AgentEvent;
    };
    await runLoop(drivenBy(services, slow), record);
    expect(seen).toBe(true);
});

// A loop drives turns on its conversation between presses nobody makes; the conversation's dispose is its Stop, so a
// discard or a purge never leaves one starting turns on a conversation that is gone.
test("a loop whose conversation is disposed stops after the iteration in flight, and tells no card of it", async () => {
    const root = tempRoot();
    const services = fakeServices(root);
    const record = await services.loops.start({ ...baseLoop("c11"), maxIterations: 5 }, 1);
    const prompts: string[] = [];
    const disposing: TurnStarter["stream"] = async function* disposedMidTurn(input: AgentTurn) {
        prompts.push(input.prompt);
        await services.conversations.dispose(["c11"]);
        yield { kind: "done" } as AgentEvent;
    };

    const settled = await runLoop(drivenBy(services, disposing), record);

    expect(prompts).toHaveLength(1);
    expect(settled).toMatchObject({ state: "stopped", iterations: 1 });
    expect(loopRunning(services.conversations, "c11")).toBe(false);
    expect(services.conversations.state("c11")?.loop).toBeUndefined();
    // Nothing at all: not the loop's, and not a bare actor from the turn's transcript tail filing its steer anchors after
    // the dispose, which a conversation with no actor skips (turn-transcript.ts).
    expect(services.conversations.traces("c11")).toEqual([]);
});

// Loops used to restart on every boot whatever autoResumeOnRestart said, and through a restart storm the boot history
// forbids resuming in. Under either, a stranded loop now settles stopped, saying why, with no resume spent on it.
test.each([
    ["autoResumeOnRestart is off", { ownerAsked: false, storm: false, autoResumeOnRestart: false }, "resuming after a restart is off"],
    ["a restart storm", { ownerAsked: true, storm: true, autoResumeOnRestart: true }, "restart storm"],
])("with %s, a loop the daemon died under settles stopped and runs no turn", async (_name, facts, said) => {
    const services = fakeServices(tempRoot());
    const prompts: string[] = [];
    await services.loops.start(baseLoop("cut"), 1);

    expect(await resumeLoops(drivenBy(services, fakeTurn(prompts)), restartResume(facts))).toEqual([]);

    const record = await services.loops.get("cut");
    expect(record?.state).toBe("stopped");
    expect(record?.detail).toContain(said);
    expect(record?.resumed).toBe(0);
    expect(prompts).toEqual([]);
});

test("a boot that resumes picks the stranded loop back up and counts the resume", async () => {
    const services = fakeServices(tempRoot());
    const prompts: string[] = [];
    await services.loops.start(baseLoop("cut"), 1);

    expect(await resumeLoops(drivenBy(services, fakeTurn(prompts)), restartResume({ ownerAsked: false, storm: false, autoResumeOnRestart: true }))).toEqual(["cut"]);
    await waitFor(async () => expect((await services.loops.get("cut"))?.state).not.toBe("running"), SETTLES);
    expect((await services.loops.get("cut"))?.resumed).toBe(1);
    expect(prompts.length).toBeGreaterThan(0);
});

// A restart drops everything in memory; only loops.json survives. A second set of services over the same root is the
// daemon that boots after it.
const recordedRound = (n: number, changed: boolean, costUsd: number) => ({ n, at: n, outcome: "continue" as const, changed, costUsd });

const stagedBeforeDeath = async (root: string, loop: Loop, rounds: readonly ReturnType<typeof recordedRound>[]): Promise<void> => {
    const before = fakeServices(root);
    await before.loops.start(loop, 1);
    for (const round of rounds) {
        await before.loops.recordIteration(loop.conversationId, round);
    }
};

// Turn that reports what it cost and whether the turn journal holds it: a loop's round goes through the unjournalled
// door, so turn-resume never re-runs it beside the loop's own next round.
const watchedTurn = (services: Services, prompts: string[], journalled: (boolean | undefined)[], costUsd: number): TurnStarter["stream"] =>
    async function* turn(input: AgentTurn) {
        prompts.push(input.prompt);
        journalled.push(turnRunOf(services.conversations, input.conversationId ?? "")?.journalled);
        const events: AgentEvent[] = [{ kind: "usage", costUsd }, { kind: "done" }];
        yield* events;
    };

const resumeAll = restartResume({ ownerAsked: false, storm: false, autoResumeOnRestart: true });

test("a resumed loop carries its stall streak on: two idle rounds behind a limit of 3 leave it one more", async () => {
    const root = tempRoot();
    await stagedBeforeDeath(root, { ...baseLoop("cut"), maxIterations: 20, stallLimit: 3 }, [
        recordedRound(1, true, 0.25),
        recordedRound(2, false, 0.25),
        recordedRound(3, false, 0.25),
    ]);
    const services = fakeServices(root);
    const prompts: string[] = [];
    const journalled: (boolean | undefined)[] = [];

    expect(await resumeLoops(drivenBy(services, watchedTurn(services, prompts, journalled, 0.25)), resumeAll)).toEqual(["cut"]);
    await waitFor(async () => expect((await services.loops.get("cut"))?.state).not.toBe("running"), SETTLES);

    const settled = await services.loops.get("cut");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("iteration-4.json");
    expect(journalled).toEqual([false]);
    expect(settled?.state).toBe("stalled");
    expect(settled?.detail).toContain("3 iterations in a row");
    expect(settled?.iterations.map((entry) => entry.n)).toEqual([1, 2, 3, 4]);
});

test("a loop that died already past its stall limit settles stalled on resume and runs no round", async () => {
    const root = tempRoot();
    await stagedBeforeDeath(root, { ...baseLoop("cut"), maxIterations: 20, stallLimit: 2 }, [recordedRound(1, false, 0), recordedRound(2, false, 0)]);
    const services = fakeServices(root);
    const prompts: string[] = [];

    await resumeLoops(drivenBy(services, watchedTurn(services, prompts, [], 0)), resumeAll);
    await waitFor(async () => expect((await services.loops.get("cut"))?.state).toBe("stalled"), SETTLES);

    expect(prompts).toEqual([]);
    expect((await services.loops.get("cut"))?.iterations).toHaveLength(2);
});

test("a resumed loop counts what its recorded rounds spent against its ceiling", async () => {
    const root = tempRoot();
    await stagedBeforeDeath(root, { ...baseLoop("cut"), maxIterations: 20, stallLimit: 99, maxSpendUsd: 1 }, [
        recordedRound(1, true, 0.5),
        recordedRound(2, true, 0.4),
    ]);
    const services = fakeServices(root);
    const prompts: string[] = [];

    await resumeLoops(drivenBy(services, watchedTurn(services, prompts, [], 0.25)), resumeAll);
    await waitFor(async () => expect((await services.loops.get("cut"))?.state).not.toBe("running"), SETTLES);

    // $0.90 behind it, one $0.25 round reaches $1.15: past the $1 ceiling, so a second round never starts.
    const settled = await services.loops.get("cut");
    expect(prompts).toHaveLength(1);
    expect(settled?.state).toBe("overspent");
    expect(settled?.detail).toContain("1.15");
    expect(settled?.iterations.map((entry) => entry.n)).toEqual([1, 2, 3]);
});
