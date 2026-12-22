import type { GitView } from "@intentic/sandbox-contract/schemas/git/git-view";
import type { QueuedCommit } from "@intentic/sandbox-contract/schemas/git/queued-commit";
import { createDomainEvents } from "../../seams/domain-events.js";
import { type CommitDoor, createQueuedCommits, type DraftReading, QueuedCommitFiring, type QueueCommitRequest } from "./queued-commits.js";

// A commit pressed before its message exists: made by the sandbox the moment that conversation's message is written,
// whoever is looking, and never on another conversation's message; taken back by Cancel; withdrawn when the message
// never comes or the copy it was pressed in is discarded; refused, and said so, when a guard fails at that moment.

interface Made {
    readonly view: GitView | undefined;
    readonly repo: string;
    readonly message: string;
    readonly member: string | undefined;
}

// What the stand-in commit door does next: refuse with git's words, or hold until a promise settles.
interface DoorState {
    changes: number;
    refuse?: string;
    hold?: Promise<void>;
}

const harness = () => {
    const events = createDomainEvents(() => undefined);
    const drafts = new Map<string, DraftReading>([
        ["a1", { writing: true, message: undefined }],
        ["a2", { writing: true, message: undefined }],
    ]);
    const copies = new Set<string>(["c1"]);
    const made: Made[] = [];
    const conflicted = new Set<string>();
    const staged = new Set<string>(["root", "app"]);
    const state: DoorState = { changes: 0 };
    // The land each conversation has under way: whether it went, once it ends. None is one that ended well already.
    const lands = new Map<string, PromiseWithResolvers<boolean>>();
    // What staging a conversation's work finds, by conversation; and each time it was asked.
    const brought = new Map<string, readonly string[]>([["a1", ["app"]]]);
    const stagings: { origin: string; view: GitView | undefined }[] = [];
    const doorFor = (view: GitView | undefined): CommitDoor => ({
        stage: async (origin) => {
            stagings.push({ origin, view });
            return brought.get(origin) ?? [];
        },
        conflicted: async (repo) => conflicted.has(repo),
        commit: async (repo, message, member) => {
            await state.hold;
            if (state.refuse !== undefined) {
                throw new Error(state.refuse);
            }
            made.push({ view, repo, message, member });
            return staged.has(repo);
        },
    });
    const queue = createQueuedCommits({
        events,
        drafting: (origin) => drafts.get(origin),
        landed: (origin) => lands.get(origin)?.promise ?? Promise.resolve(true),
        copyExists: (view) => view?.agent === undefined || copies.has(view.agent),
        doorFor,
        changed: () => {
            state.changes += 1;
        },
        logger: { info: () => undefined, warn: () => undefined },
    });
    // The drafting ends: the sentence on the card first, then the event, as landed-subject.ts does it.
    const written = (origin: string, message: string): void => {
        drafts.set(origin, { writing: false, message });
        events.publish("landing.described", { conversationId: origin, outcome: "written" });
    };
    // A land pressed, still going; what it answers ends it.
    const landing = (origin: string): PromiseWithResolvers<boolean> => {
        const under = Promise.withResolvers<boolean>();
        lands.set(origin, under);
        drafts.set(origin, { writing: false, message: undefined });
        return under;
    };
    return { queue, events, drafts, copies, made, conflicted, staged, state, written, landing, brought, stagings };
};

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const press = (over: Partial<QueueCommitRequest> = {}): QueueCommitRequest => ({
    view: undefined,
    origin: "a1",
    repos: ["root"],
    by: "ada@example.com",
    member: "ada@example.com",
    ...over,
});
const only = (queue: { list: () => readonly QueuedCommit[] }): QueuedCommit | undefined => queue.list()[0];

describe("a commit queued on its message", () => {
    test("waits while the message is written, and commits with it the moment it is, signed for who pressed", async () => {
        const { queue, made, written } = harness();
        queue.queue(press({ repos: ["root", "app"] }));
        expect(only(queue)?.state).toBe("waiting");
        expect(made).toEqual([]);

        written("a1", "fix: turn cleanup");
        await flush();
        expect(made).toEqual([
            { view: undefined, repo: "root", message: "fix: turn cleanup", member: "ada@example.com" },
            { view: undefined, repo: "app", message: "fix: turn cleanup", member: "ada@example.com" },
        ]);
        expect(only(queue)).toMatchObject({ state: "committed", message: "fix: turn cleanup" });
    });

    test("does not commit on another conversation's message", async () => {
        const { queue, made, written } = harness();
        queue.queue(press());
        written("a2", "feat: something else");
        await flush();
        expect(made).toEqual([]);
        expect(only(queue)?.state).toBe("waiting");
    });

    test("commits at once when the message was already written by the time of the press", async () => {
        const { queue, made, drafts } = harness();
        drafts.set("a1", { writing: false, message: "fix: already here" });
        queue.queue(press());
        await flush();
        expect(made.map((one) => one.message)).toEqual(["fix: already here"]);
    });

    test("commits in the copy it was pressed in", async () => {
        const { queue, made, written } = harness();
        queue.queue(press({ view: { agent: "c1" } }));
        written("a1", "fix: in the copy");
        await flush();
        expect(made[0]?.view).toEqual({ agent: "c1" });
    });

    test("taken back before the message is written, commits nothing", async () => {
        const { queue, made, written } = harness();
        const queued = queue.queue(press());
        expect(queue.drop(queued.id)).toBe(true);
        written("a1", "fix: too late");
        await flush();
        expect(made).toEqual([]);
        expect(queue.list()).toEqual([]);
    });

    test("is withdrawn when the drafting ends with no message", async () => {
        const { queue, made, events } = harness();
        queue.queue(press());
        events.publish("landing.described", { conversationId: "a1", outcome: "failed" });
        await flush();
        expect(made).toEqual([]);
        expect(only(queue)).toMatchObject({ state: "withdrawn", why: "unwritten" });
    });

    test("is withdrawn when the copy it was pressed in is discarded, or the conversation it waits on", async () => {
        const { queue, made, events, copies, written } = harness();
        queue.queue(press({ view: { agent: "c1" } }));
        copies.delete("c1");
        events.publish("conversations.forgotten", { ids: ["c1"] });
        written("a1", "fix: nowhere to go");
        await flush();
        expect(made).toEqual([]);
        expect(only(queue)).toMatchObject({ state: "withdrawn", why: "gone" });

        const other = harness();
        other.queue.queue(press());
        other.drafts.delete("a1");
        other.events.publish("conversations.forgotten", { ids: ["a1"] });
        expect(only(other.queue)).toMatchObject({ state: "withdrawn", why: "gone" });
    });

    test("is refused, and says why, when a repository holds a conflict or nothing is staged any more", async () => {
        const conflicts = harness();
        conflicts.conflicted.add("root");
        conflicts.queue.queue(press());
        conflicts.written("a1", "fix: blocked");
        await flush();
        expect(conflicts.made).toEqual([]);
        expect(only(conflicts.queue)).toMatchObject({ state: "refused", why: "conflicts" });

        const empty = harness();
        empty.staged.clear();
        empty.queue.queue(press());
        empty.written("a1", "fix: nothing left");
        await flush();
        expect(only(empty.queue)).toMatchObject({ state: "refused", why: "nothing-staged" });
    });

    test("fails with git's own words when git refuses the commit", async () => {
        const { queue, state, written } = harness();
        state.refuse = "hook declined: subject too long";
        queue.queue(press());
        written("a1", "fix: refused");
        await flush();
        expect(only(queue)).toMatchObject({ state: "failed", reason: "hook declined: subject too long" });
    });

    test("cannot be taken back while committing, and an ending stays for a window that reads later until put away", async () => {
        const { queue, state, written } = harness();
        let release = (): void => undefined;
        state.hold = new Promise((resolve) => {
            release = resolve;
        });
        const queued = queue.queue(press());
        written("a1", "fix: slow");
        expect(only(queue)?.state).toBe("committing");
        expect(() => queue.drop(queued.id)).toThrow(QueuedCommitFiring);
        release();
        await flush();
        expect(only(queue)?.state).toBe("committed");
        expect(only(queue)?.state).toBe("committed");
        expect(queue.drop(queued.id)).toBe(true);
        expect(queue.list()).toEqual([]);
    });

    test("a second press in the same copy replaces the first; one in another copy stands beside it", () => {
        const { queue } = harness();
        queue.queue(press());
        const second = queue.queue(press({ origin: "a2" }));
        queue.queue(press({ view: { agent: "c1" } }));
        expect(queue.list().map((one) => [one.origin, one.view?.agent])).toEqual([
            ["a2", undefined],
            ["a1", "c1"],
        ]);
        expect(queue.list()[0]?.id).toBe(second.id);
    });

    test("tells every window each time it moves", async () => {
        const { queue, state, written } = harness();
        queue.queue(press());
        const queued = state.changes;
        expect(queued).toBeGreaterThan(0);
        written("a1", "fix: heard");
        await flush();
        expect(state.changes).toBeGreaterThan(queued);
    });
});

describe("a commit pressed while the work is still landing", () => {
    const pressLanding = (over: { message?: string; view?: GitView } = {}) => ({
        view: over.view,
        origin: "a1",
        message: over.message,
        by: "ada@example.com",
        member: "ada@example.com",
    });

    test("waits for the land, stages what it brought, and commits that once its message is written", async () => {
        const { queue, events, made, written, landing, stagings } = harness();
        const land = landing("a1");
        queue.queueLanding(pressLanding());
        await flush();
        expect(only(queue)).toMatchObject({ state: "waiting", landing: true, repos: [] });
        expect(stagings).toEqual([]);

        // The land's own order: its message is owed before the land's queue is free, and asked for some time after.
        events.publish("landing.describing", { conversationId: "a1" });
        land.resolve(true);
        await flush();
        expect(stagings).toEqual([{ origin: "a1", view: undefined }]);
        expect(only(queue)).toMatchObject({ state: "waiting", repos: ["app"] });
        expect(only(queue)?.landing).toBeUndefined();
        expect(made).toEqual([]);

        written("a1", "feat: landed");
        await flush();
        expect(made).toEqual([{ view: undefined, repo: "app", message: "feat: landed", member: "ada@example.com" }]);
        expect(only(queue)?.state).toBe("committed");
    });

    test("commits a message written before the staging was done", async () => {
        const { queue, events, made, written, landing } = harness();
        const land = landing("a1");
        queue.queueLanding(pressLanding());
        events.publish("landing.describing", { conversationId: "a1" });
        written("a1", "feat: drafted ahead");
        expect(only(queue)?.state).toBe("waiting");
        land.resolve(true);
        await flush();
        expect(made.map((one) => one.message)).toEqual(["feat: drafted ahead"]);
    });

    test("with the reader's own message, waits for no other", async () => {
        const { queue, events, made, landing } = harness();
        const land = landing("a1");
        queue.queueLanding(pressLanding({ message: "chore: mine" }));
        events.publish("landing.describing", { conversationId: "a1" });
        land.resolve(true);
        await flush();
        expect(made.map((one) => one.message)).toEqual(["chore: mine"]);
        expect(only(queue)).toMatchObject({ state: "committed", message: "chore: mine" });
    });

    test("is withdrawn, staging nothing, when the land is refused", async () => {
        const { queue, made, landing, stagings } = harness();
        const land = landing("a1");
        queue.queueLanding(pressLanding({ message: "chore: mine" }));
        land.resolve(false);
        await flush();
        expect(stagings).toEqual([]);
        expect(made).toEqual([]);
        expect(only(queue)).toMatchObject({ state: "withdrawn", why: "not-landed" });
    });

    test("ends with nothing committed when the land brought nothing, or its message never comes", async () => {
        const empty = harness();
        empty.brought.clear();
        empty.queue.queueLanding(pressLanding());
        await flush();
        expect(only(empty.queue)).toMatchObject({ state: "refused", why: "nothing-staged" });

        const unwritten = harness();
        const land = unwritten.landing("a1");
        unwritten.queue.queueLanding(pressLanding());
        unwritten.events.publish("landing.describing", { conversationId: "a1" });
        land.resolve(true);
        await flush();
        // No model is set to write one: the drafting ends without having begun.
        unwritten.events.publish("landing.described", { conversationId: "a1", outcome: "withdrawn" });
        await flush();
        expect(unwritten.made).toEqual([]);
        expect(only(unwritten.queue)).toMatchObject({ state: "withdrawn", why: "unwritten" });
    });

    test("taken back or replaced while the work lands, stages and commits nothing", async () => {
        const { queue, made, landing, stagings } = harness();
        const land = landing("a1");
        queue.drop(queue.queueLanding(pressLanding({ message: "chore: mine" })).id);
        queue.queueLanding(pressLanding({ message: "chore: mine" }));
        queue.queue(press({ origin: "a2" }));
        land.resolve(true);
        await flush();
        expect(stagings).toEqual([]);
        expect(made).toEqual([]);
        expect(queue.list().map((one) => one.origin)).toEqual(["a2"]);
    });
});
