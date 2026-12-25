import type { SubagentStatus } from "@intentic/sandbox-contract/schemas/terminal";
import { unstubbed } from "@intentic/testing";
import { open as openChild } from "../../agent/subagents/subagents.js";
import type { Services } from "../../composition.js";
import { createHoldingsIndex, type Share } from "../actor/conversation-holdings.js";
import { joined, NO_QUEUE, scheduled, type TurnQueue } from "../actor/conversation-queue.js";
import { type ConversationState, freshRuntime, idleConversation } from "../actor/conversation-state.js";
import type { PersistedAgent, RepoRecord } from "../registry/agents-store.js";
import { conversationEntry, isolatedAgent } from "../registry/agents-store.testing.js";
import type { LandStanding } from "./standing.js";
import { isOver, landingRepos, turnRested, turnUnwaitable, unwaitable, workLanded } from "./work-landed.js";

// Pins when a message booked to go after another conversation's land, turn or ending may go. Every case is one reading of
// what the daemon holds, so a pass after a restart answers what a live one would.

const BOOKED = 10_000;

interface Held {
    readonly standing?: LandStanding;
    readonly state?: ConversationState;
    readonly queue?: TurnQueue;
    // Its subagents' statuses, filed on the roster the way a turn opens them.
    readonly children?: readonly SubagentStatus[];
}

const readers = (entry: PersistedAgent | undefined, held: Held = {}): Pick<Services, "agents" | "conversations"> => {
    const shares = new Map<string, Share>();
    const { holdings } = createHoldingsIndex((holder, create) => {
        if (!shares.has(holder) && create) {
            shares.set(holder, new Map());
        }
        return shares.get(holder);
    });
    const conversations = unstubbed<Services["conversations"]>("conversations", { state: () => held.state, queued: () => held.queue ?? NO_QUEUE, holdings });
    for (const [index, status] of (held.children ?? []).entries()) {
        openChild({ conversationId: "work", conversations, subagentsDir: undefined }, `child-${index}`, "subagent", { status });
    }
    const agents = unstubbed<Services["agents"]>("agents", { entry: (id: string) => (id === entry?.id ? entry : undefined), standingOf: () => held.standing ?? "idle" });
    return { agents, conversations };
};

// One repo of a private copy: never landed, or last landed at `landedAt`.
const repo = (landedAt?: number): RepoRecord => ({ repo: "root", base: "b0", ...(landedAt === undefined ? {} : { landedTip: "t1", landedAt }) });
const work = isolatedAgent([repo(BOOKED - 5_000)], { id: "work" });
const SHARED = conversationEntry({ id: "work" });
const FAILED = { kind: "failed", failure: "boom" } as const;

const idle = idleConversation();
const RUNNING: ConversationState = { ...idle, phase: { kind: "running", startedAt: 1, parked: [], stopping: undefined } };
const message = (id: string) => ({ id, voice: "person" as const, queuedAt: 1, turn: { conversationId: "work", prompt: id } });
// Everything by which a conversation is still at work, or about to be with nobody pressing anything.
const GOING_ON: [string, Held][] = [
    ["a turn runs", { state: RUNNING }],
    ["a question is parked on its turn", { state: { ...RUNNING, phase: { kind: "running", startedAt: 1, parked: [{ requestId: "ask-1", kind: "question" }], stopping: undefined } } }],
    ["its land runs", { state: { ...idle, turn: { ...freshRuntime(), landing: true } } }],
    ["its turn is being resumed", { state: { ...idle, turn: { ...freshRuntime(), resuming: true } } }],
    ["a wake is armed", { state: { ...idle, watches: [{ id: "w1", note: "CI", intervalSeconds: 60, deadlineAt: 1 }] } }],
    ["words of its own wait", { queue: joined(NO_QUEUE, message("m1")) }],
];
const CHILD_AT_WORK: [string, Held] = ["a child is at work", { children: ["running"] }];

describe("whether a conversation's work is in, for what waits on it", () => {
    const landed = (entry: PersistedAgent | undefined, held: Held = {}): boolean => workLanded(readers(entry, held), "work", BOOKED);

    test("it is once a clean turn's work landed or there was none, in a private copy or the shared tree", () => {
        expect([landed(work, { standing: "landed" }), landed(work), landed(SHARED)]).toEqual([true, true, true]);
    });

    test.each(GOING_ON)("it is not while %s", (_case, held) => {
        expect(landed(work, held)).toBe(false);
    });

    test("it is not while work waits on its branch, a land is refused, or a land broke; a failed check of held work is no broken land", () => {
        const failing = (check?: true) => isolatedAgent([repo()], { id: "work", landing: { failure: { reason: "index.lock", at: 1, ...(check && { check }) } } });
        expect([landed(work, { standing: "ready" }), landed(work, { standing: "conflict" }), landed(failing()), landed(failing(true))]).toEqual([false, false, false, true]);
    });

    test("a stopped or failed turn's is only once a person landed it in the workspace after the booking", () => {
        const ended = (at: number, landedInto?: string) => {
            const entry = isolatedAgent([repo(at)], { id: "work", ending: FAILED });
            return landed({ ...entry, placement: { ...entry.placement, ...(landedInto && { landedInto }) } }, { standing: "landed" });
        };
        expect([ended(BOOKED - 5_000), ended(BOOKED + 1_000), ended(BOOKED + 1_000, "parent")]).toEqual([false, true, false]);
    });

    test("a conversation gone or archived is never taken for a land", () => {
        expect([landed(undefined), landed({ ...work, archivedAt: 1 }, { standing: "landed" })]).toEqual([false, false]);
    });
});

// A review booked on a session still at work goes once its turn finished clean, with work of its own to look at.
describe("whether a conversation's turn rests, for what waits on it", () => {
    const rested = (entry: PersistedAgent | undefined, held: Held = {}): boolean => turnRested(readers(entry, { standing: "ready", ...held }), "work");

    test("it does once a clean turn left work on its branch or landed it, not one that left nothing to look at", () => {
        expect((["ready", "conflict", "landed", "idle"] as const).map((standing) => rested(work, { standing }))).toEqual([true, true, true, false]);
    });

    test.each([...GOING_ON, CHILD_AT_WORK])("it does not while %s", (_case, held) => {
        expect(rested(work, held)).toBe(false);
    });

    test("a finished child and words booked for later are not the turn going on", () => {
        expect([rested(work, { children: ["completed"] }), rested(work, { queue: scheduled(NO_QUEUE, message("m1"), { until: 99_000 }) })]).toEqual([true, true]);
    });

    test("it does not for a turn stopped, failed, or that left its checklist open, nor one gone, archived or in the shared workspace", () => {
        const unfinished = { at: 1, steps: { open: 2, total: 5, next: "wire the route" } };
        expect([{ ...work, ending: { kind: "stopped" as const } }, { ...work, ending: FAILED }, { ...work, unfinished }, undefined, { ...work, archivedAt: 1 }, SHARED].filter((entry) => rested(entry))).toEqual([]);
    });
});

describe("whether a conversation is over, for the next of a batch that runs a few at a time", () => {
    const over = (entry: PersistedAgent | undefined, held?: Held): boolean => isOver(readers(entry, held), "work");

    test("it is however it ended, and when it is gone or archived", () => {
        expect([work, { ...work, ending: { kind: "stopped" as const } }, { ...work, ending: FAILED }, undefined].map((entry) => over(entry, { standing: "ready" }))).toEqual([true, true, true, true]);
        expect(over({ ...work, archivedAt: 1 }, { state: RUNNING })).toBe(true);
    });

    // One of the batch still booked behind another has not started.
    test.each([...GOING_ON, CHILD_AT_WORK, ["its first words wait their turn", { queue: scheduled(NO_QUEUE, message("m1"), { after: { conversationId: "before", since: 1, ended: true } }) }] as [string, Held]])(
        "it is not while %s",
        (_case, held) => {
            expect(over(work, held)).toBe(false);
        },
    );
});

test("why a conversation's land or turn cannot be waited for: unknown, archived, nothing of its own to give, or waiting for the asker", () => {
    const child = { ...work, placement: { ...work.placement, parent: "parent" } };
    // Each message carries its own booking: one booked for a time ahead of it does not hide the one waiting for "next".
    const behind = scheduled(scheduled(NO_QUEUE, message("m1"), { until: 9_000 }), message("m2"), { after: { conversationId: "next", since: 1 } });
    const both = (entry: PersistedAgent | undefined, held?: Held) => [unwaitable(readers(entry, held), "work", "next"), turnUnwaitable(readers(entry, held), "work", "next")];
    expect(both(work)).toEqual([undefined, undefined]);
    expect(both(undefined)).toEqual([expect.stringContaining("no conversation"), expect.stringContaining("no conversation")]);
    expect(both({ ...work, archivedAt: 1 })).toEqual([expect.stringContaining("archived"), expect.stringContaining("archived")]);
    expect(both(work, { queue: behind })).toEqual([expect.stringContaining("already waits for this one"), expect.stringContaining("already waits for this one")]);
    // A child's work lands into its parent, though its turn ends like any other; the shared workspace is the other way round.
    expect(both(child)).toEqual([expect.stringContaining("wait for that one instead"), undefined]);
    expect(both(SHARED)).toEqual([undefined, expect.stringContaining("shared workspace")]);
});

test("the repositories a conversation's work lands in, for the version commits a follow-up waits out", () => {
    expect(landingRepos(readers(isolatedAgent([repo(), { repo: "web", base: "b1" }], { id: "work" })), "work")).toEqual(["root", "web"]);
    expect(landingRepos(readers(SHARED), "work")).toEqual([]);
});
