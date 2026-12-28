import type { TurnSpeaker } from "@intentic/sandbox-contract/schemas/speaker";
import { beginTurn } from "../../../conversations/actor/conversation-actors.testing.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { opt } from "../../../opt.js";
import { quietHalted } from "./halt-quiet.js";

// What could still wake a conversation once it is cancelled, where a turn it held waits set aside with a message the door
// turned away (conversations/actor/turn-failure.ts): taking that message back holds the turn again, so a cancel takes it.

const T0 = 1_800_000_000_000;
const logger = { info: () => undefined, warn: () => undefined };
const PERSON: TurnSpeaker = { kind: "person", email: "ada@example.com" };

// c1 held on a spent allowance, `speaker`'s turn, then a person's message turned away for memory over it.
const setAside = async (speaker?: TurnSpeaker) => {
    const { agents, conversations } = memoryFleet();
    await agents.init();
    const turn = (prompt: string) => ({ conversationId: "c1", prompt, isolated: true, profile: { agent: "claude", harness: "native" } }) as const;
    await beginTurn(conversations, turn("Review the audit"), T0);
    conversations.send("c1", { kind: "frame", frame: { kind: "error", code: "rate_limit", message: "spent", autoResume: "scheduled", held: { ran: false } } });
    conversations.send("c1", { kind: "turn-held", held: { input: { conversationId: "c1", prompt: "Review the audit", ...opt("speaker", speaker) }, reason: "limit", ran: false } });
    await conversations.send("c1", { kind: "settle" }, T0 + 1).settled;
    await beginTurn(conversations, turn("And the docs"), T0 + 2);
    conversations.send("c1", { kind: "resume-superseded" });
    conversations.send("c1", { kind: "frame", frame: { kind: "error", code: "sandbox-memory-low", message: "The sandbox is short of memory." } });
    await conversations.send("c1", { kind: "settle" }, T0 + 3).settled;
    const item = { id: "m-1", voice: "person" as const, queuedAt: T0, turn: { conversationId: "c1", prompt: "And the docs" } };
    await conversations.send("c1", { kind: "queue-returned", items: [item] }).settled;
    expect(conversations.state("c1")?.resume.setAside).toMatchObject({ reason: "limit", input: { prompt: "Review the audit" } });
    const takeBack = () => conversations.send("c1", { kind: "queue-removed", id: "m-1", revision: conversations.queued("c1").items[0]?.revision ?? -1 }).settled;
    return { conversations, takeBack };
};

test("a cancel takes an agent's turn set aside with a refused message, so taking that message back runs nothing", async () => {
    const { conversations, takeBack } = await setAside();
    expect(await quietHalted({ conversations, logger }, "c1", "agent")).toMatchObject({ rerun: true, words: 0 });
    await takeBack();
    expect(conversations.state("c1")?.resume).toMatchObject({ held: undefined, setAside: undefined });
});

test("a cancel leaves a person's own there, as it leaves their held turn", async () => {
    const { conversations, takeBack } = await setAside(PERSON);
    expect(await quietHalted({ conversations, logger }, "c1", "agent")).toMatchObject({ rerun: false, promise: false });
    await takeBack();
    expect(conversations.state("c1")?.resume.held).toMatchObject({ input: { prompt: "Review the audit" } });
});
