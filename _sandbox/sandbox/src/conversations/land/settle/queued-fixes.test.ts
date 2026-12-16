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

const harness = (over: { readonly conflicts?: readonly LandConflict[] } = {}) => {
    const events = createDomainEvents(() => undefined);
    const observers = new Set<ConversationObserver>();
    const running = new Set<string>();
    const entries = new Map<string, PersistedAgent>([
        ["a1", isolated("a1")],
        ["a2", isolated("a2")],
    ]);
    const fake = fakeTurns();
    const rejudged: string[] = [];
    const state = { conflicts: over.conflicts ?? diverged, rejudged, changes: 0 };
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
        later: (run) => queueMicrotask(run),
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

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const fixOf = (queue: { list: () => readonly QueuedFix[] }, agent: string): QueuedFix | undefined => queue.list().find((fix) => fix.agent === agent);
const ada = { by: "ada@example.com", speaker: { kind: "person" as const, email: "ada@example.com" }, areas: undefined };

describe("a conflict fix queued on a turn", () => {
    test("waits while the turn runs, and asks in the presser's words once it ends", async () => {
        const { queue, running, fake, endTurn } = harness();
        running.add("a1");
        queue.queue({ agent: "a1", ...ada });
        await flush();
        expect(fixOf(queue, "a1")?.state).toBe("waiting");
        expect(fake.started).toHaveLength(0);

        endTurn("a1");
        await flush();
        expect(fake.started).toHaveLength(1);
        const [turn] = fake.started;
        expect(turn).toMatchObject({ conversationId: "a1", errand: "land-conflict", speaker: { kind: "person", email: "ada@example.com" }, model: "opus" });
        expect(isLandConflict(turn?.prompt ?? "")).toBe(true);
        expect(fixOf(queue, "a1")?.state).toBe("asked");
    });

    test("does not ask when another conversation's turn ends", async () => {
        const { queue, running, fake, endTurn } = harness();
        running.add("a1");
        running.add("a2");
        queue.queue({ agent: "a1", ...ada });
        endTurn("a2");
        await flush();
        expect(fake.started).toHaveLength(0);
        expect(fixOf(queue, "a1")?.state).toBe("waiting");
    });

    test("asks at once when no turn holds the conversation", async () => {
        const { queue, fake } = harness();
        queue.queue({ agent: "a1", ...ada });
        await flush();
        expect(fake.started).toHaveLength(1);
    });

    test("is spent once the turn it started ends, and not by a turn before it", async () => {
        const { queue, fake, events, endTurn } = harness();
        queue.queue({ agent: "a1", ...ada });
        await flush();
        expect(fake.started).toHaveLength(1);
        events.publish("run.settled", { conversationId: "a1", run: "run-other", actor: undefined, speaker: undefined, failure: undefined, closing: "" });
        expect(fixOf(queue, "a1")?.state).toBe("asked");
        endTurn("a1", "run-1");
        expect(fixOf(queue, "a1")).toBeUndefined();
    });

    test("taken back before the turn ends, asks nothing", async () => {
        const { queue, running, fake, endTurn } = harness();
        running.add("a1");
        queue.queue({ agent: "a1", ...ada });
        expect(queue.drop("a1")).toBe(true);
        endTurn("a1");
        await flush();
        expect(fake.started).toHaveLength(0);
        expect(queue.list()).toEqual([]);
    });

    test("is withdrawn, and the stale refusal re-judged, when the clash has gone by the time the turn ends", async () => {
        const { queue, running, fake, state, endTurn } = harness({ conflicts: [] });
        running.add("a1");
        queue.queue({ agent: "a1", ...ada });
        endTurn("a1");
        await flush();
        expect(fake.started).toHaveLength(0);
        expect(state.rejudged).toEqual(["a1"]);
        expect(fixOf(queue, "a1")).toMatchObject({ state: "withdrawn", why: "resolved" });
    });

    test("is withdrawn when the conversation is discarded while it waits", async () => {
        const { queue, running, fake, events, entries, endTurn } = harness();
        running.add("a1");
        queue.queue({ agent: "a1", ...ada });
        entries.delete("a1");
        events.publish("conversations.forgotten", { ids: ["a1"] });
        endTurn("a1");
        await flush();
        expect(fake.started).toHaveLength(0);
        expect(fixOf(queue, "a1")).toMatchObject({ state: "withdrawn", why: "gone" });
    });

    test("is refused, and says how many files, when only the person's own edits hold the clash", async () => {
        const { queue, running, fake, endTurn } = harness({ conflicts: theirsOnly });
        running.add("a1");
        queue.queue({ agent: "a1", ...ada });
        endTurn("a1");
        await flush();
        expect(fake.started).toHaveLength(0);
        expect(fixOf(queue, "a1")).toMatchObject({ state: "refused", why: "workspace", files: 1 });
    });

    test("fails with the sandbox's reason when the conversation takes nothing", async () => {
        const { queue, fake } = harness();
        // The fake refuses words in any voice but a person's once the conversation is archived.
        fake.archived = true;
        queue.queue({ agent: "a1", by: undefined, speaker: { kind: "sandbox" }, areas: undefined });
        await flush();
        expect(fake.started).toHaveLength(0);
        expect(fixOf(queue, "a1")).toMatchObject({ state: "failed", reason: expect.stringContaining("archived") });
    });

    test("cannot be taken back while it is asking", async () => {
        const { queue, fake } = harness();
        fake.stuck = true;
        queue.queue({ agent: "a1", ...ada });
        await flush();
        expect(fixOf(queue, "a1")?.state).toBe("asking");
        expect(() => queue.drop("a1")).toThrow(QueuedFixFiring);
    });

    test("keeps an ending for a window that reads later, until it is put away", async () => {
        const { queue } = harness({ conflicts: theirsOnly });
        queue.queue({ agent: "a2", ...ada });
        await flush();
        const ended = fixOf(queue, "a2");
        expect(ended?.state).toBe("refused");
        expect(fixOf(queue, "a2")).toEqual(ended);

        // Put away by its own id only: a fix pressed again since is another one, and stays.
        queue.queue({ agent: "a2", ...ada });
        expect(queue.drop("a2", ended?.id)).toBe(false);
        await flush();
        expect(queue.drop("a2", fixOf(queue, "a2")?.id)).toBe(true);
        expect(queue.list()).toEqual([]);
    });

    test("tells every window each time it moves", async () => {
        const { queue, running, state, endTurn } = harness();
        running.add("a1");
        queue.queue({ agent: "a1", ...ada });
        const queued = state.changes;
        expect(queued).toBeGreaterThan(0);
        endTurn("a1");
        await flush();
        expect(state.changes).toBeGreaterThan(queued);
    });
});
