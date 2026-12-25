import type { AgentWatch } from "@intentic/sandbox-contract/schemas/agents";
import { awaitingWake, type ConversationState, idleConversation, type ParkedCard, wakeOf } from "./conversation-state.js";
import { type QueuedItem, scheduled } from "./conversation-queue.js";
import { conversationStatus, needsUndrawn, permissionAskOf } from "./conversation-status.js";

// A settled conversation's status, read from its state and branch: `ready` claims the work is finished and awaits a
// land, which one whose own work goes on has not. What wakes it, and whether that work is its own, is read from what it holds.

const WATCH: AgentWatch = { id: "w1", note: "CI run", intervalSeconds: 60, deadlineAt: 1 };

// A conversation idle with one watch armed on it: on something outside, or on a job its own turn left running.
const watched = (forJobs: readonly string[] = []): ConversationState => ({ ...idleConversation(), watches: [WATCH], jobWatches: forJobs });

// A conversation idle with one message waiting, in the voice given, and its queue held or not.
const waiting = (voice: QueuedItem["voice"], paused = false): ConversationState => {
    const item: QueuedItem = { id: "m1", voice, queuedAt: 1, revision: 1, turn: { prompt: "go", conversationId: "c1" } };
    return { ...idleConversation(), queue: { items: [item], revision: 1, ...(paused ? { paused: "stopped" as const } : {}) } };
};

describe("a settled conversation holding work on its branch", () => {
    test("with nothing armed is ready to land", () => {
        expect(conversationStatus(idleConversation(), "idle", "ready")).toBe("ready");
        expect(conversationStatus(undefined, "idle", "ready")).toBe("ready");
    });

    // 2026-12-24: finished work waited 6.5 h and 16 h on a release its agent watched, with Land nowhere but the diff.
    test("that watches something outside is ready to land, since what it did is done", () => {
        expect(wakeOf(watched())).toBe("outside");
        expect(conversationStatus(watched(), "idle", "ready")).toBe("ready");
    });

    test("whose own job or waiting words wake it is idle, since that turn finishes the work", () => {
        for (const state of [watched([WATCH.id]), waiting("sandbox"), waiting("agent")]) {
            expect(wakeOf(state)).toBe("own");
            expect(conversationStatus(state, "idle", "ready")).toBe("idle");
        }
    });

    // Nobody owes that work a press: a turn on its way lands it (land/lands-itself.ts). What a person must act on outranks it.
    test("that a turn to come lands by itself is idle, and still says a conflict or a bad ending", () => {
        const byItself = { landsLater: true };
        expect(conversationStatus(watched(), "idle", "ready", byItself)).toBe("idle");
        expect(conversationStatus(undefined, "idle", "ready", byItself)).toBe("idle");
        expect(conversationStatus(watched(), "idle", "conflict", byItself)).toBe("conflict");
        expect(conversationStatus(watched(), "error", "ready", byItself)).toBe("error");
    });

    // Its parent takes the work as finished when it hears from it, which any wake still to come puts off.
    test("that another agent started is idle for any wake", () => {
        expect(conversationStatus(watched(), "idle", "ready", { child: true })).toBe("idle");
        expect(conversationStatus(idleConversation(), "idle", "ready", { child: true })).toBe("ready");
    });
});

// Moved to another account before anything of it was sent (agent.rerouteTurn): the turn goes on as far as anyone sees.
test("a turn called back to go out elsewhere reads resuming, and one only called back reads its ending", () => {
    const unsent: ConversationState = { ...idleConversation(), phase: { kind: "running", startedAt: 1, parked: [], stopping: "unsent" } };
    expect(conversationStatus(unsent, "idle", "idle", { coming: true })).toBe("resuming");
    expect(conversationStatus(unsent, "idle", "idle")).not.toBe("resuming");
});

describe("awaiting a wake", () => {
    test("is an armed watch, or the sandbox's or an agent's words waiting in a queue nothing holds", () => {
        expect(awaitingWake(idleConversation())).toBe(false);
        expect(awaitingWake(watched())).toBe(true);
        expect(awaitingWake(waiting("sandbox"))).toBe(true);
        expect(awaitingWake(waiting("agent"))).toBe(true);
    });

    // A person's waiting message is theirs to have sent, and a held queue goes nowhere until somebody says go.
    test("is not a person's waiting message, nor anything in a held queue", () => {
        expect(awaitingWake(waiting("person"))).toBe(false);
        expect(awaitingWake(waiting("sandbox", true))).toBe(false);
    });

    // A person's booked message is no hold on the sandbox's own words: they still go when the conversation is free.
    test("is the sandbox's words beside a person's booked message, which holds nothing", () => {
        const sandbox = waiting("sandbox");
        const booked = scheduled(sandbox.queue, { id: "b1", voice: "person", queuedAt: 2, turn: { prompt: "later", conversationId: "c1" } }, { until: 9_000 });
        expect(booked.paused).toBe("scheduled");
        expect(awaitingWake({ ...sandbox, queue: booked })).toBe(true);
        expect(awaitingWake({ ...sandbox, queue: { ...booked, items: booked.items.filter((item) => item.id === "b1") } })).toBe(false);
    });
});

// A gate's ask drawn in its live turn waits in that card's own lane; once the turn is over, the need is what is left of it.
test("a need its live turn draws as a card is not flagged beside it, and is once that turn has ended", () => {
    const needs: ConversationState["needs"] = [{ id: "need-a", kind: "asked", title: "Run it?", status: "open" }];
    const live = (requestId: string): ConversationState => ({
        ...idleConversation(),
        needs,
        phase: { kind: "running", startedAt: 1, parked: [{ requestId, kind: "permission" }], stopping: undefined } as ConversationState["phase"],
    });
    expect(needsUndrawn(live("need-a"))).toBe(false);
    expect(needsUndrawn(live("p1"))).toBe(true);
    expect(needsUndrawn({ ...idleConversation(), needs })).toBe(true);
    expect(needsUndrawn(idleConversation())).toBe(false);
});

// What a card offers to answer: the oldest permission a live turn waits on, and nothing a stop is taking down with it.
describe("the permission a card can answer", () => {
    const parkedOn = (parked: readonly ParkedCard[], stopping?: "stopped"): ConversationState => ({
        ...idleConversation(),
        phase: { kind: "running", startedAt: 1, parked, stopping },
    });

    test("is none while only other cards wait, nor once a stop is unwinding, nor with no turn", () => {
        expect(permissionAskOf(parkedOn([{ requestId: "q-1", kind: "question" }]))).toBeUndefined();
        expect(permissionAskOf(parkedOn([{ requestId: "p-1", kind: "permission", ask: "Read file" }], "stopped"))).toBeUndefined();
        expect(permissionAskOf(idleConversation())).toBeUndefined();
        expect(permissionAskOf(undefined)).toBeUndefined();
    });
});
