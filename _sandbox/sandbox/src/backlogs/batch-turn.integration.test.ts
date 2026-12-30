import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { SteeringQueue } from "../agent/checkpoints/agent-steering.js";
import type { Services } from "../composition.js";
import { loopDaemon, saying, tempRoot } from "../loops/loop-daemon.testing.js";
import { beginTurn } from "../conversations/actor/conversation-actors.testing.js";
import type { TurnStarter } from "../seams/turn-starter.js";
import { drivenBy } from "../seams/turn-starter.testing.js";
import type { BatchTurn } from "./backlogs-service.js";
import { runBatch } from "./batch-turn.js";

// One batch as the turn it is, through the engine's own start, stop and settle.

const batch = (over: Partial<BatchTurn> = {}): BatchTurn => ({
    backlog: { id: "videos", title: "Videos", actsAs: "scout" },
    conversationId: "c1",
    prompt: "Watch them.",
    signal: new AbortController().signal,
    goesOn: () => false,
    ...over,
});

// A turn as the engine places it, which the scripted streams here do for themselves where the card is read.
const TURN = { conversationId: "c1", isolated: true, prompt: "Watch them.", profile: { agent: "claude", harness: "native" } } as const;

const daemon = (body: TurnStarter["stream"]): Services => drivenBy(loopDaemon(tempRoot()), body);

test("a batch is an unattended turn of its own chat, on the job the owner placed, in its own checkout", async () => {
    const turns: AgentTurn[] = [];
    expect(await runBatch(daemon(saying(turns)), batch())).toEqual({ kind: "ended" });
    expect(turns).toMatchObject([{ conversationId: "c1", title: "Videos", job: "backlog-batch", actsAs: "scout", isolated: true, unattended: true }]);
});

test("a turn that failed says why, and one a person stopped is no failure", async () => {
    const failed: AgentEvent = { kind: "error", message: "No model can serve this." };
    expect(await runBatch(daemon(saying([], failed)), batch())).toEqual({ kind: "failed", detail: "No model can serve this." });

    const services = loopDaemon(tempRoot());
    const started = Promise.withResolvers<void>();
    const ending = runBatch(
        drivenBy(services, async function* held() {
            await beginTurn(services.conversations, TURN, Date.now());
            const aborted = Promise.withResolvers<void>();
            services.conversations.registerTurn("c1", { abort: () => aborted.resolve(), steering: new SteeringQueue() });
            started.resolve();
            await aborted.promise;
            yield { kind: "done" };
            await services.conversations.send("c1", { kind: "settle" }).settled;
        }),
        batch(),
    );
    await started.promise;
    await drivenBy(services, saying([])).turns.stop({ conversationId: "c1", live: true });
    expect(await ending).toEqual({ kind: "stopped" });
});

test("between two batches its chat reads as going on, and not after the last", async () => {
    const services = loopDaemon(tempRoot());
    const placed: TurnStarter["stream"] = async function* placed() {
        await beginTurn(services.conversations, TURN, Date.now());
        yield { kind: "done" };
        await services.conversations.send("c1", { kind: "settle" }).settled;
    };
    const status = () => services.agents.get("c1")?.status;
    await runBatch(drivenBy(services, placed), batch({ goesOn: () => true }));
    await waitFor(() => expect(status()).toBe("resuming"), SETTLES);
    await runBatch(drivenBy(services, placed), batch());
    await waitFor(() => expect(status()).toBe("idle"), SETTLES);
});
