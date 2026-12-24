import type { InputParameter } from "@intentic/sandbox-contract/protocol/doors/input-parameters";
import type { Block } from "@intentic/sandbox-contract/schemas/blocks";
import { type BlockCaller, BlockRefused } from "./block-callers.js";
import { account, input, memoryBlocks, memoryBlocksFile, memoryInputLines, repository } from "./blocks-slice.testing.js";
import { inputsStore } from "./inputs-store.js";

/* Who may stop what, and for how long: an agent on the senders of its own inputs, for a while; the sandbox against many new
   senders at once; a person on anything. And what a block leaves alone: whoever works here, and what a person took up. */

const DAY = 24 * 60 * 60_000;
const START = Date.UTC(2026, 11, 24, 9);
const agent = (conversationId: string, outside = true): BlockCaller => ({ kind: "agent", conversationId, outside });
const person: BlockCaller = { kind: "person", email: "owner@example.com" };
const mallory = account(7);
const network = (value: string): InputParameter => ({ name: "web.network", value, what: "Network", size: "shared" });

const setup = (over: Parameters<typeof memoryBlocks>[0] = {}) => {
    const clock = { now: START };
    const stopped: string[] = [];
    const newcomers: Block[] = [];
    const blocks = memoryBlocks({
        now: () => clock.now,
        stop: async (conversationId) => {
            stopped.push(conversationId);
            return true;
        },
        newcomersStopped: (block) => void newcomers.push(block),
        ...over,
    });
    // One input as the daemon takes it: compared, and the conversation it opened when nothing stopped it.
    const arrives = async (id: string, parameters: InputParameter[], conversationId: string | undefined = `for-${id}`): Promise<Block | undefined> => {
        const block = await blocks.arrive(input(id, parameters, { at: clock.now }));
        if (block === undefined && conversationId !== undefined) {
            await blocks.taken([id], conversationId);
        }
        return block;
    };
    const flags = (conversationId: string, ref: { readonly name: string; readonly value: string }, kind: "spam" | "harmful" = "spam") =>
        blocks.flag(agent(conversationId), { all: [{ name: ref.name, value: ref.value }], kind, why: "Advertising." });
    return { blocks, clock, arrives, flags, stopped, newcomers };
};

const refusal = async (work: Promise<unknown>): Promise<string> => {
    const error = await work.then(
        () => undefined,
        (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(BlockRefused);
    return (error as BlockRefused).message;
};

test("a flagged account starts nothing any more, on any repository, until the block ends 30 days later", async () => {
    const { arrives, flags, clock, blocks } = setup();
    expect(await arrives("a", [mallory, repository])).toBeUndefined();
    const { block } = await flags("for-a", mallory);
    expect(block).toMatchObject({ kind: "spam", why: "Advertising.", on: { title: "Item a" }, by: { kind: "agent", conversationId: "for-a" }, endsAt: START + 30 * DAY });
    expect((await arrives("b", [mallory, { ...repository, value: "acme/api" }]))?.id).toBe(block.id);
    expect(await arrives("c", [account(8), repository])).toBeUndefined();
    expect(await blocks.list()).toMatchObject([{ id: block.id, stopped: 1 }]);
    clock.now += 30 * DAY;
    expect(await arrives("d", [mallory])).toBeUndefined();
});

test("a second offence after a block ran out stands until somebody lifts it", async () => {
    const { arrives, flags, clock } = setup();
    await arrives("a", [mallory]);
    await flags("for-a", mallory);
    clock.now += 31 * DAY;
    await arrives("b", [mallory]);
    expect((await flags("for-b", mallory)).block.endsAt).toBeUndefined();
});

test("a flag within a repository stops the account there alone", async () => {
    const { arrives, blocks } = setup();
    await arrives("a", [mallory, repository]);
    await blocks.flag(agent("for-a"), { all: [mallory, repository].map(({ name, value }) => ({ name, value })), kind: "spam", why: "Noise here." });
    expect(await arrives("b", [mallory, repository])).toMatchObject({ why: "Noise here." });
    expect(await arrives("c", [mallory, { ...repository, value: "acme/api" }])).toBeUndefined();
});

test("an agent flags only what its own conversation was given", async () => {
    const { arrives, flags } = setup();
    await arrives("a", [mallory]);
    await arrives("b", [account(8)]);
    // The words of the input named somebody else: no value of theirs is on this conversation's inputs.
    expect(await refusal(flags("for-a", account(8)))).toContain("No input came in as github.account=8 on what this conversation was given");
    expect(await refusal(flags("for-a", { name: "github.account", value: "999" }))).toContain("No input came in as");
});

test("nobody who works here is an agent's to block, whoever says so", async () => {
    const { arrives, flags, blocks } = setup({ worksHere: async ({ value }) => (value === "9" ? "a member of this sandbox" : undefined) });
    await arrives("a", [account(7, { trusted: "writes to acme/web" })]);
    expect(await refusal(flags("for-a", mallory))).toContain("works here: writes to acme/web");
    // Told on one input, it holds on another whose road did not say it: a webhook's call beside the board's item.
    await arrives("b", [mallory]);
    expect(await refusal(flags("for-b", mallory))).toContain("works here");
    await arrives("c", [account(9)]);
    expect(await refusal(flags("for-c", account(9)))).toContain("a member of this sandbox");
    expect(await blocks.flaggable("for-c")).toEqual([]);
});

test("a place alone is a person's to block", async () => {
    const { arrives, flags, blocks } = setup();
    await arrives("a", [mallory, repository]);
    expect(await refusal(flags("for-a", repository))).toContain("Only a person can block a whole place");
    await blocks.add(person, { all: [{ name: repository.name, value: repository.value }], kind: "spam", why: "Closed." });
    expect(await arrives("b", [account(8), repository])).toMatchObject({ why: "Closed." });
});

test("a value many share is tried on what arrived before, and blocked for a day", async () => {
    const { arrives, flags, clock } = setup({ spokenIn: (conversationId) => conversationId === "for-kept" });
    await arrives("kept", [account(1), network("office")]);
    await arrives("a", [mallory, network("office")]);
    expect(await refusal(flags("for-a", network("office")))).toContain("it would have stopped 1 inputs, 1 a person took up");
    await arrives("b", [mallory, network("farm")]);
    expect((await flags("for-b", network("farm"))).block.endsAt).toBe(clock.now + DAY);
});

test("the agents already on a flagged sender stop, but not one a person spoke in nor one that answers others too", async () => {
    const { arrives, flags, stopped, blocks } = setup({ spokenIn: (conversationId) => conversationId === "for-spoken" });
    await arrives("a", [mallory]);
    await arrives("other", [mallory]);
    await arrives("spoken", [mallory]);
    await arrives("shared-1", [mallory], "for-both");
    await arrives("shared-2", [account(8)], "for-both");
    await blocks.pressed(input("pressed", [mallory]), "for-pressed");
    const { stoppedAgents } = await flags("for-a", mallory);
    expect(stopped).toEqual(["for-other"]);
    expect(stoppedAgents).toBe(1);
});

test("a person's press is never stopped, and its agent may still flag whoever wrote it", async () => {
    const { flags, blocks } = setup();
    await blocks.pressed(input("a", [mallory]), "for-a");
    const { block } = await flags("for-a", mallory);
    await blocks.pressed(input("a", [mallory]), "for-a-2");
    expect((await blocks.list())[0]).toMatchObject({ id: block.id, stopped: 0 });
});

test("a commenter's own words are flagged as theirs, and never stop the issue's author", async () => {
    const { arrives, flags, blocks } = setup();
    await blocks.arrive(input("a", [account(1), repository], { others: [mallory] }));
    await blocks.taken(["a"], "for-a");
    await flags("for-a", mallory, "harmful");
    expect(await arrives("b", [account(1), repository])).toBeUndefined();
    expect(await blocks.stops([mallory])).toMatchObject({ all: [{ value: mallory.value }] });
});

test("forty accounts made to flood one service start a handful of agents, then nobody new does, and whoever wrote before still does", async () => {
    const { arrives, flags, newcomers, clock, blocks } = setup();
    await arrives("regular", [account(1)]);
    clock.now += 2 * DAY;
    let started = 0;
    for (let each = 0; each < 40; each += 1) {
        clock.now += 1_500;
        const id = `flood-${each}`;
        if ((await arrives(id, [account(1_000 + each)])) === undefined) {
            started += 1;
            await flags(`for-${id}`, account(1_000 + each));
        }
    }
    expect(started).toBe(5);
    expect(newcomers).toMatchObject([{ kind: "newcomers", newcomers: { service: "github" }, by: { kind: "sandbox" }, endsAt: expect.any(Number) }]);
    expect(await arrives("regular-again", [account(1)])).toBeUndefined();
    expect(await arrives("newcomer-who-writes-here", [account(2, { trusted: "writes to acme/web" })])).toBeUndefined();
    // Another service is not shut for it.
    expect(await arrives("chat", [{ name: "slack.sender", value: "U1", what: "Slack sender", size: "one" }])).toBeUndefined();
    const [flood] = await blocks.list();
    expect(flood?.kind).toBe("newcomers");
    await blocks.lift(person, flood!.id);
    expect(await arrives("newcomer", [account(3)])).toBeUndefined();
});

test("a mailbox's everyday spam shuts nobody out: most of its new senders are no abuse", async () => {
    const { arrives, flags, newcomers } = setup();
    for (let each = 0; each < 12; each += 1) {
        await arrives(`honest-${each}`, [account(100 + each)]);
    }
    for (let each = 0; each < 6; each += 1) {
        await arrives(`spam-${each}`, [account(200 + each)]);
        await flags(`for-spam-${each}`, account(200 + each));
    }
    expect(newcomers).toEqual([]);
});

test("who may lift a block: its own agent, another agent whose turn read nothing from outside, and a person", async () => {
    const { arrives, flags, blocks } = setup();
    const flagged = async (id: string, who: InputParameter): Promise<string> => {
        await arrives(id, [who]);
        return (await flags(`for-${id}`, who)).block.id;
    };
    await blocks.lift(agent("for-a"), await flagged("a", account(1)));
    const second = await flagged("b", account(2));
    expect(await refusal(blocks.lift(agent("elsewhere"), second))).toContain("read something from outside");
    await blocks.lift(agent("elsewhere", false), second);
    const mine = await blocks.add(person, { all: [{ name: "github.account", value: "3" }], kind: "harmful", why: "Known." });
    expect(await refusal(blocks.lift(agent("elsewhere", false), mine.id))).toContain("A person made this block");
    await blocks.lift(person, mine.id);
    expect(await blocks.list()).toEqual([]);
});

test("what a person lifted, no agent blocks again for 30 days", async () => {
    const { arrives, flags, blocks, clock } = setup();
    await arrives("a", [mallory]);
    await blocks.lift(person, (await flags("for-a", mallory)).block.id);
    await arrives("b", [mallory]);
    expect(await refusal(flags("for-b", mallory))).toContain("A person lifted this block");
    clock.now += 31 * DAY;
    await arrives("c", [mallory]);
    expect((await flags("for-c", mallory)).standing).toBe(false);
});

test("a person keeps a block, or makes one on somebody who works here", async () => {
    const { arrives, flags, blocks } = setup();
    await arrives("a", [mallory]);
    const { block } = await flags("for-a", mallory);
    expect((await blocks.keep(block.id)).endsAt).toBeUndefined();
    await blocks.add(person, { all: [{ name: "github.account", value: "9" }], kind: "harmful", why: "Left the company." });
    expect(await arrives("b", [account(9, { trusted: "writes to acme/web" })])).toMatchObject({ kind: "harmful" });
});

test("work that waited is asked about again: a blocked sender's lines go, the others' stay", async () => {
    const { blocks, flags } = setup();
    const line = (id: string, author: string) =>
        JSON.stringify({ provider: "slack", type: "message", id, channelId: "c1", author: { id: author, name: author }, content: `from ${author}`, timestamp: new Date(START).toISOString() });
    const sender = (id: string): InputParameter => ({ name: "slack.sender", value: id, what: "Slack sender", size: "one" });
    // The id an input goes by has its sender's mark behind the message's own.
    await blocks.arrive(input("slack:m1:aaaaaaaa", [sender("U1")]));
    await blocks.arrive(input("slack:m2:bbbbbbbb", [sender("U2")]));
    await blocks.arrive(input("slack:m0:aaaaaaaa", [sender("U1")]));
    await blocks.taken(["slack:m0:aaaaaaaa"], "for-m0");
    const both = ["slack:m1:aaaaaaaa", "slack:m2:bbbbbbbb"];
    const payload = [line("m1", "U1"), line("m2", "U2")].join("\n");
    expect(await blocks.still(both, payload)).toEqual({ stoppedBy: undefined, inputs: both, payload });
    const { block } = await flags("for-m0", sender("U1"));
    expect(await blocks.still(both, payload)).toEqual({ stoppedBy: undefined, inputs: ["slack:m2:bbbbbbbb"], payload: line("m2", "U2") });
    expect((await blocks.still(["slack:m1:aaaaaaaa"], line("m1", "U1"))).stoppedBy?.id).toBe(block.id);
    // The message is kept, so whoever lifts the block can still have it answered.
    expect((await blocks.lift(person, block.id)).stopped.map(({ id }) => id)).toEqual(["m1"]);
});

test("a message a chosen id repeats takes nothing from the first: its sender is part of what it is recorded as", async () => {
    const { blocks, flags, arrives } = setup();
    await arrives("mail:<same@id>:aaaaaaaa", [account(1)], "for-first");
    await arrives("mail:<same@id>:bbbbbbbb", [mallory], "for-second");
    await flags("for-second", mallory);
    expect((await blocks.inputsSeen({ conversationId: "for-first", limit: 10 })).map(({ stoppedBy }) => stoppedBy)).toEqual([undefined]);
    expect(await blocks.stops([account(1)])).toBeUndefined();
});

test("what arrived is read back after a restart, and forgotten 30 days on", async () => {
    const lines = memoryInputLines();
    const kept = memoryBlocksFile();
    const clock = { now: START };
    const boot = () => memoryBlocks({ blocks: kept, inputs: inputsStore(lines), now: () => clock.now });
    const before = boot();
    await before.arrive(input("a", [mallory], { at: START }));
    await before.taken(["a"], "for-a");
    const after = boot();
    const { block } = await after.flag(agent("for-a"), { all: [{ name: mallory.name, value: mallory.value }], kind: "spam", why: "Again." });
    expect((await boot().stops([mallory]))?.id).toBe(block.id);
    clock.now += 31 * DAY;
    const later = boot();
    await later.expire();
    expect(await later.inputsSeen({ limit: 10 })).toEqual([]);
    expect(await boot().inputsSeen({ limit: 10 })).toEqual([]);
});
