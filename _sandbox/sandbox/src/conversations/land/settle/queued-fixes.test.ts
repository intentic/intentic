import { isLandConflict } from "@intentic/sandbox-contract/events/land-conflict";
import type { LandConflict } from "@intentic/sandbox-contract/schemas/agents";
import type { QueuedFix } from "@intentic/sandbox-contract/schemas/queued-fix";
import { createDomainEvents } from "../../../seams/domain-events.js";
import { fakeTurns } from "../../../seams/turn-starter.testing.js";
import type { ConversationObserver } from "../../actor/conversation-actors.js";
import type { PersistedAgent } from "../../registry/agents-store.js";
import { conversationEntry } from "../../registry/agents-store.testing.js";
import { createQueuedFixes, QueuedFixFiring } from "./queued-fixes.js";

// A conflict fix pressed while the conversation's turn ran: asked by the sandbox once that turn ends, whoever is looking,
// and never on any other conversation's ending; taken back by Cancel; withdrawn when there is nothing left to fix or the
// conversation is gone; refused, and said so, when only the person's own edits hold the clash.

const diverged: LandConflict[] = [{ repo: "root", clean: 2, mainBranch: "main", paths: [{ path: "src/app.ts", reason: "diverged" }] }];
const theirsOnly: LandConflict[] = [{ repo: "root", clean: 0, paths: [{ path: "notes.md", reason: "workspace" }] }];

const isolated = (id: string): PersistedAgent =>
    conversationEntry({ id, placement: { kind: "worktree", branch: `agent/${id}`, repos: [] }, profile: { provider: "claude", harness: "native", model: "opus" } });

const harness = (conflicts: readonly LandConflict[] = diverged) => {
    const entries = new Map(["a1", "a2"].map((id) => [id, isolated(id)]));
    const events = createDomainEvents(() => undefined);
    const observers = new Set<ConversationObserver>();
    const running = new Set<string>();
    const fake = fakeTurns();
    const state = { conflicts, rejudged: Array.of<string>(), changes: 0 };
    const queue = createQueuedFixes({
        conversations: {
            observe: (listener) => {
                observers.add(listener);
                return () => observers.delete(listener);
            },
            running: (id) => running.has(id),
            landing: () => false,
            state: () => undefined,
        },
        events,
        agents: { entry: (id) => entries.get(id) },
        conflictsOf: async () => state.conflicts,
        rejudge: async (entry) => {
            state.rejudged.push(entry.id);
        },
        turns: fake.turns,
        changed: () => {
            state.changes += 1;
        },
        logger: { info: () => undefined, warn: () => undefined },
    });
    // A conversation's turn ending: the actor hears it, and the bus announces the run settled.
    const endTurn = (id: string, run = "run-before"): void => {
        running.delete(id);
        for (const observer of observers) {
            // SAFETY: the queue reads only which conversation moved, never the event or its states.
            observer(id, { kind: "settle" } as never, {} as never, {} as never);
        }
        events.publish("run.settled", { conversationId: id, run, actor: undefined, speaker: undefined, failure: undefined, closing: "" });
    };
    return { queue, events, running, entries, fake, state, endTurn };
};

// The check an event scheduled, and all it set off: every fake here answers at once.
const flush = (): Promise<void> => new Promise((resolve) => void setImmediate(resolve));
const fixOf = (queue: { list: () => readonly QueuedFix[] }): QueuedFix | undefined => queue.list().find((fix) => fix.agent === "a1");
const ADA = { agent: "a1", by: "ada@example.com", speaker: { kind: "person" as const, email: "ada@example.com" }, areas: undefined };

test("a fix waits while its conversation's turn runs, asks in the presser's words once that turn ends, and is spent when the turn it started does", async () => {
    const { queue, running, fake, state, events, endTurn } = harness();
    running.add("a1");
    running.add("a2");
    queue.queue(ADA);
    endTurn("a2");
    await flush();
    expect(fixOf(queue)?.state).toBe("waiting");
    expect(fake.started).toHaveLength(0);
    const told = state.changes;

    endTurn("a1");
    await flush();
    expect(fake.started).toHaveLength(1);
    const [turn] = fake.started;
    expect(turn).toMatchObject({ conversationId: "a1", errand: "land-conflict", speaker: { kind: "person", email: "ada@example.com" }, model: "opus" });
    expect(isLandConflict(turn?.prompt ?? "")).toBe(true);
    expect(fixOf(queue)?.state).toBe("asked");
    // Every window is told each time it moves.
    expect(state.changes).toBeGreaterThan(told);

    events.publish("run.settled", { conversationId: "a1", run: "run-other", actor: undefined, speaker: undefined, failure: undefined, closing: "" });
    expect(fixOf(queue)?.state).toBe("asked");
    endTurn("a1", "run-1");
    expect(fixOf(queue)).toBeUndefined();
});

test("a fix asks at once when no turn holds the conversation, and cannot be taken back while it is asking", async () => {
    const { queue, fake } = harness();
    fake.stuck = true;
    queue.queue(ADA);
    await flush();
    expect(fixOf(queue)?.state).toBe("asking");
    expect(() => queue.drop("a1")).toThrow(QueuedFixFiring);
});

test("taken back before the turn ends, it asks nothing", async () => {
    const { queue, running, fake, endTurn } = harness();
    running.add("a1");
    queue.queue(ADA);
    expect(queue.drop("a1")).toBe(true);
    endTurn("a1");
    await flush();
    expect(fake.started).toHaveLength(0);
    expect(queue.list()).toEqual([]);
});

test("it is withdrawn, and the stale refusal re-judged, when the clash has gone by the time the turn ends", async () => {
    const { queue, fake, state } = harness([]);
    queue.queue(ADA);
    await flush();
    expect(fake.started).toHaveLength(0);
    expect(state.rejudged).toEqual(["a1"]);
    expect(fixOf(queue)).toMatchObject({ state: "withdrawn", why: "resolved" });
});

test("it is withdrawn when the conversation is discarded while it waits", async () => {
    const { queue, running, fake, events, entries, endTurn } = harness();
    running.add("a1");
    queue.queue(ADA);
    entries.delete("a1");
    events.publish("conversations.forgotten", { ids: ["a1"] });
    endTurn("a1");
    await flush();
    expect(fake.started).toHaveLength(0);
    expect(fixOf(queue)).toMatchObject({ state: "withdrawn", why: "gone" });
});

test("it fails with the sandbox's reason when the conversation takes nothing", async () => {
    const { queue, fake } = harness();
    // The fake refuses words in any voice but a person's once the conversation is archived.
    fake.archived = true;
    queue.queue({ ...ADA, by: undefined, speaker: { kind: "sandbox" } });
    await flush();
    expect(fixOf(queue)).toMatchObject({ state: "failed", reason: expect.stringContaining("archived") });
});

test("it is refused when only the person's own edits hold the clash, and that stands until put away by its own id", async () => {
    const { queue, fake } = harness(theirsOnly);
    queue.queue(ADA);
    await flush();
    expect(fake.started).toHaveLength(0);
    const ended = fixOf(queue);
    expect(ended).toMatchObject({ state: "refused", why: "workspace", files: 1 });

    // A fix pressed again since is another one, filed as the newest, and stays.
    queue.queue({ ...ADA, agent: "a2" });
    queue.queue(ADA);
    expect(queue.list().map((fix) => fix.agent)).toEqual(["a2", "a1"]);
    expect(queue.drop("a1", ended?.id)).toBe(false);
    await flush();
    expect(queue.drop("a1", fixOf(queue)?.id)).toBe(true);
    expect(fixOf(queue)).toBeUndefined();
});
