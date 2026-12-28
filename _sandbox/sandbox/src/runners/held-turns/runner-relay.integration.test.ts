import { runnerContract } from "@intentic/sandbox-contract/contracts/runner.contract";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { implement, ORPCError } from "@orpc/server";
import { orpcLink } from "../../peers/orpc-link.testing.js";
import type { RunnerClient } from "../runner-peer.js";
import { createRemoteTurns, type RemoteTurns } from "./remote-turns.js";
import { relayTurn } from "./runner-relay.js";

const delta = (text: string): Extract<AgentEvent, { kind: "delta" }> => ({ kind: "delta", text });
const turn = { conversationId: "c1", principalChain: { kind: "open" as const }, branch: "agent/c1", prompt: "work", provider: "claude", harness: "native" };

// Real runner doors on a socket that the test can drop, all reading the same held turn.
const runnerAt = (turns: RemoteTurns, run: () => AsyncIterable<AgentEvent>, attached: number[]) => {
    const os = implement(runnerContract);
    return orpcLink<RunnerClient>({
        runTurn: os.runTurn.handler(({ input }) => {
            const frames = turns.start(input.conversationId, run);
            if (frames === undefined) {
                throw new ORPCError("CONFLICT");
            }
            return frames;
        }),
        attachTurn: os.attachTurn.handler(({ input }) => {
            attached.push(input.after);
            const frames = turns.follow(input.conversationId, input.after);
            if (frames === undefined) {
                throw new ORPCError("NOT_FOUND");
            }
            return frames;
        }),
        heldTurn: os.heldTurn.handler(({ input }) => turns.held(input.conversationId)),
        ackTurn: os.ackTurn.handler(({ input }) => {
            turns.ack(input.conversationId, input.after);
            return { ok: true };
        }),
    });
};

const readThrough = async (relay: AsyncGenerator<AgentEvent, unknown>, seen: AgentEvent[], text: string): Promise<void> => {
    for (;;) {
        const next = await relay.next();
        if (next.done) {
            throw new Error(`the turn ended before ${text}`);
        }
        seen.push(next.value);
        if (next.value.kind === "delta" && next.value.text === text) {
            return;
        }
    }
};

test("overflow during one link drop is skipped once, and a second drop replays no frames", async () => {
    const filler = Array.from({ length: 8 }, (_, index) => delta(`filler-${index}`));
    const turns = createRemoteTurns({ budgetBytes: JSON.stringify(filler[0]).length * 3 });
    const firstDrop = Promise.withResolvers<void>();
    const buffered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const run = async function* (): AsyncGenerator<AgentEvent> {
        yield delta("head");
        await firstDrop.promise;
        yield* filler;
        buffered.resolve();
        await finish.promise;
        yield delta("tail");
        yield { kind: "done" };
    };
    const attached: number[] = [];
    const first = await runnerAt(turns, run, attached);
    const second = await runnerAt(turns, run, attached);
    const third = await runnerAt(turns, run, attached);
    let current = second.client;
    const relay = relayTurn(
        {
            hub: { client: () => current, reconnected: async () => current },
            logger: { info: () => undefined, warn: () => undefined },
            runnerId: "runner",
            conversationId: turn.conversationId,
            signal: undefined,
        },
        { client: first.client, open: (client) => client.runTurn(turn) },
    );
    const seen: AgentEvent[] = [];
    try {
        await readThrough(relay, seen, "head");
        await first.drop();
        firstDrop.resolve();
        await buffered.promise;
        expect(turns.held(turn.conversationId).events).toBe(9);

        // Only filler-5 through filler-7 remain. The gap stands for five unseen frames, not one.
        await readThrough(relay, seen, "filler-7");
        await second.drop();
        current = third.client;
        finish.resolve();
        let next = await relay.next();
        while (!next.done) {
            seen.push(next.value);
            next = await relay.next();
        }

        expect(next.value.outcome).toBe("done");
        expect(seen.filter((event) => event.kind === "delta")).toEqual([delta("head"), ...filler.slice(5), delta("tail")]);
        expect(attached).toEqual([1, 9]);
        expect(seen.filter((event) => event.kind === "agent_notice" && event.skipped !== undefined)).toEqual([expect.objectContaining({ skipped: 5 })]);
        expect(seen.filter((event) => event.kind === "done")).toHaveLength(1);
        // The relay's last ack uses the same cursor as its next attach, including the gap.
        await waitFor(() => expect(turns.held(turn.conversationId).acked).toBe(11), SETTLES);
    } finally {
        firstDrop.resolve();
        finish.resolve();
        await relay.return({ outcome: "stopped", client: undefined });
        await Promise.all([first.drop(), second.drop(), third.drop()]);
        first.close();
        second.close();
        third.close();
    }
});
