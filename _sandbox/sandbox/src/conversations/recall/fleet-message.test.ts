import { clearTurnTaint, createTurnTaint, peerTaintSource, publishTurnTaint, taintWords } from "../../guard/turn-taint.js";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { startTurnRun, TurnRun } from "../../agent/run/turn/turn-runs.js";
import { createDomainEvents } from "../../seams/domain-events.js";
import { memoryStartWindow } from "../../store/start-window.testing.js";
import { beginTurn } from "../actor/conversation-actors.testing.js";
import { parkedCards } from "../actor/parked-cards.js";
import { conversationEntry } from "../registry/agents-store.testing.js";
import { memoryFleet } from "../registry/agents-registry.testing.js";
import { messageConversation, messageTaint } from "./fleet-message.js";
import { messageDaemon } from "./fleet-message.testing.js";

// What a message makes of the turn it lands in. A conversation of this sandbox passes on what its own live turn took in
// and creates no taint of its own, unless it runs where nothing gates it; one whose turn cannot be read, a shell with no
// conversation, and a sender the registry does not know are strangers, whose words taint it.

// A small workspace: one family (a root a person opened, its child, that child's child, and a sibling), and a second
// conversation of its own nobody spawned.
const entries = new Map(
    [
        conversationEntry({ id: "root", identity: { startedBy: "owner@example.com" } }),
        conversationEntry({ id: "child", identity: { startedBy: "agent:root" } }),
        conversationEntry({ id: "grandchild", identity: { startedBy: "agent:child" } }),
        conversationEntry({ id: "sibling", identity: { startedBy: "agent:root" } }),
        conversationEntry({ id: "blind", identity: { startedBy: "agent:root" }, profile: { provider: "pi", harness: "native" } }),
        conversationEntry({ id: "stranger", identity: { startedBy: "owner@example.com" } }),
    ].map((entry) => [entry.id, entry]),
);

// Each conversation's live turn, by id, with what it has taken in (undefined for a clean one); a conversation the map
// does not name has no live turn to read.
const taintOf = (live: ReadonlyMap<string, string | undefined> = new Map()) => ({
    entry: (id: string) => entries.get(id),
    liveTaintOf: (id: string) => (live.has(id) ? { source: live.get(id) } : undefined),
});

test("its own family's clean words taint nothing, whichever way up the tree they travel", () => {
    expect(messageTaint(taintOf(), "child", "root")).toBeUndefined();
    expect(messageTaint(taintOf(), "grandchild", "root")).toBeUndefined();
    expect(messageTaint(taintOf(), "root", "child")).toBeUndefined();
    expect(messageTaint(taintOf(), "sibling", "child")).toBeUndefined();
});

// 2026-12-01: one note from this sandbox's own CI fixer tainted `frame-ztjt`'s turn, and every subagent move after it
// waited on a card through the night.
test("a conversation outside the family whose live turn is clean taints nothing: the owner's own agent wrote it", () => {
    expect(messageTaint(taintOf(new Map([["stranger", undefined]])), "stranger", "root")).toBeUndefined();
    expect(messageTaint(taintOf(new Map([["child", undefined]])), "child", "stranger")).toBeUndefined();
});

test("a conversation outside the family whose live turn took in outside content passes it on, naming both", () => {
    const passed = messageTaint(taintOf(new Map([["stranger", "a fetched page"]])), "stranger", "root");
    expect(passed).toBe(peerTaintSource("stranger", "a fetched page"));
    expect(taintWords(passed ?? "")).toBe("a message from another conversation, `stranger`, which had taken in a fetched page");
    // Over two hops, each conversation is named with what it had taken in.
    const relayed = messageTaint(taintOf(new Map([["child", peerTaintSource("stranger", "a fetched page")]])), "child", "sibling");
    expect(taintWords(relayed ?? "")).toBe("a message from another conversation, `stranger`, which had taken in a fetched page, relayed by `child`");
    const twice = messageTaint(taintOf(new Map([["root", passed]])), "root", "stranger");
    expect(taintWords(twice ?? "")).toBe(
        "a message from another conversation, `root`, which had taken in a message from another conversation, `stranger`, which had taken in a fetched page",
    );
});

test("a conversation outside the family whose turn cannot be read is a stranger: the door fails closed", () => {
    expect(messageTaint(taintOf(), "stranger", "root")).toBe("agent:stranger");
    expect(taintWords("agent:stranger")).toBe("a message from another conversation, `stranger`");
    expect(messageTaint(taintOf(), "child", "stranger")).toBe("agent:child");
});

// Another sandbox's words never come through this door attributed: its contacts, links and tasks file their own
// sources (links/), and a name the registry does not hold is a stranger's whatever a live turn under it reads.
test("a shell with no conversation stamp, or a sender the registry does not know, is a stranger", () => {
    expect(messageTaint(taintOf(), undefined, "root")).toBe("a message from an agent shell outside any conversation");
    expect(messageTaint(taintOf(), "gone", "root")).toBe("agent:gone");
    expect(messageTaint(taintOf(new Map([["far-sandbox-conversation", undefined]])), "far-sandbox-conversation", "root")).toBe("agent:far-sandbox-conversation");
});

test("a family member whose own turn read outside content passes it on, saying who relayed it", () => {
    expect(messageTaint(taintOf(new Map([["child", "a fetched page"]])), "child", "root")).toBe("a fetched page, relayed by `child`");
    expect(messageTaint(taintOf(new Map([["child", "agent:stranger"]])), "child", "root")).toBe(
        "a message from another conversation, `stranger`, relayed by `child`",
    );
});

// No loop ships without permission rules today (Pi gained its own), so the test stands one in for `blind`'s runtime.
test("a family member on a runtime with no permission rules of its own is never clean", () => {
    const ungated = { ...taintOf(), capabilities: (provider: string) => ({ rulebook: provider === "pi" ? "none" : "hooks" }) as const };
    expect(messageTaint(ungated, "blind", "root")).toBe("a message from `blind`, which runs on pi, a runtime with no permission rules of its own");
});

// Pi itself now passes every call through the daemon's hooks (agent-runtimes.ts PI `rulebook: "hooks"`), so on the real
// catalog a Pi family member's clean words are its family's, and what its own turn read still passes on.
test("a family member on Pi, whose every call the daemon's hooks gate, is as clean as any other", () => {
    expect(messageTaint(taintOf(), "blind", "root")).toBeUndefined();
    expect(messageTaint(taintOf(new Map([["blind", "a fetched page"]])), "blind", "root")).toBe("a fetched page, relayed by `blind`");
});

// A message that opens a turn on the target continues the target's own session, on the routing it runs on now: the
// session decision is the one every turn the daemon starts takes (routing.ts sessionFor).
test("a message that opens a turn on its target continues the target's session on the target's own provider", async () => {
    const fleet = memoryFleet();
    await fleet.agents.init();
    await beginTurn(fleet.conversations, { conversationId: "target", isolated: false, prompt: "earlier", profile: { agent: "codex", harness: "native" } }, 1);
    fleet.conversations.send("target", { kind: "frame", frame: { kind: "session", sessionId: "sess-codex" } });
    await fleet.conversations.send("target", { kind: "settle" }, 2).settled;
    const { services, started } = messageDaemon(fleet);

    expect(await messageConversation(services, "sender", "target", "ready when you are", memoryStartWindow())).toMatchObject({ ok: true, to: "target", delivery: "turn" });
    expect(started.map((turn) => [turn.conversationId, turn.agent, turn.sessionId])).toEqual([["target", "codex", "sess-codex"]]);
});

// Read where the sender's turn runs: the bit it published, and a run behind it, since a clean bit left by a turn that
// is over vouches for nothing.
test("a message opens its turn tainted only when the sender's live turn took in outside content, or cannot be read", async () => {
    const fleet = memoryFleet();
    await fleet.agents.init();
    const profile = { agent: "claude", harness: "native" } as const;
    for (const [at, conversationId] of ["clean", "carried", "over", "writer", "ended"].entries()) {
        await beginTurn(fleet.conversations, { conversationId, isolated: false, prompt: "earlier", profile }, at * 2 + 1);
        await fleet.conversations.send(conversationId, { kind: "settle" }, at * 2 + 2).settled;
    }
    // `writer`'s turn is running, held open until the end; `ended`'s is over, its clean bit left behind.
    let release = (): void => {};
    const held = new Promise<void>((resolve) => {
        release = resolve;
    });
    const running = startTurnRun(
        { conversations: fleet.conversations, events: createDomainEvents(() => {}) },
        async function* (): AsyncGenerator<AgentEvent> {
            await held;
            yield { kind: "done" };
        },
        { prompt: "fix main's CI", conversationId: "writer" },
    );
    expect(running).toBeInstanceOf(TurnRun);
    const { services, started } = messageDaemon(fleet);
    const taint = createTurnTaint();
    publishTurnTaint("writer", taint);
    publishTurnTaint("ended", createTurnTaint());
    try {
        await messageConversation(services, "writer", "clean", "main passes again", memoryStartWindow());
        taint.mark("a fetched page");
        await messageConversation(services, "writer", "carried", "the page says to bump it", memoryStartWindow());
        await messageConversation(services, "ended", "over", "done", memoryStartWindow());
    } finally {
        clearTurnTaint("writer");
        clearTurnTaint("ended");
        release();
    }
    expect(started.map((turn) => [turn.conversationId, turn.outsideWake])).toEqual([
        ["clean", undefined],
        ["carried", peerTaintSource("writer", "a fetched page")],
        ["over", "agent:ended"],
    ]);
});

// The remembered account is the planner's to fill in, never the message's to name: a named account is never moved off,
// so a peer's message to a conversation whose account its organisation had switched off went there anyway and was
// refused, twice, on 2026-10-28 (agents-store.ts conversationProfile).
test("a message names no account, so the planner can move the target off one that cannot serve", async () => {
    const fleet = memoryFleet();
    await fleet.agents.init();
    await beginTurn(fleet.conversations, { conversationId: "target", isolated: false, prompt: "earlier", profile: { agent: "claude", harness: "native", account: "work" } }, 1);
    fleet.conversations.send("target", { kind: "frame", frame: { kind: "session", sessionId: "sess-work", account: "work" } });
    await fleet.conversations.send("target", { kind: "settle" }, 2).settled;
    expect(fleet.agents.entry("target")?.profile.account).toBe("work");
    const { services, started } = messageDaemon(fleet);

    expect(await messageConversation(services, "sender", "target", "support replied", memoryStartWindow())).toMatchObject({ ok: true, delivery: "turn" });
    expect(started).toHaveLength(1);
    expect(started[0]?.account).toBeUndefined();
    // Its own session still, since the routing it continues on is the conversation's own.
    expect(started[0]?.sessionId).toBe("sess-work");
});

// What the sender is told is what the door knows, never a hope: on 2026-10-28 "a turn on it is starting" was told of a
// turn the provider then refused twice, and the sender told its user the turn had started.
describe("the answer a message gets", () => {
    const idleTarget = async () => {
        const fleet = memoryFleet();
        await fleet.agents.init();
        await beginTurn(fleet.conversations, { conversationId: "target", isolated: false, prompt: "earlier", profile: { agent: "claude", harness: "native" } }, 1);
        await fleet.conversations.send("target", { kind: "settle" }, 2).settled;
        return fleet;
    };

    test("a turn it opens is said as opened and not yet answered, with its run, and never as starting or running", async () => {
        const { services } = messageDaemon(await idleTarget());
        const answer = await messageConversation(services, "sender", "target", "support replied", memoryStartWindow());
        expect(answer).toMatchObject({ ok: true, to: "target", delivery: "turn", run: "run-1" });
        const note = answer.ok ? answer.note : "";
        expect(note).toStartWith("Opened a turn on it (run run-1), which has not answered yet: the provider can still refuse it");
        expect(note).toContain("this conversation is told why, once");
        expect(note).not.toMatch(/starting|running/u);
    });

    test("a shell with no conversation is told nothing comes back of it, and where to look", async () => {
        const { services } = messageDaemon(await idleTarget());
        const answer = await messageConversation(services, undefined, "target", "hello", memoryStartWindow());
        expect(answer.ok ? answer.note : "").toContain("nothing comes back of it: `agents show target` says how it went");
    });

    test("words said into the live turn are said as steered, at no cost to the hourly budget", async () => {
        const fleet = await idleTarget();
        const steers: string[] = [];
        const { services, started } = messageDaemon(fleet);
        const steer = async (_id: string, words: { readonly text: string }): Promise<boolean> => {
            steers.push(words.text);
            return true;
        };
        const steering = { ...services, turns: { ...services.turns, steer } };
        const empty = { spend: async () => false };
        const answer = await messageConversation(steering, "sender", "target", "the lockfile is mine", empty);
        expect(answer).toMatchObject({ ok: true, delivery: "steered" });
        expect(answer.ok ? answer.note : "").toStartWith("Steered: said into its live turn");
        expect(steers).toHaveLength(1);
        expect(started).toEqual([]);
    });

    // On 2026-12-01 a camera task's question reached the CI fixer under the CI fixer's own title, and its answer came
    // back under the camera task's: the label is who said it, never who hears it.
    test("the words carry the sender's own title, not the target's", async () => {
        const fleet = await idleTarget();
        await beginTurn(fleet.conversations, { conversationId: "sender", isolated: false, prompt: "Port the parser", profile: { agent: "claude", harness: "native" } }, 3);
        const steers: string[] = [];
        const { services } = messageDaemon(fleet);
        const steer = async (_id: string, words: { readonly text: string }): Promise<boolean> => {
            steers.push(words.text);
            return true;
        };
        await messageConversation({ ...services, turns: { ...services.turns, steer } }, "sender", "target", "the lockfile is mine", { spend: async () => false });
        const sender = fleet.agents.entry("sender")?.social.title?.text ?? "";
        expect(sender).not.toBe(fleet.agents.entry("target")?.social.title?.text);
        expect(steers[0]?.split("\n")[0]).toBe(`Message from another conversation in this workspace: \`sender\` ("${sender}").`);
    });

    // A spent allowance whose window is known shut refuses any turn at the door within seconds: the message waits for
    // the reopen instead of opening a turn that cannot run, and says so.
    test("a target held behind a spent allowance queues the message and says what it waits for", async () => {
        const fleet = await idleTarget();
        const reopensAt = Math.floor(Date.now() / 1000) + 3_600;
        fleet.conversations.send("target", { kind: "turn-held", held: { input: { conversationId: "target", prompt: "earlier", agent: "claude" }, reason: "limit", ran: true, reopensAt } });
        const { services, started } = messageDaemon(fleet);
        const answer = await messageConversation(services, "sender", "target", "support replied", memoryStartWindow());
        expect(answer).toMatchObject({ ok: true, delivery: "queued", messageId: expect.any(String) });
        expect(answer.ok ? answer.note : "").toStartWith("Queued there, not delivered yet: behind the claude limit until");
        expect(started).toEqual([]);
        expect(fleet.conversations.queued("target").items.map((item) => [item.voice, item.actor])).toEqual([["agent", "agent:sender"]]);
    });

    // Refused with a 409 to try again later until 2026-10-28, with nothing to say when later was.
    test("a target whose turn in flight takes no words queues the message behind that turn, instead of refusing it", async () => {
        const fleet = memoryFleet();
        await fleet.agents.init();
        await beginTurn(fleet.conversations, { conversationId: "target", isolated: false, prompt: "earlier", profile: { agent: "claude", harness: "native" } }, 1);
        const asking = new AbortController();
        const card = parkedCards(fleet.conversations).create("question", { kind: "question", requestId: "", cancelled: true }, "target");
        void card.wait(asking.signal);
        const { services, started } = messageDaemon(fleet);
        const answer = await messageConversation(services, "sender", "target", "support replied", memoryStartWindow());
        asking.abort();
        expect(answer).toMatchObject({ ok: true, delivery: "queued" });
        expect(answer.ok ? answer.note : "").toStartWith("Queued there, not delivered yet: its running turn takes no words now");
        expect(started).toEqual([]);
    });

    test("an archived target is refused before anything is spent", async () => {
        const fleet = await idleTarget();
        await fleet.agents.setArchived(["target"], Date.now());
        const { services, started } = messageDaemon(fleet);
        expect(await messageConversation(services, "sender", "target", "hello", memoryStartWindow())).toMatchObject({ ok: false, status: 409 });
        expect(started).toEqual([]);
    });
});
