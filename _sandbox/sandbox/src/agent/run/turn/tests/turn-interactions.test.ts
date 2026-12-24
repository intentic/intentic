import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import { createDomainEvents } from "../../../../seams/domain-events.js";
import { SteeringQueue } from "../../../checkpoints/agent-steering.js";
import type { Steer } from "../../../../seams/turn-starter.js";
import { steerComposed } from "../turn-interactions.js";
import { startTurnRun } from "../turn-runs.js";

// A live turn held open until released, with a steering queue registered so it takes words.
const liveTurn = (conversationId: string) => {
    const conversations = memoryFleet().conversations;
    let release = (): void => {};
    const held = new Promise<void>((resolve) => {
        release = resolve;
    });
    const run = startTurnRun(
        { conversations, events: createDomainEvents(() => {}) },
        async function* (): AsyncGenerator<AgentEvent> {
            await held;
            yield { kind: "done" };
        },
        { prompt: "start", conversationId },
    );
    if (typeof run === "string") {
        throw new Error(`no run on ${conversationId}: ${run}`);
    }
    conversations.registerTurn(conversationId, { abort: () => {}, steering: new SteeringQueue() });
    return { conversations, run, release };
};

const workspace = { root: "/nowhere" };
// SAFETY: steerComposed reads only workspace, logger, agents, runnerHub and conversations, which each case fakes.
const steerOn = (services: object, ...rest: [string, Steer]) => steerComposed(services as Parameters<typeof steerComposed>[0], ...rest);

// A conversation placed on a runner, and what reaches the runner's own steer door.
const onRunner = () => {
    const sent: unknown[] = [];
    const steer = async (input: unknown) => {
        sent.push(input);
        return { applied: true };
    };
    const agents = { entry: () => ({ placement: { kind: "worktree", runner: "rog", repos: [] } }) };
    return { sent, placed: { logger: { warn: () => undefined }, agents, runnerHub: { client: () => ({ steer }) } } };
};

// The port's door and admission's queue both steer through here; a field one dropped never reached the row. 2026-11-23:
// words for a conversation placed on a runner went into the relay's own steering queue, which nothing drains, and were
// reported delivered: they go through the runner's steer door, saying whose they are, and leave their row here.
test.each([["here", false], ["on a runner", true]] as const)("words steered into a turn running %s carry their errand onto the row they become", async (_, remote) => {
    const { conversations, run, release } = liveTurn("c-errand");
    const { sent, placed } = onRunner();
    const words = { text: "also the lexer", voice: "agent", errand: "land-fix-nudge" } as const;
    expect(await steerOn({ workspace, conversations, ...(remote ? placed : {}) }, "c-errand", words)).toBe(true);
    expect(run.rows.at(-1)).toMatchObject({ role: "user", text: words.text, errand: words.errand });
    expect(sent).toMatchObject(remote ? [{ conversationId: "c-errand", ...words }] : []);
    release();
});

// Review, 2026-11-23: words for a runner skipped the composing that refuses an escaping attachment here, and their files
// were read wherever the paths led. The one rule holds before a byte is read.
test.each([["here", false], ["on a runner", true]] as const)("words steered into a turn running %s are refused, and reach nobody, when an attachment escapes the workspace", async (_, remote) => {
    const { conversations, run, release } = liveTurn("c-escape");
    const { sent, placed } = onRunner();
    const words = { text: "see", voice: "person", attachments: ["../../history/secret"] } as const;
    expect(await steerOn({ workspace, conversations, ...(remote ? placed : {}) }, "c-escape", words)).toEqual({ invalid: "invalid attachment path: ../../history/secret" });
    expect([sent, run.rows]).toEqual([[], []]);
    release();
});

// Words answered `false` are kept by their sender: said into a turn that has ended, they would be lost.
test("words answer false when no turn takes them, or the runner they are for is offline", async () => {
    const { conversations, release } = liveTurn("c-off");
    const { placed } = onRunner();
    const words = { text: "hello", voice: "sandbox" } as const;
    expect(await steerOn({ workspace, conversations }, "c-none", words)).toBe(false);
    expect(await steerOn({ workspace, conversations, ...placed, runnerHub: { client: () => undefined } }, "c-off", words)).toBe(false);
    release();
});
