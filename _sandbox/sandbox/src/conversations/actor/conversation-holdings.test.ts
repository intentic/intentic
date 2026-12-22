import { memoryFleet } from "../registry/agents-registry.testing.js";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { BeginTurn } from "./conversation-decide.js";
import { beginTurn } from "./conversation-actors.testing.js";
import { carryingOn, claimRun, expectTurn, freeRun, type Holding, type LiveRun, turnBegun, turnComing, turnRunOf } from "./conversation-holdings.js";

// What a conversation holds beside its state, through the registry every door files into: each item is found by its
// id alone, sits with its holder, and leaves with the holder's dispose, or with the dispose of the conversation it is
// about, and with nobody else's.

const CARDS: Holding<string> = { name: "cards" };

describe("holdings", () => {
    test("file an item under its holder, find it by id alone, and list a holder's own in the order held", () => {
        const { conversations } = memoryFleet();
        const cards = conversations.holdings(CARDS);
        cards.hold("c1", "r-1", "first");
        cards.hold("c2", "r-2", "other");
        cards.hold("c1", "r-3", "second");

        expect(cards.get("r-3")).toBe("second");
        expect(cards.holder("r-2")).toBe("c2");
        expect(cards.of("c1")).toEqual(["first", "second"]);
        expect(cards.entries()).toEqual([
            ["r-1", "first"],
            ["r-2", "other"],
            ["r-3", "second"],
        ]);
    });

    test("keep an item no conversation holds in the bucket, found by id and named by no holder", () => {
        const { conversations } = memoryFleet();
        const cards = conversations.holdings(CARDS);
        cards.hold(undefined, "r-loose", "plan");

        expect(cards.get("r-loose")).toBe("plan");
        expect(cards.has("r-loose")).toBe(true);
        expect(cards.holder("r-loose")).toBeUndefined();
        expect(cards.drop("r-loose")).toBe(true);
        expect(cards.has("r-loose")).toBe(false);
        expect(cards.drop("r-loose")).toBe(false);
    });

    test("move an item to its new holder when it is held again, and to the end of the order", () => {
        const { conversations } = memoryFleet();
        const cards = conversations.holdings(CARDS);
        cards.hold("c1", "r-1", "one");
        cards.hold("c1", "r-2", "two");
        cards.hold("c2", "r-1", "moved");

        expect(cards.of("c1")).toEqual(["two"]);
        expect(cards.of("c2")).toEqual(["moved"]);
        expect(cards.entries().map(([id]) => id)).toEqual(["r-2", "r-1"]);
    });

    test("keep two kinds apart even under one id", () => {
        const { conversations } = memoryFleet();
        const seats: Holding<number> = { name: "seats" };
        conversations.holdings(CARDS).hold("c1", "c1", "card");
        conversations.holdings(seats).hold("c1", "c1", 2);

        expect(conversations.holdings(CARDS).get("c1")).toBe("card");
        expect(conversations.holdings(seats).get("c1")).toBe(2);
    });

    test("clear every item of one kind, the bucket's too, and no other kind's", () => {
        const { conversations } = memoryFleet();
        const seats: Holding<number> = { name: "seats" };
        conversations.holdings(CARDS).hold("c1", "r-1", "card");
        conversations.holdings(CARDS).hold(undefined, "r-2", "loose");
        conversations.holdings(seats).hold("c1", "c1", 1);

        conversations.holdings(CARDS).clear();

        expect(conversations.holdings(CARDS).entries()).toEqual([]);
        expect(conversations.holdings(seats).entries()).toEqual([["c1", 1]]);
    });
});

describe("disposal of what conversations hold", () => {
    test("takes the holder's items and those about it, lets their owners go of each, and leaves the rest", async () => {
        const { conversations } = memoryFleet();
        const letGo: string[] = [];
        const children: Holding<string> = { name: "children", dropped: (child) => letGo.push(child) };
        const kids = conversations.holdings(children);
        // The parent's record of the child (about it), the child's own record of a grandchild, and a cousin's.
        kids.hold("parent", "child", "child of parent", "child");
        kids.hold("child", "grandchild", "child of child", "grandchild");
        kids.hold("other", "cousin", "child of other", "cousin");
        conversations.holdings(CARDS).hold(undefined, "r-loose", "loose card");

        await conversations.dispose(["child"]);

        expect(kids.entries()).toEqual([["cousin", "child of other"]]);
        expect(letGo).toEqual(["child of parent", "child of child"]);
        expect(conversations.traces("child")).toEqual([]);
        // The bucket answers to no dispose.
        expect(conversations.holdings(CARDS).get("r-loose")).toBe("loose card");
    });

    test("names what still holds anything of a conversation's until it is disposed", async () => {
        const { conversations } = memoryFleet();
        conversations.holdings(CARDS).hold("c2", "r-1", "about c1", "c1");

        expect(conversations.traces("c1")).toEqual(["cards"]);
        expect(conversations.traces("c2")).toEqual(["actor", "cards"]);

        await conversations.dispose(["c1"]);

        expect(conversations.traces("c1")).toEqual([]);
        expect(conversations.traces("c2")).toEqual(["actor"]);
    });
});

// A turn the sandbox has on its way to a conversation reads `resuming` on its card from the mover's mark to the turn's
// begin, and a mark given back with no turn begun tells the card again.

const turn = (over: Partial<BeginTurn> = {}): BeginTurn => ({
    conversationId: "c1",
    isolated: true,
    prompt: "Wait for CI",
    profile: { agent: "claude", harness: "native" },
    ...over,
});

const atRest = async () => {
    const fleet = memoryFleet();
    await fleet.agents.init();
    await beginTurn(fleet.conversations, turn(), 1_000);
    await fleet.conversations.send("c1", { kind: "frame", frame: { kind: "error", message: "Provider refused." } }).settled;
    await fleet.conversations.send("c1", { kind: "settle" }, 1_100).settled;
    const frames: AgentSummary[][] = [];
    fleet.agents.subscribe((agents) => frames.push(agents));
    return { fleet, frames, status: () => fleet.agents.get("c1")?.status };
};

describe("a turn on its way", () => {
    it("reads resuming over the ending it answers, and every mark goes the moment the turn begins", async () => {
        const { fleet, status } = await atRest();
        expect(status()).toBe("error");

        const watch = expectTurn(fleet.conversations, "c1", "watch");
        expectTurn(fleet.conversations, "c1", "child-report", "sub-1");
        expect(status()).toBe("resuming");
        await beginTurn(fleet.conversations, turn(), 2_000);

        expect(turnComing(fleet.conversations, "c1")).toBe(false);
        expect(status()).toBe("running");
        // Given back after the begin took it: nothing to tell.
        watch();
        expect(status()).toBe("running");
    });

    it("tells the card its ending again once the last mark goes with no turn begun, and not before", async () => {
        const { fleet, frames, status } = await atRest();
        const first = expectTurn(fleet.conversations, "c1", "booked");
        const second = expectTurn(fleet.conversations, "c1", "queued");

        first();
        expect(frames.slice(1)).toEqual([]);
        expect(status()).toBe("resuming");
        second();

        expect(frames.slice(1).map((frame) => frame.find((agent) => agent.id === "c1")?.status)).toEqual(["error"]);
        expect(status()).toBe("error");
    });

    it("gives its mark back however the work under it ends", async () => {
        const { fleet, status } = await atRest();
        await expect(
            carryingOn(fleet.conversations, "c1", "held-rerun", async () => {
                expect(status()).toBe("resuming");
                throw new Error("the start threw");
            }),
        ).rejects.toThrow("the start threw");
        expect(status()).toBe("error");
    });

});

describe("a claimed run", () => {
    // Only what the claim and the fleet's reads ask of one.
    const run = (id: string): LiveRun => ({ id, expired: () => false }) as unknown as LiveRun;

    it("reads resuming until its turn begins, and its ending again if it ends without one", async () => {
        const { fleet, status } = await atRest();
        const first = run("run-1");
        expect(claimRun(fleet.conversations, "c1", first)).toBe("claimed");
        expect(status()).toBe("resuming");
        freeRun(fleet.conversations, "c1", first);
        expect(status()).toBe("error");

        expect(claimRun(fleet.conversations, "c1", run("run-2"))).toBe("claimed");
        await beginTurn(fleet.conversations, turn(), 3_000);
        expect(status()).toBe("running");
    });

    it("holds the conversation until it has unwound, after its turn has settled: the next is refused and takes nothing", async () => {
        const { fleet, status } = await atRest();
        const first = run("run-1");
        claimRun(fleet.conversations, "c1", first);
        await beginTurn(fleet.conversations, turn(), 3_000);
        await fleet.conversations.send("c1", { kind: "settle" }, 3_100).settled;

        expect(status()).toBe("idle");
        expect(fleet.conversations.turnInFlight("c1")).toBe(true);
        expect(claimRun(fleet.conversations, "c1", run("run-2"))).toBe("busy");
        expect(turnRunOf(fleet.conversations, "c1")).toBe(first);

        freeRun(fleet.conversations, "c1", first);
        expect(claimRun(fleet.conversations, "c1", run("run-2"))).toBe("claimed");
    });

    it("lends its turn's stop and steering until it has unwound, and no further", async () => {
        const { fleet } = await atRest();
        const first = run("run-1");
        claimRun(fleet.conversations, "c1", first);
        await beginTurn(fleet.conversations, turn(), 3_000);
        fleet.conversations.registerTurn("c1", { abort: () => undefined });
        await fleet.conversations.send("c1", { kind: "settle" }, 3_100).settled;
        expect(fleet.conversations.abort("c1")).toBe(true);
        freeRun(fleet.conversations, "c1", first);
        expect(fleet.conversations.abort("c1")).toBe(false);
    });

    it("is waited for until its turn begins, or until it ends without one", async () => {
        const { fleet } = await atRest();
        const unwound = Promise.withResolvers<void>();
        const first = { ...run("run-1"), waitUntilFinished: () => unwound.promise };
        const heard: string[] = [];
        await turnBegun(fleet.conversations, "c1");
        claimRun(fleet.conversations, "c1", first);
        const begun = turnBegun(fleet.conversations, "c1").then(() => heard.push("begun"));
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(heard).toEqual([]);
        await beginTurn(fleet.conversations, turn(), 3_000);
        await begun;
        expect(heard).toEqual(["begun"]);

        await fleet.conversations.send("c1", { kind: "settle" }, 3_100).settled;
        freeRun(fleet.conversations, "c1", first);
        claimRun(fleet.conversations, "c1", first);
        const ended = turnBegun(fleet.conversations, "c1");
        await fleet.conversations.dispose(["c1"]);
        unwound.resolve();
        await ended;
    });

    it("whose conversation was disposed under it brings no actor back as it ends", async () => {
        const { fleet } = await atRest();
        const first = run("run-1");
        claimRun(fleet.conversations, "c1", first);
        await fleet.conversations.dispose(["c1"]);
        freeRun(fleet.conversations, "c1", first);
        expect(fleet.conversations.state("c1")).toBeUndefined();
    });
});
