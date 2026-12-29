import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { Loop, LoopIteration } from "@intentic/sandbox-contract/schemas/loops";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { restartResume } from "../agent/run/turn/recovery/restart-resume-policy.js";
import type { Services } from "../composition.js";
import { beginTurn } from "../conversations/actor/conversation-actors.testing.js";
import { turnRunOf } from "../conversations/actor/conversation-holdings.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import type { TurnStarter } from "../seams/turn-starter.js";
import { drivenBy } from "../seams/turn-starter.testing.js";
import { loopDaemon, saying, tempRoot, writing } from "./loop-daemon.testing.js";
import { loopRunning, resumeLoops, roundsMarked, runLoop, stopLoop } from "./loop-runner.js";

// Every way the loop ends. The tree holds no git, so each round counts as one that changed nothing.

const loopOn = (conversationId: string, over: Partial<Loop> = {}): Loop => ({
    conversationId,
    goal: "the suite passes",
    prompt: "fix the top failure",
    context: "fresh",
    output: { kind: "claim" },
    checks: [],
    maxIterations: 3,
    stallLimit: 99,
    isolated: false,
    ...over,
});

const ONE_TURN: Partial<Loop> = { output: { kind: "none" }, maxIterations: 1 };
const REFUSAL = "Your organization has disabled Claude subscription access for Claude Code";

test.each<[string, Partial<Loop>, AgentEvent[], { state: string; rounds: number; detail?: string; outcome?: string }]>([
    ["runs out of rounds when none says done", {}, [], { state: "exhausted", rounds: 3, outcome: "continue" }],
    ["stalls once enough rounds in a row changed nothing", { maxIterations: 20, stallLimit: 2 }, [], { state: "stalled", rounds: 2 }],
    // $0.40 a round: the third sum is the first at or past the $1 ceiling.
    ["ends at its spend ceiling", { maxIterations: 20, maxSpendUsd: 1 }, [{ kind: "usage", costUsd: 0.4 }], { state: "overspent", rounds: 3, detail: "1.20" }],
    // Codex and Cursor report tokens and no cost: a second round could only spend more unseen.
    ["cannot hold a ceiling on a runtime that reports no cost", { maxSpendUsd: 1 }, [{ kind: "usage", inputTokens: 500 }], { state: "unpriced", rounds: 1 }],
    ["counts a failed turn as a round, not the end", { maxIterations: 2 }, [{ kind: "error", message: "provider blipped" }], { state: "exhausted", rounds: 2, outcome: "error" }],
    ["with nothing to verify ends on its turn's failure, never as done", ONE_TURN, [{ kind: "error", message: REFUSAL }], { state: "error", rounds: 1, detail: REFUSAL }],
    ["with nothing to verify is done when its turn ends cleanly", ONE_TURN, [], { state: "done", rounds: 1, outcome: "done" }],
])("a loop %s", async (_name, over, events, ending) => {
    const services = loopDaemon(tempRoot());
    const turns: AgentTurn[] = [];
    const settlement = await runLoop(drivenBy(services, saying(turns, ...events)), await services.loops.start(loopOn("c1", over), 1));

    expect(turns).toHaveLength(ending.rounds);
    expect(settlement).toMatchObject({ state: ending.state, iterations: ending.rounds });
    expect(settlement.detail ?? "").toContain(ending.detail ?? "");
    const record = await services.loops.get("c1");
    expect(record).toMatchObject({ state: ending.state, iterations: turns.map(() => (ending.outcome === undefined ? {} : { outcome: ending.outcome })) });
    // The card the fleet reads says what the record does.
    expect(services.conversations.state("c1")?.loop).toMatchObject({ state: ending.state, iteration: ending.rounds });
    expect(loopRunning(services.conversations, "c1")).toBe(false);
});

test("a backlog's count ends the loop at zero, and each round is told where the last one left it", async () => {
    const root = tempRoot();
    const services = loopDaemon(root);
    const turns: AgentTurn[] = [];
    const counting = writing(root, ({ n }) => ({ done: false, reason: `group ${n} landed`, remaining: 2 - n }), turns);
    await runLoop(drivenBy(services, counting), await services.loops.start(loopOn("c2"), 1));

    const settled = await services.loops.get("c2");
    expect(settled).toMatchObject({ state: "done", iterations: [{ remaining: 1 }, { remaining: 0, outcome: "done", detail: "group 2 landed" }] });
    expect(turns[0]?.prompt).not.toContain("the last round");
    expect(turns[1]?.prompt).toContain("> group 1 landed");
    expect(turns[1]?.prompt).toContain("It counted 1 still open.");
});

test("an output file that is missing or cut short is not done, and the row says which", async () => {
    const root = tempRoot();
    const services = loopDaemon(root);
    const detailUnder = async (id: string, turn: TurnStarter["stream"]): Promise<string | undefined> => {
        await runLoop(drivenBy(services, turn), await services.loops.start(loopOn(id, { maxIterations: 1 }), 1));
        const settled = await services.loops.get(id);
        expect(settled?.state).toBe("exhausted");
        return settled?.iterations[0]?.detail;
    };
    expect(await detailUnder("missing", saying([]))).toContain("No output file");
    expect(await detailUnder("torn", writing(root, () => `{"done": true, "reason": "finished"`))).toContain("iteration-1.json is not valid JSON");
});

// A turn the sandbox holds and sends again (a spent allowance at its reset, a stop on its ladder) is still the round's:
// the loop used to start the next one at once against the same wall, and end as stalled seconds later.
const heldRound = async (over: Partial<Loop>, then: (root: string) => TurnStarter["stream"]) => {
    const root = tempRoot();
    const services = loopDaemon(root);
    const conversationId = "held";
    const prompts: string[] = [];
    const again = then(root);
    const driven = drivenBy(services, async function* stoppedOnce(input, signal) {
        prompts.push(input.prompt);
        if (prompts.length > 1) {
            yield* again(input, signal);
            return;
        }
        yield { kind: "usage", costUsd: 1 };
        services.conversations.send(conversationId, { kind: "turn-held", held: { input: { conversationId, prompt: input.prompt }, reason: "limit", ran: true } });
        yield { kind: "error", message: "out of usage", code: "rate_limit", autoResume: "scheduled" };
        yield { kind: "done" };
    });
    const looping = runLoop(driven, await services.loops.start(loopOn(conversationId, over), 1));
    await waitFor(() => {
        expect(services.conversations.state(conversationId)?.resume.held).not.toBeUndefined();
        expect(turnRunOf(services.conversations, conversationId)?.onRecord).toBe(true);
    }, SETTLES);
    return { services, driven, looping, prompts };
};

test("a round whose turn stopped on a spent allowance lasts until that turn has gone again, and ends as it ends", async () => {
    const { driven, looping, prompts } = await heldRound({ stallLimit: 1 }, (root) =>
        writing(root, () => ({ done: true, reason: "green" }), [], { kind: "delta", text: "All green." }, { kind: "usage", costUsd: 2 }),
    );
    expect(driven.turns.run({ conversationId: "held", prompt: "the same turn" })).not.toBe("busy");

    expect(await looping).toMatchObject({ state: "done", iterations: 1, report: "All green.", costUsd: 3 });
    expect(prompts).toEqual([expect.any(String), "the same turn"]);
});

test("stopping a loop that waits for its stopped turn ends it there, and the turn does not go again", async () => {
    const { services, looping, prompts } = await heldRound({}, () => saying([]));
    expect(stopLoop(services.conversations, "held")).toBe(true);

    expect(await looping).toMatchObject({ state: "stopped", iterations: 1 });
    expect(services.conversations.state("held")?.resume.held).toBeUndefined();
    expect(prompts).toHaveLength(1);
});

test("a held turn taken away ends the round as the failure it was, and the loop goes on", async () => {
    const { services, looping } = await heldRound({ maxIterations: 2 }, () => saying([]));
    jest.useFakeTimers();
    services.conversations.send("held", { kind: "resume-dropped" });
    jest.advanceTimersByTime(1_000);
    jest.advanceTimersByTime(4_000);
    jest.useRealTimers();

    expect(await looping).toMatchObject({ state: "exhausted", iterations: 2 });
    expect((await services.loops.get("held"))?.iterations).toMatchObject([{ outcome: "error", detail: "out of usage" }, { outcome: "continue" }]);
});

test("a `continue` loop resumes the session its last iteration reported; a `fresh` one never does", async () => {
    const services = loopDaemon(tempRoot());
    const sessionsOf = async (id: string, context: Loop["context"]): Promise<(string | undefined)[]> => {
        const turns: AgentTurn[] = [];
        const sessioned: TurnStarter["stream"] = async function* sessioned(input) {
            turns.push(input);
            yield { kind: "session", sessionId: `s${turns.length}` };
            yield { kind: "done" };
        };
        await runLoop(drivenBy(services, sessioned), await services.loops.start(loopOn(id, { context }), 1));
        return turns.map((turn) => turn.sessionId);
    };
    expect(await sessionsOf("carried", "continue")).toEqual([undefined, "s1", "s2"]);
    expect(await sessionsOf("fresh", "fresh")).toEqual([undefined, undefined, undefined]);
});

test("a second pump on one conversation is refused rather than raced", async () => {
    const services = loopDaemon(tempRoot());
    const record = await services.loops.start(loopOn("c3", { maxIterations: 1 }), 1);
    const raced: AgentTurn[] = [];
    let second: unknown;
    await runLoop(
        drivenBy(services, async function* racing() {
            second = await runLoop(drivenBy(services, saying(raced)), record);
            yield { kind: "done" };
        }),
        record,
    );
    expect(second).toMatchObject({ state: "error" });
    expect(raced).toEqual([]);
});

// A discard or a purge never leaves a loop starting turns on a conversation that is gone.
test("a loop whose conversation is disposed stops after the iteration in flight, and tells no card of it", async () => {
    const services = loopDaemon(tempRoot());
    let turns = 0;
    const disposing: TurnStarter["stream"] = async function* disposedMidTurn() {
        turns += 1;
        await services.conversations.dispose(["c4"]);
        yield { kind: "done" };
    };
    const settled = await runLoop(drivenBy(services, disposing), await services.loops.start(loopOn("c4"), 1));

    expect(turns).toBe(1);
    expect(settled).toMatchObject({ state: "stopped", iterations: 1 });
    expect(loopRunning(services.conversations, "c4")).toBe(false);
    expect(services.conversations.state("c4")?.loop).toBeUndefined();
    // Nor a bare actor from the turn's transcript tail filing its steer anchors after the dispose (turn-transcript.ts).
    expect(services.conversations.traces("c4")).toEqual([]);
});

// Between two rounds the loop reads the tree and runs its checks: the card read finished, or failed, until the next began.
describe("a loop's card between two rounds", () => {
    const loopingCard = async () => {
        const { agents, conversations } = memoryFleet();
        await agents.init();
        const unmarked = roundsMarked(conversations, "c1");
        const round = async (at: number, end?: () => void): Promise<string | undefined> => {
            await beginTurn(conversations, { conversationId: "c1", isolated: true, prompt: "fix the top failure", profile: { agent: "claude", harness: "native" } }, at);
            end?.();
            await conversations.send("c1", { kind: "settle" }, at + 100).settled;
            return agents.get("c1")?.status;
        };
        return { agents, conversations, unmarked, round };
    };

    test("never rests from its first round to its last, and rests once the loop is over", async () => {
        const services = loopDaemon(tempRoot());
        const statuses: (string | undefined)[] = [];
        services.agents.subscribe((all) => void statuses.push(all.find((agent) => agent.id === "c1")?.status));
        const placed: TurnStarter["stream"] = async function* placed() {
            await beginTurn(services.conversations, { conversationId: "c1", isolated: false, prompt: "fix the top failure", profile: { agent: "claude", harness: "native" } }, Date.now());
            yield { kind: "done" };
            await services.conversations.send("c1", { kind: "settle" }).settled;
        };
        expect(await runLoop(drivenBy(services, placed), await services.loops.start(loopOn("c1"), 1))).toMatchObject({ state: "exhausted", iterations: 3 });

        expect(statuses.filter((status) => status === "running").length).toBeGreaterThanOrEqual(3);
        const looping = statuses.slice(statuses.indexOf("running"), statuses.lastIndexOf("resuming") + 1);
        expect(new Set(looping)).toEqual(new Set(["running", "resuming"]));
        expect(statuses.at(-1)).toBe("idle");
    });

    test("reads as going on after each round, a failed one too, and at rest once nothing runs another", async () => {
        const { agents, conversations, unmarked, round } = await loopingCard();
        expect(await round(1_000)).toBe("resuming");
        expect(await round(2_000, () => conversations.send("c1", { kind: "frame", frame: { kind: "error", message: "Provider refused." } }))).toBe("resuming");
        unmarked();
        expect(agents.get("c1")?.status).toBe("error");
        expect(await round(3_000)).toBe("idle");
    });

    test("says what a held round waits for, not that the next is on its way", async () => {
        const { conversations, round } = await loopingCard();
        const held = (): void => {
            conversations.send("c1", { kind: "turn-held", held: { input: { conversationId: "c1", prompt: "fix the top failure" }, reason: "limit", ran: true } });
            conversations.send("c1", { kind: "frame", frame: { kind: "error", message: "out of usage", code: "rate_limit" } });
        };
        expect(await round(1_000, held)).toBe("error");
    });
});

const idle = (n: number, costUsd = 0.25): LoopIteration => ({ n, at: n, outcome: "continue", changed: false, costUsd });
const RESUMES = { ownerAsked: false, storm: false, autoResumeOnRestart: true };

// A loop the daemon died under with these rounds on its record, settled by the daemon that boots after it.
const bootedOver = async (over: Partial<Loop>, rounds: readonly LoopIteration[], facts: Parameters<typeof restartResume>[0]) => {
    const root = tempRoot();
    const { loops } = loopDaemon(root);
    await loops.start(loopOn("cut", { maxIterations: 20, ...over }), 1);
    for (const round of rounds) {
        await loops.recordIteration("cut", round);
    }
    const services: Services = loopDaemon(root);
    const turns: AgentTurn[] = [];
    const journalled: (boolean | undefined)[] = [];
    const spending: TurnStarter["stream"] = async function* spending(input, signal) {
        journalled.push(turnRunOf(services.conversations, "cut")?.journalled);
        yield* saying(turns, { kind: "usage", costUsd: 0.25 })(input, signal);
    };
    await resumeLoops(drivenBy(services, spending), restartResume(facts), await services.loops.list());
    await waitFor(async () => expect((await services.loops.get("cut"))?.state).not.toBe("running"), SETTLES);
    return { record: await services.loops.get("cut"), turns, journalled };
};

test.each([
    ["autoResumeOnRestart is off", { ownerAsked: false, storm: false, autoResumeOnRestart: false }, "resuming after a restart is off"],
    ["a restart storm", { ownerAsked: true, storm: true, autoResumeOnRestart: true }, "restart storm"],
])("with %s, a loop the daemon died under settles stopped and runs no turn", async (_name, facts, said) => {
    const { record, turns } = await bootedOver({}, [], facts);
    expect(record).toMatchObject({ state: "stopped", detail: expect.stringContaining(said), resumed: 0 });
    expect(turns).toEqual([]);
});

test("a resumed loop carries its idle rounds on, and its turn is watchable but in no turn journal", async () => {
    const { record, turns, journalled } = await bootedOver({ stallLimit: 3 }, [{ ...idle(1), changed: true }, idle(2), idle(3)], RESUMES);
    expect(record).toMatchObject({ state: "stalled", resumed: 1, iterations: [{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }] });
    expect(turns).toHaveLength(1);
    // Journalled, turn-resume would run it again beside the loop's own next round.
    expect(journalled).toEqual([false]);
});

test("a resumed loop already past a ceiling runs no round, and one near its spend ceiling runs only up to it", async () => {
    const stalled = await bootedOver({ stallLimit: 2 }, [idle(1), idle(2)], RESUMES);
    expect(stalled.record?.state).toBe("stalled");
    expect(stalled.turns).toEqual([]);

    // $0.90 behind it: one $0.25 round is past the $1 ceiling.
    const spent = await bootedOver({ maxSpendUsd: 1 }, [idle(1, 0.5), idle(2, 0.4)], RESUMES);
    expect(spent.record).toMatchObject({ state: "overspent", detail: expect.stringContaining("1.15") });
    expect(spent.turns).toHaveLength(1);
});

test("a round due while the conversation's checkout is being put away starts once that is done, rather than failing", async () => {
    const services = loopDaemon(tempRoot());
    const turns: AgentTurn[] = [];
    const loop = await services.loops.start(loopOn("c1", ONE_TURN), 1);
    let looping: ReturnType<typeof runLoop> | undefined;
    await services.conversations.withRewindLease("c1", async () => {
        looping = runLoop(drivenBy(services, saying(turns)), loop);
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(turns).toEqual([]);
    });
    expect(await looping).toMatchObject({ state: "done", iterations: 1 });
    expect(turns).toHaveLength(1);
});
