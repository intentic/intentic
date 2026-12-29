import type { ConversationQueue } from "@intentic/sandbox-contract/schemas/agent";
import { waitFor, SETTLES } from "@intentic/testing/bun";
import { createApp } from "../../app.js";
import { turnRunOf } from "../../conversations/actor/conversation-holdings.js";
import { clientFor, collect, errorCode } from "../../harness/route-client.testing.js";
import { services } from "../../harness/route-services.testing.js";
import { attachedRows, runAgentTurn, startedRun } from "../../harness/route-turns.testing.js";
import { createAgentExecutionService } from "../../workload/agent-execution.js";
import { forgetUnopened } from "../run/turn/unsent/unopened.js";

// A turn is prepared for seconds before anything of it goes to its provider. A stop pressed in that time takes the whole
// turn back, and an account picked in it moves the turn, over the routes as the browser presses them.

// Every turn after the first `through` waits at its admission, the last thing it waits for before it begins, until `letGo`.
const heldTurns = (through = 0) => {
    const asked: string[] = [];
    const held = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    const real = createAgentExecutionService(async () => ({ agentDomain: "root" }));
    let admitted = 0;
    const daemon = services({
        async *agent(request) {
            asked.push(request.spec.prompt);
            yield { kind: "delta", text: "done it" };
            yield { kind: "done" };
        },
        agentExecution: {
            ...real,
            admit: async () => {
                admitted += 1;
                if (admitted === through + 1) {
                    reached.resolve();
                    await held.promise;
                }
                return real.admit();
            },
        },
    });
    return { asked, reached: reached.promise, letGo: held.resolve, daemon, client: clientFor(createApp(daemon)) };
};

const cardOf = async (client: ReturnType<typeof clientFor>, conversationId: string) =>
    (await client.agents.list()).agents.find((agent) => agent.id === conversationId);

// Lets the held turn go only once the press has marked it, as one that lands mid-setup does.
const pressed = async <T>(daemon: ReturnType<typeof services>, id: string, press: Promise<T>, letGo: () => void): Promise<T> => {
    await waitFor(() => expect(turnRunOf(daemon.conversations, id)?.departure?.calledBack).toBe(true), SETTLES);
    letGo();
    return press;
};

const only = ({ items }: ConversationQueue) => {
    const [item] = items;
    if (item === undefined || items.length !== 1) {
        throw new Error(`expected one message waiting, not ${JSON.stringify(items)}`);
    }
    return item;
};

// Pressed in the same breath as the send (the wrong account picked): the stop used to find nothing to cancel, wait the
// whole turn out, and answer that it had stopped it, with every token spent (2026-12-23).
// In the main checkout: what goes with a checkout of its own is unopened.integration.test.ts, on real git.
test("a stop before anything was sent hands the words back, and taking them leaves no conversation behind", async () => {
    const { asked, reached, letGo, daemon, client } = heldTurns();
    await startedRun(client, { prompt: "on the wrong account", conversationId: "conv-early", messageId: "m-early" });
    await reached;

    const { stopped, unsent } = await pressed(daemon, "conv-early", client.agent.stop({ conversationId: "conv-early", messageId: "m-early" }), letGo);
    expect(stopped).toBe(true);
    expect(unsent).toMatchObject({ messages: ["m-early"], queue: { items: [{ id: "m-early", text: "on the wrong account" }], paused: "stopped" } });
    expect(asked).toEqual([]);
    // Nothing of it is on the record: no message, no "Stopped.".
    expect(attachedRows(await collect(await client.agent.attach({ conversationId: "conv-early" })))).toEqual([]);

    const { id, revision } = only(unsent!.queue);
    expect(await client.agent.queueRemove({ conversationId: "conv-early", id, revision })).toMatchObject({ items: [], unopened: true });
    expect(await cardOf(client, "conv-early")).toBeUndefined();
    // Sent again, from the composer it went back to, it is a first message like any other.
    await runAgentTurn(client, { prompt: "on the right one", conversationId: "conv-early" });
    expect(asked).toHaveLength(1);
});

// The pick a person made for the next turn is spent as that turn begins, which one called back never did.
// Whether it was still unopened is read before its checkout is looked at, and a turn that began meanwhile lost both.
test("a conversation a turn began in since it was read as unopened stays, and its turn goes on", async () => {
    const { promise: held, resolve: letGo } = Promise.withResolvers<void>();
    const daemon = services({
        async *agent() {
            yield { kind: "delta", text: "done it" };
            await held;
            yield { kind: "done" };
        },
    });
    const client = clientFor(createApp(daemon));
    await startedRun(client, { prompt: "fix the login bug", conversationId: "conv-taken" });
    await waitFor(() => expect(daemon.conversations.state("conv-taken")?.phase.kind).toBe("running"), SETTLES);

    const stays = await forgetUnopened(daemon, daemon.agents.entry("conv-taken")!);
    expect(await cardOf(client, "conv-taken")).toMatchObject({ id: "conv-taken" });
    expect(stays).toBe(false);
    letGo();
    await collect(await client.agent.attach({ conversationId: "conv-taken" }));
    expect(await cardOf(client, "conv-taken")).toMatchObject({ status: "idle" });
});

test("in a conversation with turns behind it, a turn called back leaves the card as it stood, its pick with it", async () => {
    const { asked, reached, letGo, daemon, client } = heldTurns(1);
    await runAgentTurn(client, { prompt: "fix the login bug", conversationId: "conv-back", isolated: true, messageId: "m-1" });
    const pick = { agent: "claude", harness: "native", model: "claude-haiku-4-5" } as const;
    await client.agent.pick({ conversationId: "conv-back", ...pick });
    const before = await cardOf(client, "conv-back");
    await startedRun(client, { prompt: "and the docs", conversationId: "conv-back", isolated: true, messageId: "m-2" });
    await reached;

    const { unsent } = await pressed(daemon, "conv-back", client.agent.stop({ conversationId: "conv-back", messageId: "m-2" }), letGo);
    const { id, revision } = only(unsent!.queue);
    expect(await client.agent.queueRemove({ conversationId: "conv-back", id, revision })).not.toHaveProperty("unopened");
    const after = await cardOf(client, "conv-back");
    expect(after).toMatchObject({ status: before?.status, turns: before?.turns, picked: pick });
    expect(asked).toHaveLength(1);
});

test("a window attached while nothing was sent is told so, and told when the request leaves", async () => {
    const { reached, letGo, client } = heldTurns();
    await startedRun(client, { prompt: "fix the login bug", conversationId: "conv-told", isolated: true, messageId: "m-told" });
    await reached;
    const attached = await client.agent.attach({ conversationId: "conv-told" });
    letGo();
    const frames = await collect(attached);
    expect(frames[0]).toMatchObject({ kind: "attached", unsent: true });
    expect(frames.filter((frame) => frame.kind === "fact" && frame.fact.kind === "sent").length).toBeLessThanOrEqual(1);
    // One attached once it has an answer is not.
    expect((await collect(await client.agent.attach({ conversationId: "conv-told" })))[0]).not.toHaveProperty("unsent");
});

// Unwinding a checkout can take seconds: whoever watches sees the message go as the stop lands, not once that is over.
test("a turn called back leaves every window at once, before it has unwound", async () => {
    const { reached, letGo, client } = heldTurns();
    const run = await startedRun(client, { prompt: "on the wrong account", conversationId: "conv-watched", isolated: true, messageId: "m-watched" });
    await reached;
    const watching = (await client.agent.attach({ conversationId: "conv-watched" }))[Symbol.asyncIterator]();
    expect((await watching.next()).value).toMatchObject({ kind: "attached", unsent: true, rows: [{ text: "on the wrong account" }] });
    const stopping = client.agent.stop({ conversationId: "conv-watched", run });
    const again = client.agent.stop({ conversationId: "conv-watched", messageId: "m-watched" });
    expect((await watching.next()).value).toMatchObject({ kind: "patch", patch: { op: "drop", index: 0 } });
    expect((await watching.next()).value).toMatchObject({ kind: "fact", fact: { kind: "unsent" } });
    letGo();
    expect((await watching.next()).value).toMatchObject({ kind: "end" });
    // Pressed twice, both are told the same.
    expect((await stopping).unsent?.messages).toEqual(["m-watched"]);
    expect((await again).unsent?.messages).toEqual(["m-watched"]);
});

test("a turn still being prepared moves to the account picked for it, its message sent there and nowhere else", async () => {
    const { asked, reached, letGo, daemon, client } = heldTurns();
    const run = await startedRun(client, { prompt: "on the wrong account", conversationId: "conv-move", isolated: true, messageId: "m-move" });
    await reached;

    const moved = await pressed(
        daemon,
        "conv-move",
        client.agent.rerouteTurn({ conversationId: "conv-move", run, routing: { agent: "claude", harness: "native", model: "claude-haiku-4-5" } }),
        letGo,
    );
    expect(moved.run).not.toBe(run);
    const rows = attachedRows(await collect(await client.agent.attach({ conversationId: "conv-move" })));
    expect(rows.filter((row) => row.role === "user")).toMatchObject([{ text: "on the wrong account", messageId: "m-move", run: moved.run }]);
    expect(asked).toHaveLength(1);
    expect(await cardOf(client, "conv-move")).toMatchObject({ provider: "claude", model: "claude-haiku-4-5" });
    expect((await cardOf(client, "conv-move"))?.queue?.items ?? []).toEqual([]);
    // Spent by the turn it moved.
    expect(await cardOf(client, "conv-move")).not.toHaveProperty("picked");
});

test("once the request has left, a move is refused, the turn goes on where it is and the pick is the next one's", async () => {
    const { asked, letGo, daemon, client } = heldTurns();
    letGo();
    const run = await startedRun(client, { prompt: "fix the login bug", conversationId: "conv-gone", isolated: true, messageId: "m-gone" });
    await waitFor(() => expect(turnRunOf(daemon.conversations, "conv-gone")?.departure?.here).toBe(false), SETTLES);
    expect(await errorCode(client.agent.rerouteTurn({ conversationId: "conv-gone", run, routing: { agent: "grok", harness: "native" } }))).toBe(
        "CONFLICT",
    );
    await collect(await client.agent.attach({ conversationId: "conv-gone" }));
    expect(asked).toHaveLength(1);
    // The pick is the next turn's then, as any made under a running one.
    expect(await cardOf(client, "conv-gone")).toMatchObject({ provider: "claude", picked: { agent: "grok", harness: "native" } });
});
