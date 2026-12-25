import type { GitView } from "@intentic/sandbox-contract/schemas/git/git-view";
import type { QueuedCommit } from "@intentic/sandbox-contract/schemas/git/queued-commit";
import { createDomainEvents } from "../../seams/domain-events.js";
import { type CommitDoor, createQueuedCommits, type DraftReading, QueuedCommitFiring, type QueueCommitRequest } from "./queued-commits.js";

// A commit pressed before its message exists: made by the sandbox the moment that conversation's message is written,
// whoever is looking, and never on another conversation's message; taken back by Cancel; withdrawn when the message
// never comes or the copy it was pressed in is discarded; refused, and said so, when a guard fails at that moment.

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
    const made: { view: GitView | undefined; repo: string; message: string; member: string | undefined }[] = [];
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
    test("waits while its own conversation's message is written, then commits every repository with it, signed for who pressed, in the copy it was pressed in", async () => {
        const { queue, made, written, state } = harness();
        queue.queue(press({ repos: ["root", "app"], view: { agent: "c1" } }));
        const heard = state.changes;
        expect(heard).toBeGreaterThan(0);
        written("a2", "feat: something else");
        await flush();
        expect([only(queue)?.state, made]).toEqual(["waiting", []]);

        written("a1", "fix: turn cleanup");
        await flush();
        const commit = { view: { agent: "c1" }, message: "fix: turn cleanup", member: "ada@example.com" };
        expect(made).toEqual([{ ...commit, repo: "root" }, { ...commit, repo: "app" }]);
        expect(only(queue)).toMatchObject({ state: "committed", message: "fix: turn cleanup" });
        expect(state.changes).toBeGreaterThan(heard);
        // Written before the press, it goes at once.
        queue.queue(press());
        await flush();
        expect(made).toHaveLength(3);
    });

    test("is withdrawn when the drafting ends with no message, or its copy or conversation is discarded, and dropped when taken back", async () => {
        const endings: [string, (at: ReturnType<typeof harness>) => unknown, QueuedCommit["why"]][] = [
            ["unwritten", ({ events }) => events.publish("landing.described", { conversationId: "a1", outcome: "failed" }), "unwritten"],
            ["copy", ({ events, copies }) => copies.delete("c1") && events.publish("conversations.forgotten", { ids: ["c1"] }), "gone"],
            ["conversation", ({ events, drafts }) => drafts.delete("a1") && events.publish("conversations.forgotten", { ids: ["a1"] }), "gone"],
            ["taken back", ({ queue }) => void queue.drop(only(queue)?.id ?? ""), undefined],
        ];
        for (const [, end, why] of endings) {
            const at = harness();
            at.queue.queue(press({ view: { agent: "c1" } }));
            end(at);
            at.written("a1", "fix: too late");
            await flush();
            expect(at.made).toEqual([]);
            expect(only(at.queue)?.why).toBe(why);
        }
    });

    test("is refused, and says why, over a conflict or nothing staged, and fails with git's own words", async () => {
        const refusals: [(at: ReturnType<typeof harness>) => unknown, Partial<QueuedCommit>][] = [
            [({ conflicted }) => conflicted.add("root"), { state: "refused", why: "conflicts" }],
            [({ staged }) => staged.clear(), { state: "refused", why: "nothing-staged" }],
            [({ state }) => (state.refuse = "hook declined: subject too long"), { state: "failed", reason: "hook declined: subject too long" }],
        ];
        for (const [arrange, ending] of refusals) {
            const at = harness();
            arrange(at);
            at.queue.queue(press());
            at.written("a1", "fix: refused");
            await flush();
            expect(only(at.queue)).toMatchObject(ending);
        }
    });

    test("cannot be taken back while committing, and its ending stays until put away", async () => {
        const { queue, state, written } = harness();
        const { promise, resolve: release } = Promise.withResolvers<void>();
        state.hold = promise;
        const queued = queue.queue(press());
        written("a1", "fix: slow");
        expect(only(queue)?.state).toBe("committing");
        expect(() => queue.drop(queued.id)).toThrow(QueuedCommitFiring);
        release();
        await flush();
        expect(only(queue)?.state).toBe("committed");
        expect(queue.drop(queued.id)).toBe(true);
        expect(queue.list()).toEqual([]);
    });

    test("a second press in the same copy replaces the first; one in another copy stands beside it", () => {
        const { queue } = harness();
        queue.queue(press());
        queue.queue(press({ origin: "a2" }));
        queue.queue(press({ view: { agent: "c1" } }));
        expect(queue.list().map((one) => [one.origin, one.view?.agent])).toEqual([["a2", undefined], ["a1", "c1"]]);
    });
});

describe("a commit pressed while the work is still landing", () => {
    const pressLanding = (message?: string) => ({ view: undefined, origin: "a1", message, by: "ada@example.com", member: "ada@example.com" });

    test("waits for the land, stages what it brought, and commits that once its message is written, before the staging or after", async () => {
        for (const early of [false, true]) {
            const { queue, events, made, written, landing, stagings } = harness();
            const land = landing("a1");
            queue.queueLanding(pressLanding());
            // The land's own order: its message is owed before the land's queue is free, and asked for some time after.
            events.publish("landing.describing", { conversationId: "a1" });
            if (early) {
                written("a1", "feat: landed");
            }
            await flush();
            expect(only(queue)).toMatchObject({ state: "waiting", landing: true, repos: [] });
            expect(stagings).toEqual([]);
            land.resolve(true);
            await flush();
            expect(stagings).toEqual([{ origin: "a1", view: undefined }]);
            if (!early) {
                expect(only(queue)).toMatchObject({ state: "waiting", repos: ["app"] });
                expect(only(queue)?.landing).toBeUndefined();
                written("a1", "feat: landed");
                await flush();
            }
            expect(made).toEqual([{ view: undefined, repo: "app", message: "feat: landed", member: "ada@example.com" }]);
        }
    });

    test("with the reader's own message, waits for no other", async () => {
        const { queue, events, made, landing } = harness();
        const land = landing("a1");
        queue.queueLanding(pressLanding("chore: mine"));
        events.publish("landing.describing", { conversationId: "a1" });
        land.resolve(true);
        await flush();
        expect(made.map((one) => one.message)).toEqual(["chore: mine"]);
    });

    test("ends with nothing committed when the land is refused, brings nothing, or its message never comes", async () => {
        const refused = harness();
        const land = refused.landing("a1");
        refused.queue.queueLanding(pressLanding("chore: mine"));
        land.resolve(false);
        await flush();
        expect(refused.stagings).toEqual([]);
        expect(only(refused.queue)).toMatchObject({ state: "withdrawn", why: "not-landed" });

        const empty = harness();
        empty.brought.clear();
        empty.queue.queueLanding(pressLanding());
        await flush();
        expect(only(empty.queue)).toMatchObject({ state: "refused", why: "nothing-staged" });

        const unwritten = harness();
        const landed = unwritten.landing("a1");
        unwritten.queue.queueLanding(pressLanding());
        unwritten.events.publish("landing.describing", { conversationId: "a1" });
        landed.resolve(true);
        await flush();
        // No model is set to write one: the drafting ends without having begun.
        unwritten.events.publish("landing.described", { conversationId: "a1", outcome: "withdrawn" });
        expect(only(unwritten.queue)).toMatchObject({ state: "withdrawn", why: "unwritten" });
        expect([refused.made, empty.made, unwritten.made]).toEqual([[], [], []]);
    });

    test("taken back or replaced while the work lands, stages and commits nothing", async () => {
        const { queue, made, landing, stagings } = harness();
        const land = landing("a1");
        queue.drop(queue.queueLanding(pressLanding("chore: mine")).id);
        queue.queueLanding(pressLanding("chore: mine"));
        queue.queue(press({ origin: "a2" }));
        land.resolve(true);
        await flush();
        expect([stagings, made]).toEqual([[], []]);
        expect(queue.list().map((one) => one.origin)).toEqual(["a2"]);
    });
});
