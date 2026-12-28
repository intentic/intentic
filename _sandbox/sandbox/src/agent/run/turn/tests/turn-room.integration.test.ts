import { rm } from "node:fs/promises";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import { collect } from "../../../../harness/route-client.testing.js";
import { realCheckout } from "../../../../harness/route-fakes.testing.js";
import { recordingTurnStores, services } from "../../../../harness/route-services.testing.js";
import type { ConversationTurn } from "../../../../seams/turn-starter.js";
import { createResourceBudget } from "../../../../workload/resource-budget.js";
import { streamAgent } from "../../stream-agent.js";
import { memoryReading } from "../turn-plan.testing.js";

/* 2026-12-28: a message sent on a machine short of memory was turned away 54 to 90 seconds later, once the checkouts it
   would never use were cut and rebased. Through the real stream (stream-agent.ts): what is set up for a turn there is no
   room for, and what becomes of one let in whose room goes while its workspace comes up. */

const ADA = { actor: "ada@example.com", speaker: { kind: "person" as const, email: "ada@example.com" } };
const SHORT = memoryReading(16, 15.9);
const ROOMY = memoryReading(16, 4);

const roots: string[] = [];
afterEach(async () => {
    for (const root of roots.splice(0)) {
        await rm(root, { recursive: true, force: true });
    }
});

// One isolated conversation over a real checkout, on memory the test moves: its composes and its runtime's starts are
// listed as they happen, beside each look at memory. `composing` runs as a checkout comes up.
const conversation = async (id: string, first = SHORT, composing: () => void = () => undefined) => {
    const { root, worktrees } = await realCheckout(id);
    roots.push(root);
    const memory = { reading: first };
    const steps: string[] = [];
    // Every look takes a new reading: the clock moves past what a reading is reused for.
    let at = 0;
    const resources = createResourceBudget({ read: async () => memory.reading, now: () => (at += 1_100), sampleMs: 0, waitIntervalMs: 5, waitDeadlineMs: 60_000_000 });
    const s = services({
        ...recordingTurnStores().overrides,
        ...memoryFleet(),
        resources,
        agentWorktrees: {
            ...worktrees,
            ensure: async (...args) => {
                steps.push("compose");
                composing();
                return worktrees.ensure(...args);
            },
        },
        async *agent(): AsyncGenerator<AgentEvent> {
            steps.push("run");
            yield { kind: "delta", text: "On it." };
            yield { kind: "done" };
        },
    });
    const send = (over: Partial<ConversationTurn> = {}, signal?: AbortSignal): Promise<AgentEvent[]> =>
        collect(streamAgent(s, { prompt: "fix the pipeline", conversationId: id, isolated: true, agent: "claude", ...ADA, ...over }, signal));
    // What the budget still holds for work it let in.
    const reserved = async (): Promise<number> => (await resources.snapshot(0)).reservedBytes;
    return { send, steps, memory, reserved, ending: () => s.agents.entry(id)?.ending };
};

const errorOf = (frames: readonly AgentEvent[]) => frames.find((frame) => frame.kind === "error");

test("a person's turn there is no room for is turned away before its workspace is set up, and goes on the next word", async () => {
    const chat = await conversation("room-short");

    const frames = await chat.send();

    expect(chat.steps).toEqual([]);
    expect(errorOf(frames)).toMatchObject({ code: "sandbox-memory-low", message: expect.stringContaining("Sandbox memory is low"), own: true, memory: { limitBytes: 16 * 1024 ** 3 } });
    expect(frames.at(-1)).toEqual({ kind: "done" });
    expect(chat.ending()).toMatchObject({ kind: "failed", code: "sandbox-memory-low" });

    // Told once, a press goes with what room there is.
    expect(errorOf(await chat.send({ pressed: true }))).toBeUndefined();
    expect(chat.steps).toEqual(["compose", "run"]);
});

// The setup takes a minute on a loaded machine, which moves memory by itself: turned away after it is what this stops.
test("a person's turn let in is not turned away once its workspace is up, though memory went meanwhile", async () => {
    const chat = await conversation("room-went", ROOMY, () => {
        chat.memory.reading = SHORT;
    });

    expect(errorOf(await chat.send())).toBeUndefined();
    expect(chat.steps).toEqual(["compose", "run"]);
});

test("work nobody waits on is held before its workspace is set up, and set up once there is room", async () => {
    const chat = await conversation("room-later");
    const sent = chat.send({ unattended: true });
    await Bun.sleep(100);
    expect(chat.steps).toEqual([]);

    chat.memory.reading = ROOMY;

    expect(errorOf(await sent)).toBeUndefined();
    expect(chat.steps).toEqual(["compose", "run"]);
});

test("one stopped while it waits for room sets nothing up, and holds no room", async () => {
    const stop = new AbortController();
    const chat = await conversation("room-stopped");
    const sent = chat.send({ unattended: true }, stop.signal);
    await Bun.sleep(50);
    stop.abort();

    await expect(sent).rejects.toThrow();
    expect(chat.steps).toEqual([]);
    expect(await chat.reserved()).toBe(0);
});

test("a turn whose workspace never came up gives back the room it was let in with", async () => {
    const chat = await conversation("room-back", ROOMY, () => {
        throw new Error("no space left on device");
    });

    await expect(chat.send()).rejects.toThrow("no space left");
    expect(chat.steps).toEqual(["compose"]);
    expect(await chat.reserved()).toBe(0);
});
