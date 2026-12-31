import { rm, writeFile } from "node:fs/promises";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import { waitFor, SETTLES } from "@intentic/testing/bun";
import { experimentArm } from "@intentic/agent-context/experiments";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { RESUME_NOTES } from "@intentic/sandbox-contract/events/resume";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { laneOf } from "@intentic/sandbox-contract/models/agent-lanes";
import { allowanceGroups, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import { offerOf } from "@intentic/sandbox-contract/schemas/chat-state";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { createApp } from "../../app.js";
import type { Services } from "../../composition.js";
import { turnRunOf } from "../../conversations/actor/conversation-holdings.js";
import { RESET_GRACE_MS } from "../../conversations/actor/limit-booking.js";
import { clientFor, collect, errorCode, proven } from "../../harness/route-client.testing.js";
import { gitOut, realCheckout } from "../../harness/route-fakes.testing.js";
import { codexConnectedProxy, services, withTranslator } from "../../harness/route-services.testing.js";
import { attachedRows, runAgentTurn, startedRun } from "../../harness/route-turns.testing.js";
import { fleetCapacityOf } from "../../usage/serviceability/serviceability.js";
import type { TurnBase } from "../providers/agent-request.js";
import { memoryProviderRefusalStore } from "../../usage/provider-refusals.js";
import { memorySeats } from "../providers/claude/claude-seats.testing.js";
import { withHoldouts } from "../run/decide/experiments.testing.js";
import { ROOM_SETTLE_MS } from "../run/turn/holds/room-holds.js";
import { memoryReading } from "../run/turn/turn-plan.testing.js";
import { createTurnResumeScheduler } from "../run/turn/turn-resume.js";
import type { MemoryReading } from "@intentic/constants/memory-room";
import { createResourceBudget } from "../../workload/resource-budget.js";

// The agent routes over the daemon's HTTP surface, as the browser drives them.

type Client = ReturnType<typeof clientFor>;
type Overrides = NonNullable<Parameters<typeof services>[0]>;

const HOUR = 60 * 60_000;

// Real git only for what a land touches (checkout, branch, main tree).
const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});
const checkout = async (id: string): ReturnType<typeof realCheckout> => {
    const made = await realCheckout(id);
    tempDirs.push(made.root);
    return made;
};

const cardOf = async (client: Client, id: string) => (await client.agents.list()).agents.find((agent) => agent.id === id);
// The conversation's queue as every window reads it, off its roster card.
const queueOf = async (client: Client, id: string) => (await cardOf(client, id))?.queue;
const ended = async (client: Client, conversationId: string): Promise<void> => void (await collect(await client.agent.attach({ conversationId })));

// Every turn is held open until its gate is called or it is stopped, and the prompt it was handed kept, in order. The
// Claude loop takes words mid-turn; `grok` here closes its steering at once, so words said meanwhile wait in the queue.
const gatedTurns = (overrides: Parameters<typeof services>[0] = {}) => {
    const gates: (() => void)[] = [];
    const prompts: string[] = [];
    const held = async function* (request: Pick<TurnBase, "spec" | "signal">): AsyncGenerator<AgentEvent> {
        prompts.push(request.spec.prompt);
        await new Promise<void>((release) => {
            gates.push(release);
            request.signal.addEventListener("abort", () => release(), { once: true });
        });
        yield { kind: "done" };
    };
    const { openCode } = services({});
    const daemon = services({
        agent: held,
        openCode: { ...openCode, connected: async () => true },
        async *grokAgent(request) {
            request.spec.steering?.close();
            yield* held(request);
        },
        ...overrides,
    });
    const client = clientFor(createApp(daemon));
    const open = (turns: number): Promise<void> => waitFor(() => expect(gates).toHaveLength(turns), SETTLES);
    return {
        client,
        daemon,
        gates,
        prompts,
        open,
        // A Grok conversation whose first turn is running.
        begun: async (conversationId: string): Promise<string> => {
            const run = await startedRun(client, { prompt: "draft the release notes", conversationId, agent: "grok" });
            await open(1);
            return run;
        },
        say: (conversationId: string, prompt: string, extra: object = {}) => client.agent.run({ prompt, conversationId, agent: "grok", ...extra }),
    };
};

test("a second message while a turn runs goes into that turn rather than beside it, and the next turn waits for it to settle", async () => {
    const { client, gates, open } = gatedTurns();
    const first = await startedRun(client, { prompt: "long task", conversationId: "conv1", isolated: true });
    await open(1);
    expect(await client.agent.run({ prompt: "again", conversationId: "conv1", isolated: true })).toEqual({ delivered: "steered", run: first });
    gates[0]?.();
    await ended(client, "conv1");
    expect(await startedRun(client, { prompt: "after", conversationId: "conv1", isolated: true })).not.toBe(first);
    await open(2);
    gates[1]?.();
});

// The press raced the turn's own end, and the conversation has started another since: cancelling "whatever runs" would
// kill a turn the person never saw.
test("a stop naming a turn that has ended cancels nothing, and names the run live instead", async () => {
    const { client, gates, open } = gatedTurns();
    const first = await startedRun(client, { prompt: "one", conversationId: "conv-stop", isolated: true, messageId: "m-one" });
    await open(1);
    gates[0]?.();
    await ended(client, "conv-stop");
    const second = await startedRun(client, { prompt: "two", conversationId: "conv-stop", isolated: true, messageId: "m-two" });
    await open(2);

    expect(await client.agent.stop({ conversationId: "conv-stop", run: first })).toEqual({ stopped: false, running: second });
    expect(await client.agent.stop({ conversationId: "conv-stop", messageId: "m-one" })).toEqual({ stopped: false, running: second });
    // The message the live turn carries names it as surely as its run does: a send not yet answered knows only that.
    expect(await client.agent.stop({ conversationId: "conv-stop", messageId: "m-two" })).toMatchObject({ stopped: true });
    expect(await client.agent.stop({ conversationId: "conv-stop", run: second })).toEqual({ stopped: false });
});

// Another window rewound and a turn ran since this one read the transcript, so position 0 now holds a different
// message; restoring its checkpoint would put back a point the person never chose.
test("a rewind naming a message its position no longer holds is refused as stale, before anything is restored", async () => {
    const restored: string[] = [];
    const { transcripts, history } = services({});
    const client = clientFor(
        createApp(
            services({
                transcripts: {
                    ...transcripts,
                    page: async () => ({ rows: [{ role: "user", text: "the reworded ask", messageId: "m-after" }], from: 0, more: false }),
                },
                history: {
                    ...history,
                    restore: async (id) => {
                        restored.push(id);
                        return true;
                    },
                },
            }),
        ),
    );

    expect(await errorCode(client.agent.rewind({ conversationId: "conv-rewound", index: 0, messageId: "m-before" }))).toBe("PRECONDITION_FAILED");
    expect(restored).toEqual([]);
});

// A send whose answer was lost is sent again under the same id: the sandbox answers with what the first one did.
test("a message sent again under an id the sandbox took is answered as a duplicate, and starts no second turn", async () => {
    const { client, gates, open } = gatedTurns();
    const send = { prompt: "tidy the docs", conversationId: "conv-again", isolated: true, messageId: "m-1" };
    const first = await client.agent.run(send);
    expect(first).toEqual({ delivered: "started", run: expect.any(String) });
    expect(await client.agent.run(send)).toEqual({ delivered: "started", run: first.run, duplicate: true });
    await open(1);
    gates[0]?.();
    await ended(client, "conv-again");
    // Its turn being over does not make the same message a new one.
    expect(await client.agent.run(send)).toEqual({ delivered: "started", run: first.run, duplicate: true });
    expect(gates).toHaveLength(1);
});

// A daemon that restarted since knows the message only from its row: the record keeps each message's id and its run.
test("a message the record already holds is answered from its row, after a restart forgot the answer", async () => {
    const asked: string[] = [];
    const { transcripts } = services({});
    const client = clientFor(
        createApp(
            services({
                transcripts: {
                    ...transcripts,
                    page: async () => ({
                        rows: [
                            { role: "user", text: "tidy the docs", messageId: "m-7", run: "r-before" },
                            { role: "assistant", text: "tidied", run: "r-before" },
                            { role: "user", text: "and the tests", messageId: "m-8", run: "r-before" },
                        ],
                        from: 0,
                        more: false,
                    }),
                },
                async *agent(request) {
                    asked.push(request.spec.prompt);
                    yield { kind: "done" };
                },
            }),
        ),
    );

    expect(await client.agent.run({ prompt: "tidy the docs", conversationId: "conv-restarted", messageId: "m-7" })).toEqual({
        delivered: "started",
        run: "r-before",
        duplicate: true,
    });
    expect(await client.agent.steer({ conversationId: "conv-restarted", text: "and the tests", messageId: "m-8" })).toEqual({
        delivered: "steered",
        run: "r-before",
        duplicate: true,
    });
    expect(asked).toEqual([]);
});

// The queue's own rules are conversation-queue.test.ts's; these are its routes, the card and the pass that lets words go.
describe("the conversation's queue", () => {
    it("holds a message the running turn cannot take, shows it on the card, and starts the next turn with it once this one settles", async () => {
        const { client, gates, prompts, open, begun, say } = gatedTurns();
        await begun("conv-q");
        expect(await say("conv-q", "and the changelog", { messageId: "m-2" })).toEqual({ delivered: "queued" });
        expect(await queueOf(client, "conv-q")).toMatchObject({
            items: [{ id: "m-2", text: "and the changelog", voice: "person", revision: 1 }],
            revision: 1,
        });

        gates[0]?.();
        await open(2);
        expect(prompts[1]).toContain("and the changelog");
        // The same message sent again is answered with where it went: the turn it started.
        expect(await say("conv-q", "and the changelog", { messageId: "m-2" })).toEqual({
            delivered: "started",
            run: expect.any(String),
            duplicate: true,
        });
        expect(await queueOf(client, "conv-q")).toEqual({ items: [], revision: 2 });
        gates[1]?.();
    });

    // A message that opens its conversation can wait too: the card is on the board from the press, with the answers the
    // opening message gave, and the turn it starts at its time is that conversation's first.
    it("opens the conversation on the board for a scheduled first message, and starts its first turn at the time", async () => {
        const { client, daemon, gates, prompts, open, say } = gatedTurns();
        const at = Date.now() + HOUR;
        const first = { isolated: true, messageId: "m-first", sendAt: at, conversationAutoLand: true };
        expect(await say("conv-new-at", "write the migration guide", first)).toEqual({ delivered: "queued" });
        expect(await cardOf(client, "conv-new-at")).toMatchObject({
            status: "idle",
            branch: "agent/conv-new-at",
            autoLand: true,
            queue: { items: [{ id: "m-first", text: "write the migration guide" }], paused: "scheduled", until: at },
        });

        const pass = createTurnResumeScheduler(daemon);
        await pass.tick(at - 1);
        expect(gates).toHaveLength(0);
        await pass.tick(at);
        await open(1);
        expect(prompts[0]).toContain("write the migration guide");
        expect((await queueOf(client, "conv-new-at"))?.items).toEqual([]);
        gates[0]?.();
        await ended(client, "conv-new-at");

        // A time already past has nothing to wait for.
        expect(await say("conv-new-at", "late", { sendAt: Date.now() - 1 })).toMatchObject({ delivered: "started" });
        await open(2);
        gates[1]?.();
    });

    // Grok's own sign-in stays in this sandbox (runner-fit.ts): booked onto the runner, the chat would be refused there at a
    // moment nobody is watching.
    it("opens a scheduled chat here, not on the runner it was put on, where its model's sign-in cannot follow", async () => {
        const { client, daemon, gates, open, say } = gatedTurns({ runners: unstubbed<Services["runners"]>("runners", { enrolled: async () => true }) });
        const at = Date.now() + HOUR;
        const booked = { agent: "grok", messageId: "m-omen", sendAt: at, placement: { kind: "runner", id: "omen" } } as const;
        expect(await say("conv-omen-at", "write the migration guide", booked)).toEqual({ delivered: "queued" });
        expect(await cardOf(client, "conv-omen-at")).toMatchObject({ branch: "agent/conv-omen-at" });
        expect((await cardOf(client, "conv-omen-at"))?.runner).toBeUndefined();

        await createTurnResumeScheduler(daemon).tick(at);
        await open(1);
        gates[0]?.();
        await ended(client, "conv-omen-at");
    });

    // Left, it stood on the board as an idle card named after words nobody could find in it.
    it("takes a conversation off the board with the scheduled message that opened it, and only once nothing else is in it", async () => {
        const { client, say } = gatedTurns();
        const at = Date.now() + HOUR;
        await say("conv-unopen", "write the migration guide", { isolated: true, messageId: "m-a", sendAt: at });
        await say("conv-unopen", "then tag it", { messageId: "m-b", sendAt: at + 1_000 });

        // Another message still waits in it, so it stays for that one.
        const first = await client.agent.queueRemove({ conversationId: "conv-unopen", id: "m-b", revision: 2 });
        expect(first).toMatchObject({ items: [{ id: "m-a" }] });
        expect(first.unopened).toBeUndefined();
        expect(await client.agent.queueRemove({ conversationId: "conv-unopen", id: "m-a", revision: 1 })).toEqual({
            items: [],
            revision: 4,
            unopened: true,
        });
        expect(await cardOf(client, "conv-unopen")).toBeUndefined();

        // Sent again, the words open it afresh, under the same id.
        expect(await say("conv-unopen", "write the migration guide", { messageId: "m-c", sendAt: at })).toEqual({ delivered: "queued" });
        expect(await queueOf(client, "conv-unopen")).toMatchObject({ items: [{ id: "m-c" }] });
    });

    // A message booked for a time is the person's own appointment: the running turn's end is not that moment, and a Stop
    // leaves it alone.
    it.each(["ends", "is stopped"])("lets a send booked while a turn runs go at its time, not when that turn %s", async (ending) => {
        const { client, daemon, gates, prompts, open, begun, say } = gatedTurns();
        await begun("conv-live-at");
        const at = Date.now() + HOUR;
        await say("conv-live-at", "then tag it", { sendAt: at });
        if (ending === "ends") {
            gates[0]?.();
        } else {
            expect(await client.agent.stop({ conversationId: "conv-live-at", live: true })).toEqual({ stopped: true });
        }
        await ended(client, "conv-live-at");
        expect(await queueOf(client, "conv-live-at")).toMatchObject({ items: [{ text: "then tag it", until: at }], paused: "scheduled", until: at });
        expect(gates).toHaveLength(1);

        await createTurnResumeScheduler(daemon).tick(at);
        await open(2);
        expect(prompts[1]).toContain("then tag it");
        gates[1]?.();
    });

    // One filed away by any road the archive's own refusal does not cover must not lose the person's words: the booking is
    // their say-so, as their message was, and reopens the conversation.
    it("starts a booked message's turn in a conversation archived since, rather than dropping the person's words", async () => {
        const { client, daemon, gates, prompts, open, begun, say } = gatedTurns();
        await begun("conv-filed-at");
        gates[0]?.();
        await ended(client, "conv-filed-at");
        const at = Date.now() + HOUR;
        await say("conv-filed-at", "then tag it", { sendAt: at });
        await daemon.agents.setArchived(["conv-filed-at"], Date.now());

        await createTurnResumeScheduler(daemon).tick(at);
        await open(2);
        expect(prompts[1]).toContain("then tag it");
        expect((await client.agents.archived()).agents).toEqual([]);
        gates[1]?.();
    });

    // Here a conversation in the shared tree, whose work is in as soon as its turn ends clean.
    it("holds a message until the conversation it waits for has finished with its work in, and lets it go then", async () => {
        const { client, daemon, gates, prompts, open, begun, say } = gatedTurns();
        await begun("conv-first");
        expect(await say("conv-next", "update the docs for it", { sendAfter: "conv-first" })).toEqual({ delivered: "queued" });
        expect(await queueOf(client, "conv-next")).toMatchObject({
            items: [{ text: "update the docs for it", after: "conv-first" }],
            paused: "scheduled",
            after: "conv-first",
        });
        const pass = createTurnResumeScheduler(daemon);
        await pass.tick();
        expect(gates).toHaveLength(1);

        gates[0]?.();
        await ended(client, "conv-first");
        await pass.tick();
        await open(2);
        expect(prompts[1]).toContain("update the docs for it");
        gates[1]?.();

        // Nothing left to land, so nothing to wait for; and nobody waits for a conversation that cannot land.
        expect(await say("conv-after-done", "update the docs", { sendAfter: "conv-first" })).toMatchObject({ delivered: "started" });
        await open(3);
        gates[2]?.();
        expect(await errorCode(say("conv-orphan", "wait for nobody", { sendAfter: "conv-nobody" }))).toBe("BAD_REQUEST");
        expect(await errorCode(say("conv-self", "wait for myself", { sendAfter: "conv-self" }))).toBe("BAD_REQUEST");
    });

    it("re-times what waits, and lets it go when what it would wait for has already come", async () => {
        const { client, gates, prompts, open, begun, say } = gatedTurns();
        const at = Date.now() + HOUR;
        await say("conv-retime", "write the guide", { sendAt: at });
        await begun("conv-other");

        // Named by no id, as an older editor asks: every waiting message is re-timed.
        expect(await client.agent.queueSchedule({ conversationId: "conv-retime", sendAt: at + 1_000 })).toMatchObject({
            items: [{ until: at + 1_000 }],
            until: at + 1_000,
        });
        const waiting = await client.agent.queueSchedule({ conversationId: "conv-retime", sendAfter: "conv-other" });
        expect(waiting).toMatchObject({ items: [{ after: "conv-other" }], paused: "scheduled", after: "conv-other" });
        expect(waiting.items[0]).not.toHaveProperty("until");
        expect(await errorCode(client.agent.queueSchedule({ conversationId: "conv-retime", sendAfter: "conv-nobody" }))).toBe("BAD_REQUEST");
        expect(await errorCode(client.agent.queueSchedule({ conversationId: "conv-empty", sendAt: at }))).toBe("NOT_FOUND");
        // A message that has gone, or was taken back, cannot be re-timed: nothing else is re-timed in its place.
        expect(await errorCode(client.agent.queueSchedule({ conversationId: "conv-retime", sendAt: at, ids: ["m-gone"] }))).toBe("NOT_FOUND");

        gates[0]?.();
        await ended(client, "conv-other");
        expect(await client.agent.queueSchedule({ conversationId: "conv-retime", sendAt: Date.now() - 1 })).toEqual({
            items: [],
            revision: expect.any(Number),
        });
        await open(2);
        expect(prompts[1]).toContain("write the guide");
        gates[1]?.();
    });

    // A message booked for an allowance's reopen says so, and a pick moves waiting words without letting them go
    // (2026-10-20): the queue kept neither, so a window guessed the reason from the instant, and words booked on one model
    // went out on it after the reader had picked another.
    it("records a reopen booking's reason, and moves waiting words to another pick, keeping their time", async () => {
        const { client, say } = gatedTurns();
        const at = Date.now() + HOUR;
        await say("conv-reopen", "write the guide", { model: "grok-5", sendAt: at, sendAtReopen: true });

        const moved = await client.agent.queueReroute({
            conversationId: "conv-reopen",
            routing: { agent: "grok", harness: "native", model: "grok-5-mini", effort: "low" },
        });
        // Booked for the reopen, it goes the grace after it, past the provider's own clock (limit-booking.ts).
        expect(moved.items).toMatchObject([
            { until: at + RESET_GRACE_MS, reopenOf: { agent: "grok" }, serves: { agent: "grok", model: "grok-5-mini", effort: "low" } },
        ]);

        // A time somebody chose is an appointment, not an allowance's wait; booked for the reopen again, it is one.
        const chosen = await client.agent.queueSchedule({ conversationId: "conv-reopen", sendAt: at + 1_000 });
        expect(chosen.items[0]).not.toHaveProperty("reopenOf");
        expect((await client.agent.queueSchedule({ conversationId: "conv-reopen", sendAt: at, sendAtReopen: true })).items).toMatchObject([
            { until: at + RESET_GRACE_MS, reopenOf: { agent: "grok" } },
        ]);
        expect(await errorCode(client.agent.queueReroute({ conversationId: "conv-empty", routing: { agent: "grok", harness: "native" } }))).toBe(
            "NOT_FOUND",
        );
    });

    it("lets go only the messages a window names, leaving every other booking on its time", async () => {
        const { client, gates, prompts, open, say } = gatedTurns();
        const at = Date.now() + HOUR;
        await say("conv-ids", "write the guide", { messageId: "m-a", sendAt: at });
        await say("conv-ids", "then tag it", { messageId: "m-b", sendAt: at + 1_000 });
        expect(await client.agent.queueResume({ conversationId: "conv-ids", ids: ["m-b"] })).toMatchObject({
            run: expect.any(String),
            queue: { items: [{ id: "m-a", until: at }], paused: "scheduled", until: at },
        });
        await open(1);
        expect(prompts[0]).toContain("then tag it");
        expect(prompts[0]).not.toContain("write the guide");
        gates[0]?.();
    });

    // Send now on a booked message beside a running turn, which the line under it words by these two (heldPresses.ts,
    // useSoonerPress): "Send now" into a turn that takes words, "Send next" beside one that takes none.
    it.each([
        ["goes into a turn that takes words", "claude", []],
        ["goes right after a turn that takes none", "grok", ["m-soon"]],
    ] as const)("sent ahead of its time, a booked message %s, and the other bookings stay", async (_where, agent, waits) => {
        const { client, gates, prompts, open, say } = gatedTurns();
        const conversationId = `conv-early-${agent}`;
        const at = Date.now() + HOUR;
        await startedRun(client, { prompt: "draft the release notes", conversationId, agent });
        await open(1);
        await say(conversationId, "then tag it", { agent, messageId: "m-soon", sendAt: at });
        await say(conversationId, "then announce it", { agent, messageId: "m-later", sendAt: at + 1_000 });

        const { run, reason, queue } = await client.agent.queueResume({ conversationId, ids: ["m-soon"] });
        // Neither a turn of its own nor a hold to report: it is with the running turn, or next behind it.
        expect([run, reason]).toEqual([undefined, undefined]);
        expect(queue?.items.filter((item) => item.until === undefined).map((item) => item.id)).toEqual([...waits]);
        expect(queue?.items.filter((item) => item.until !== undefined)).toMatchObject([{ id: "m-later", until: at + 1_000 }]);

        gates[0]?.();
        if (waits.length > 0) {
            await open(2);
            expect(prompts[1]).toContain("then tag it");
            expect(prompts[1]).not.toContain("then announce it");
            gates[1]?.();
        }
        await waitFor(async () => expect((await queueOf(client, conversationId))?.items.map((item) => item.id)).toEqual(["m-later"]), SETTLES);
    });

    // A Stop is the person saying the agent must not carry on by itself: whatever waited stays until somebody lets it go.
    it("is held for everyone by a stop, and a resume lets it go as the next turn", async () => {
        const { client, gates, prompts, open, begun, say } = gatedTurns();
        const run = await begun("conv-held");
        await say("conv-held", "and the changelog", { messageId: "m-held" });
        expect(await client.agent.stop({ conversationId: "conv-held", run })).toEqual({ stopped: true });
        await ended(client, "conv-held");
        expect(await queueOf(client, "conv-held")).toMatchObject({ items: [{ id: "m-held" }], paused: "stopped" });
        expect(gates).toHaveLength(1);

        // Answered with the queue it left, so the pressing window need not wait on a roster frame to stop drawing the words.
        expect(await client.agent.queueResume({ conversationId: "conv-held" })).toEqual({
            run: expect.any(String),
            queue: { items: [], revision: 4 },
        });
        await open(2);
        expect(prompts[1]).toContain("and the changelog");
        gates[1]?.();
    });

    it("refuses a reword or a take-back made on a reading another device has changed", async () => {
        const { client, gates, begun, say } = gatedTurns();
        await begun("conv-edit");
        await say("conv-edit", "and the changelog", { messageId: "m-e" });
        const at = (revision: number) => ({ conversationId: "conv-edit", id: "m-e", revision });
        expect(await client.agent.queueEdit({ ...at(1), text: "and the changelog, briefly" })).toMatchObject({
            items: [{ text: "and the changelog, briefly", revision: 2 }],
        });
        expect(await errorCode(client.agent.queueEdit({ ...at(1), text: "skip it" }))).toBe("PRECONDITION_FAILED");
        expect(await errorCode(client.agent.queueRemove(at(1)))).toBe("PRECONDITION_FAILED");
        expect(await client.agent.queueRemove(at(2))).toEqual({ items: [], revision: 3 });
        expect(await errorCode(client.agent.queueRemove(at(2)))).toBe("NOT_FOUND");
        gates[0]?.();
    });

    // What waited behind the card is said into the turn it un-parks, the moment the answer lands, whichever window sent it.
    it("waits behind a parked card, and goes into the turn once the card is answered", async () => {
        const raised = Promise.withResolvers<string>();
        const held = Promise.withResolvers<void>();
        const client = clientFor(
            createApp(
                services({
                    async *agent(request) {
                        const { id, wait } = request.hooks.cards.create(
                            "question",
                            { kind: "question", requestId: "", cancelled: true },
                            request.spec.conversationId,
                        );
                        yield { kind: "question", requestId: id, questions: [] };
                        raised.resolve(id);
                        const { resolved } = await wait(request.signal);
                        yield resolved;
                        await held.promise;
                        yield { kind: "done" };
                    },
                }),
            ),
        );
        const run = await startedRun(client, { prompt: "rename Credits?", conversationId: "conv-card", isolated: true });
        const requestId = await raised.promise;
        const alias = { prompt: "and keep the old name as an alias", conversationId: "conv-card", isolated: true, messageId: "m-alias" };
        expect(await client.agent.run(alias)).toEqual({ delivered: "queued" });

        await client.agent.reply({ kind: "question", requestId, answers: {} });
        await waitFor(async () => expect(await queueOf(client, "conv-card")).toEqual({ items: [], revision: 2 }), SETTLES);
        expect(await client.agent.run(alias)).toEqual({ delivered: "steered", run, duplicate: true });
        held.resolve();
        const rows = attachedRows(await collect(await client.agent.attach({ conversationId: "conv-card" })));
        expect(rows.filter((row) => row.role === "user").map(({ text }) => text)).toEqual(["rename Credits?", alias.prompt]);
    });
});

// Every conversation's first turn is turned away with `code`, once `door` opens; any later one runs.
const refusedOnce = (code: Extract<AgentEvent, { kind: "error" }>["code"] = "sandbox-memory-low", door?: Promise<void>, over: Partial<Extract<AgentEvent, { kind: "error" }>> = {}) => {
    const prompts: string[] = [];
    const tried = new Set<string>();
    const daemon = services({
        async *agent(request) {
            prompts.push(request.spec.prompt);
            const conversationId = request.spec.conversationId ?? "";
            if (!tried.has(conversationId)) {
                tried.add(conversationId);
                await door;
                yield { kind: "error", code, message: "Refused at the door.", ...over };
            }
            yield { kind: "done" };
        },
    });
    const client = clientFor(createApp(daemon));
    const heldAs = (conversationId: string, id: string): Promise<void> =>
        waitFor(async () => expect(await queueOf(client, conversationId)).toMatchObject({ items: [{ id }], paused: "refused" }), SETTLES);
    return {
        client,
        daemon,
        prompts,
        heldAs,
        // A conversation whose opening message was turned away and is held.
        refused: async (conversationId: string, prompt = "fix the pipeline"): Promise<void> => {
            await runAgentTurn(client, { prompt, conversationId, isolated: true, messageId: `m-${conversationId}` });
            await heldAs(conversationId, `m-${conversationId}`);
        },
    };
};

// The composer that sent it no longer keeps a copy, and two separate things were said: the held words are not dropped for
// the new ones, nor sent after them.
test("a message refused at the door is held, answers its own resend, and goes first with the next thing a person says", async () => {
    const { client, prompts, refused } = refusedOnce();
    await refused("conv-go");
    const again = { prompt: "fix the pipeline", conversationId: "conv-go", isolated: true, messageId: "m-conv-go" };
    expect(await client.agent.run(again)).toEqual({ delivered: "queued", duplicate: true });

    expect(await client.agent.run({ ...again, prompt: "go ahead", messageId: "m-go" })).toMatchObject({ delivered: "started" });
    await waitFor(() => expect(prompts).toHaveLength(2), SETTLES);
    expect(prompts[1]).toContain("fix the pipeline\n\ngo ahead");
    expect(await queueOf(client, "conv-go")).toMatchObject({ items: [] });
});

// The refusals at the door a moment's wait clears by itself: the conversation's answer to the memory wall says whether its
// held words go once memory has stayed free (the sandbox-wide default) or wait for a press.
describe("a message held because the sandbox was short of room", () => {
    const settled = (): number => Date.now() + ROOM_SETTLE_MS + 1_000;

    // A turn whose own view of the workspace could not be set up in time waits for the same room (2026-10-13).
    it.each(["sandbox-memory-low", "workspace-setup"] as const)(
        "goes by itself once there has been room for a while, not on the first good reading (%s)",
        async (code) => {
            const { client, daemon, prompts, refused } = refusedOnce(code);
            await refused("conv-room");
            const pass = createTurnResumeScheduler(daemon);
            await pass.tick(Date.now());
            expect(prompts).toHaveLength(1);

            await pass.tick(settled());
            await waitFor(() => expect(prompts).toHaveLength(2), SETTLES);
            expect(prompts[1]).toContain("fix the pipeline");
            await waitFor(async () => expect(await queueOf(client, "conv-room")).toMatchObject({ items: [] }), SETTLES);
        },
    );

    it("waits for a press where the conversation's answer is to wait, or the refusal is one room does not clear", async () => {
        const waits = refusedOnce();
        await waits.refused("conv-wait");
        await waits.client.agents.breakPolicy({ id: "conv-wait", ending: "memory", policy: "wait" });
        await createTurnResumeScheduler(waits.daemon).tick(settled());
        expect(waits.prompts).toHaveLength(1);
        await waits.heldAs("conv-wait", "m-conv-wait");

        const other = refusedOnce("model-unavailable");
        await other.refused("conv-model");
        await createTurnResumeScheduler(other.daemon).tick(settled());
        expect(other.prompts).toHaveLength(1);
    });

    it("lets one conversation go a pass, the longest waiting first", async () => {
        const { daemon, prompts, refused, heldAs } = refusedOnce();
        await refused("conv-first", "first in line");
        await refused("conv-second", "second in line");
        const pass = createTurnResumeScheduler(daemon);

        await pass.tick(settled());
        await waitFor(() => expect(prompts).toHaveLength(3), SETTLES);
        expect(prompts[2]).toContain("first in line");
        await heldAs("conv-second", "m-conv-second");

        await waitFor(() => expect(daemon.conversations.running("conv-first")).toBe(false), SETTLES);
        await pass.tick(settled());
        await waitFor(() => expect(prompts).toHaveLength(4), SETTLES);
        expect(prompts[3]).toContain("second in line");
    });

    it("runs a turn the sandbox kept at the door once memory has stayed free", async () => {
        const { daemon, prompts } = refusedOnce();
        expect(await daemon.turns.say({ voice: "sandbox", turn: { prompt: "The watch fired.", conversationId: "conv-kept" } })).toMatchObject({
            delivered: "started",
        });
        // The hold is filed as the refusal frame arrives, the run's ending only once it settles; the pass reads both.
        await waitFor(() => {
            expect(daemon.conversations.state("conv-kept")?.resume.held?.reason).toBe("door");
            expect(daemon.conversations.running("conv-kept")).toBe(false);
            expect(daemon.agents.entry("conv-kept")?.ending).toMatchObject({ kind: "failed", code: "sandbox-memory-low" });
        }, SETTLES);
        await createTurnResumeScheduler(daemon).tick(settled());
        await waitFor(() => expect(prompts).toHaveLength(2), SETTLES);
        expect(prompts[1]).toContain("The watch fired.");
    });
});

// tide-hs4z, 2026-12-26: a second message, sent while the first still waited at the door, was said into its turn. The
// refusal then read as a turn that had run: both stood in the chat as sent, over a line saying they were held, with no
// queue, no press and nothing to send them once memory freed up.
describe("words said into a turn before it is turned away for memory", () => {
    const settled = (): number => Date.now() + ROOM_SETTLE_MS + 1_000;
    const atTheDoor = (over: Parameters<typeof refusedOnce>[2] = {}) => {
        const door = Promise.withResolvers<void>();
        const fleet = refusedOnce("sandbox-memory-low", door.promise, over);
        // The turn refused, and everything its end lets go settled.
        const refuse = async (conversationId: string): Promise<TranscriptRow[]> => {
            const attached = await fleet.client.agent.attach({ conversationId });
            door.resolve();
            const rows = attachedRows(await collect(attached));
            await waitFor(() => expect(fleet.daemon.agents.entry(conversationId)?.ending).toMatchObject({ kind: "failed", code: "sandbox-memory-low" }), SETTLES);
            return rows;
        };
        const reached = (): Promise<void> => waitFor(() => expect(fleet.prompts).toHaveLength(1), SETTLES);
        return { ...fleet, refuse, reached };
    };
    const second = { prompt: "and show what it heard", isolated: true, messageId: "m-second" };

    it("holds both, and sends them as one turn once memory has stayed free", async () => {
        const { client, daemon, prompts, refuse, reached } = atTheDoor();
        const conversationId = "conv-both";
        await startedRun(client, { prompt: "polish the wake word", conversationId, isolated: true, messageId: "m-first" });
        await reached();
        expect(await client.agent.run({ ...second, conversationId })).toMatchObject({ delivered: "steered" });

        // Drawn by the queue alone: the transcript keeps no copy of either.
        expect((await refuse(conversationId)).map((row) => row.role)).toEqual(["notice"]);
        await waitFor(async () => expect(await queueOf(client, conversationId)).toMatchObject({ items: [{ id: "m-first" }, { id: "m-second" }], paused: "refused" }), SETTLES);
        // What the panel under them reads: the sandbox sends them by itself.
        expect((await cardOf(client, conversationId))?.next).toEqual({ kind: "room" });
        expect(await client.agent.run({ ...second, conversationId })).toEqual({ delivered: "queued", duplicate: true });

        await createTurnResumeScheduler(daemon).tick(settled());
        await waitFor(() => expect(prompts).toHaveLength(2), SETTLES);
        expect(prompts[1]).toContain("polish the wake word\n\nand show what it heard");
        await waitFor(async () => expect(await queueOf(client, conversationId)).toMatchObject({ items: [] }), SETTLES);
    });

    // The door every phone says words into a live turn by, which names no routing.
    it("holds what a phone steered in too, as that person's", async () => {
        const { client, daemon, refuse, reached } = atTheDoor();
        const conversationId = "conv-phone";
        await startedRun(client, { prompt: "polish the wake word", conversationId, isolated: true, messageId: "m-first" });
        await reached();
        expect(await client.agent.steer({ conversationId, text: second.prompt, messageId: second.messageId })).toMatchObject({ delivered: "steered" });
        await refuse(conversationId);
        await waitFor(() => expect(daemon.conversations.queued(conversationId)).toMatchObject({ items: [{ id: "m-first" }, { id: "m-second", voice: "person", turn: { agent: "claude" } }], paused: "refused" }), SETTLES);
    });

    it("keeps them with a turn the sandbox started, so one release sends both", async () => {
        const { client, daemon, prompts, refuse, reached } = atTheDoor();
        const conversationId = "conv-kept-said";
        await daemon.turns.say({ voice: "sandbox", turn: { prompt: "The watch fired.", conversationId } });
        await reached();
        expect(await client.agent.run({ ...second, conversationId })).toMatchObject({ delivered: "steered" });

        const rows = await refuse(conversationId);
        expect(rows.at(-1)).toMatchObject({ role: "notice", noticeAction: "sendAnyway", sandboxHeld: true });
        expect(daemon.conversations.state(conversationId)?.resume.held).toMatchObject({ reason: "door", input: { prompt: "The watch fired.\n\nand show what it heard" } });
        expect(daemon.conversations.queued(conversationId).items).toEqual([]);
        expect((await cardOf(client, conversationId))?.next).toEqual({ kind: "room" });

        await waitFor(() => expect(daemon.conversations.running(conversationId)).toBe(false), SETTLES);
        await createTurnResumeScheduler(daemon).tick(settled());
        await waitFor(() => expect(prompts).toHaveLength(2), SETTLES);
        expect(prompts[1]).toContain("The watch fired.\n\nand show what it heard");
    });

    // An automation's fire, a loop's round: nothing keeps the run, and the person who wrote into it is still owed theirs.
    it("holds what a person said into a run nobody watches, whose own message stays on the record", async () => {
        const { client, daemon, refuse, reached } = atTheDoor({ unattended: true });
        const conversationId = "conv-unwatched";
        daemon.turns.run({ prompt: "Nightly sweep.", conversationId, isolated: true, unattended: true });
        await reached();
        expect(await client.agent.run({ ...second, conversationId })).toMatchObject({ delivered: "steered" });

        const rows = await refuse(conversationId);
        expect(rows.map((row) => row.role)).toEqual(["user", "notice"]);
        expect(rows[0]?.text).toBe("Nightly sweep.");
        await waitFor(async () => expect(await queueOf(client, conversationId)).toMatchObject({ items: [{ id: "m-second" }], paused: "refused" }), SETTLES);
        expect((await cardOf(client, conversationId))?.next).toEqual({ kind: "room" });
    });
});

// radio-d48f, 2026-12-27: a peer's message was turned away for memory, its owner pressed Send anyway, and it was turned away
// again. The warning is forgotten at the first reading with room, and memory that comes and goes has one between any two
// presses. Over the daemon's own gate, so each press meets the door it met then.
describe("a press on what was held for memory goes, though memory had room for a moment and is short again", () => {
    const SHORT = memoryReading(10, 9.5);
    const ROOMY = memoryReading(10, 2);
    const flickering = (first: MemoryReading = SHORT, refusal?: Extract<AgentEvent, { kind: "error" }>["code"]) => {
        let reading = first;
        let at = 0;
        // Every look is a new reading: the clock moves past what a reading is reused for.
        const looks = { before: async (): Promise<void> => undefined };
        const read = async (): Promise<MemoryReading> => {
            await looks.before();
            return reading;
        };
        const resources = createResourceBudget({ read, now: () => (at += 1_100), sampleMs: 0 });
        const prompts: string[] = [];
        const daemon = services({
            // Signed in, so what is said is a person's.
            auth: { authorize: async () => proven("owner@example.com", "owner"), authorizeOwner: async () => {} },
            resources,
            async *agent(request) {
                prompts.push(request.spec.prompt);
                if (refusal !== undefined && prompts.length === 1) {
                    yield { kind: "error", code: refusal, message: "Refused at the door." };
                }
                yield { kind: "done" };
            },
        });
        const client = clientFor(createApp(daemon), { bearer: "owner" });
        return {
            client,
            daemon,
            prompts,
            // What each look at memory waits for first: a turn takes one as it is planned, with nothing of it sent yet.
            looks,
            turnedAway: (conversationId: string, code: string): Promise<void> =>
                waitFor(() => {
                    expect(daemon.conversations.running(conversationId)).toBe(false);
                    expect(daemon.agents.entry(conversationId)?.ending).toMatchObject({ kind: "failed", code });
                }, SETTLES),
            // Room for a moment, seen by somebody else's work, then none.
            flicker: async (): Promise<void> => {
                reading = ROOMY;
                expect((await resources.admit({ workload: "agentRuntime", attended: true, actor: "somebody-else" })).verdict).toBe("run");
                reading = SHORT;
            },
        };
    };

    it("a turn the sandbox kept, a peer's message", async () => {
        const { client, daemon, prompts, turnedAway, flicker } = flickering();
        const conversationId = "conv-peer";
        await daemon.turns.say({ voice: "agent", turn: { prompt: "The disk is clean.", conversationId, actor: "agent:sub-delta" } });
        await turnedAway(conversationId, "sandbox-memory-low");
        expect(prompts).toEqual([]);

        await flicker();
        await client.agent.resume({ conversationId });
        await waitFor(() => expect(prompts).toEqual([expect.stringContaining("The disk is clean.")]), SETTLES);
    });

    it.each([
        ["Send anyway under them", (client: Client, conversationId: string) => client.agent.queueResume({ conversationId, ids: ["m-first"] }), "fix the pipeline"],
        [
            "another message, which says to send them too",
            (client: Client, conversationId: string) => client.agent.run({ prompt: "go ahead", conversationId, isolated: true, messageId: "m-again" }),
            "fix the pipeline\n\ngo ahead",
        ],
    ] as const)("a person's own words, let go by %s", async (_press, press, sent) => {
        const { client, prompts, turnedAway, flicker } = flickering();
        const conversationId = "conv-words";
        await runAgentTurn(client, { prompt: "fix the pipeline", conversationId, isolated: true, messageId: "m-first" });
        await turnedAway(conversationId, "sandbox-memory-low");
        await waitFor(async () => expect(await queueOf(client, conversationId)).toMatchObject({ items: [{ id: "m-first" }], paused: "refused" }), SETTLES);
        expect(prompts).toEqual([]);

        await flicker();
        await press(client, conversationId);
        await waitFor(() => expect(prompts).toEqual([expect.stringContaining(sent)]), SETTLES);
        await waitFor(async () => expect(await queueOf(client, conversationId)).toMatchObject({ items: [] }), SETTLES);
    });

    // They were told of a model, not of memory: the press has read nothing of what starting now risks.
    it("but words held for another reason are still told once that memory is short", async () => {
        const { client, prompts, turnedAway, flicker } = flickering(ROOMY, "model-unavailable");
        const conversationId = "conv-model";
        await runAgentTurn(client, { prompt: "fix the pipeline", conversationId, isolated: true, messageId: "m-first" });
        await turnedAway(conversationId, "model-unavailable");
        await waitFor(async () => expect(await queueOf(client, conversationId)).toMatchObject({ paused: "refused" }), SETTLES);

        await flicker();
        await client.agent.queueResume({ conversationId });
        await turnedAway(conversationId, "sandbox-memory-low");
        expect(prompts).toHaveLength(1);
        await waitFor(async () => expect(await queueOf(client, conversationId)).toMatchObject({ items: [{ id: "m-first" }], paused: "refused" }), SETTLES);
        await client.agent.queueResume({ conversationId });
        await waitFor(() => expect(prompts).toHaveLength(2), SETTLES);
    });

    // 2026-12-28: a spent allowance refused the first message unread, and low memory the next. Only the next one was ever
    // sent: the first stood in the chat as said, and the agent never got it.
    describe("with an earlier message a spent allowance refused unread", () => {
        const conversationId = "conv-unread";
        const say = (client: Client, prompt: string, messageId: string) => runAgentTurn(client, { prompt, conversationId, isolated: true, messageId });
        const bothRefused = async () => {
            const fleet = flickering(ROOMY, "rate_limit");
            const { client, daemon, prompts, turnedAway, flicker } = fleet;
            await say(client, "fix the pipeline", "m-first");
            await waitFor(() => {
                expect(daemon.conversations.running(conversationId)).toBe(false);
                expect(daemon.conversations.state(conversationId)?.resume.held).toMatchObject({ reason: "limit", ran: false });
            }, SETTLES);

            await flicker();
            await say(client, "and then deploy it", "m-second");
            await turnedAway(conversationId, "sandbox-memory-low");
            await waitFor(async () => expect(await queueOf(client, conversationId)).toMatchObject({ items: [{ id: "m-second" }], paused: "refused" }), SETTLES);
            expect(prompts).toHaveLength(1);
            return fleet;
        };

        it("both reach the agent, in the order they were said, once the second is let go", async () => {
            const { client, daemon, prompts, flicker } = await bothRefused();

            await flicker();
            await client.agent.queueResume({ conversationId, ids: ["m-second"] });
            await waitFor(() => expect(prompts).toHaveLength(2), SETTLES);
            expect(prompts[1]).toContain("fix the pipeline\n\nand then deploy it");
            // Said once: nothing is left to send the first one again.
            await waitFor(() => expect(daemon.conversations.running(conversationId)).toBe(false), SETTLES);
            expect(daemon.conversations.state(conversationId)?.resume).toMatchObject({ held: undefined, setAside: undefined });
            expect(daemon.agents.entry(conversationId)?.limitHold).toBeUndefined();
        });

        it("both reach the agent when a third message sends them along", async () => {
            const { client, prompts, flicker } = await bothRefused();

            await flicker();
            await say(client, "go ahead", "m-third");
            await waitFor(() => expect(prompts).toHaveLength(2), SETTLES);
            expect(prompts[1]).toContain("fix the pipeline\n\nand then deploy it\n\ngo ahead");
        });

        it("the first is still held when a press on the second is stopped before it leaves, and both go in the end", async () => {
            const { client, daemon, prompts, turnedAway, flicker, looks } = await bothRefused();
            const resume = () => daemon.conversations.state(conversationId)?.resume;
            const first = resume()?.setAside;
            expect(first).toMatchObject({ reason: "limit" });
            await flicker();
            const planned = Promise.withResolvers<void>();
            const letGo = Promise.withResolvers<void>();
            looks.before = async () => {
                if (resume()?.held === undefined && resume()?.setAside === undefined) {
                    planned.resolve();
                    await letGo.promise;
                }
            };
            await client.agent.queueResume({ conversationId, ids: ["m-second"] });
            await planned.promise;
            const stopping = client.agent.stop({ conversationId, messageId: "m-second" });
            await waitFor(() => expect(turnRunOf(daemon.conversations, conversationId)?.departure?.calledBack).toBe(true), SETTLES);
            letGo.resolve();
            expect((await stopping).unsent?.messages).toEqual(["m-second"]);
            // Its own hold again, as before the refusal: the press had taken the refused words out of the queue.
            expect(resume()).toMatchObject({ held: first, setAside: undefined });
            expect(prompts).toHaveLength(1);

            // Held by the Stop now, not by the refusal: the door says once more that memory is short, then the press goes.
            await client.agent.queueResume({ conversationId, ids: ["m-second"] });
            await turnedAway(conversationId, "sandbox-memory-low");
            await waitFor(() => expect(resume()).toMatchObject({ held: undefined, setAside: first }), SETTLES);
            await client.agent.queueResume({ conversationId, ids: ["m-second"] });
            await waitFor(() => expect(prompts).toHaveLength(2), SETTLES);
            expect(prompts[1]).toContain("fix the pipeline\n\nand then deploy it");
        });

        it("the first is held for its own press again once the second is taken back", async () => {
            const { client, daemon, prompts } = await bothRefused();
            const waiting = (await queueOf(client, conversationId))?.items[0];

            await client.agent.queueRemove({ conversationId, id: "m-second", revision: waiting?.revision ?? -1 });
            expect(daemon.conversations.state(conversationId)?.resume.held).toMatchObject({ reason: "limit", input: { prompt: expect.stringContaining("fix the pipeline") } });
            expect(await cardOf(client, conversationId)).toMatchObject({ failureCode: "rate_limit", limitHeld: true });

            await client.agent.resume({ conversationId });
            await waitFor(() => expect(prompts).toHaveLength(2), SETTLES);
            expect(prompts[1]).toContain("fix the pipeline");
            expect(prompts[1]).not.toContain("and then deploy it");
        });
    });
});

const claudeAccounts = (...ids: readonly string[]): NonNullable<Overrides["claudeStore"]> => ({
    read: async (id) => ({ id, label: id, connectedAt: 0, accessToken: `tok-${id}` }),
    list: async () => ids.map((id) => ({ id, label: id, connectedAt: 0 })),
});

// A wake carries the routing of the turn that armed it, and the conversation may have moved since. Replaying the armed
// account wrote it back onto the conversation: an account switch nobody chose, on both sides of the wake.
test("a wake runs on the account its conversation is on now, not the one the watch was armed under", async () => {
    const tokens: string[] = [];
    const daemon = services({
        claudeStore: claudeAccounts("acct-a", "acct-b"),
        async *agent({ credential }) {
            tokens.push(credential?.kind === "claude-oauth" ? credential.token : "none");
            yield { kind: "done" };
        },
    });
    const client = clientFor(createApp(daemon));
    await runAgentTurn(client, { prompt: "start the server and watch it", conversationId: "conv-wake", account: "acct-a" });
    await runAgentTurn(client, { prompt: "now the docs", conversationId: "conv-wake", account: "acct-b" });

    // The watch's report, carrying the profile it was armed under on the first turn.
    await daemon.turns.say({ voice: "sandbox", turn: { prompt: "The watch fired.", conversationId: "conv-wake", account: "acct-a" } });
    await waitFor(() => expect(daemon.conversations.turnInFlight("conv-wake")).toBe(false), SETTLES);

    expect(tokens).toEqual(["tok-acct-a", "tok-acct-b", "tok-acct-b"]);
    expect(daemon.agents.entry("conv-wake")?.profile.account).toBe("acct-b");
});

// Which session a person's turn goes on in is the daemon's to say (routing.ts `continues`). A window's idea of it can be
// older than the conversation's (another window moved it, the daemon moved it off a refused seat), and an older editor
// still sends one: it is no say in the matter.
test("a person's turn goes on in the session the daemon holds, not one the client names", async () => {
    const sessions: (string | undefined)[] = [];
    const client = clientFor(
        createApp(
            services({
                async *agent(request) {
                    sessions.push(request.spec.sessionId);
                    yield { kind: "session", sessionId: "s-daemon" };
                    yield { kind: "done" };
                },
            }),
        ),
    );
    await runAgentTurn(client, { prompt: "start", conversationId: "conv-session" });

    await runAgentTurn(client, { prompt: "carry on", conversationId: "conv-session", sessionId: "s-stale-window" });

    expect(sessions).toEqual([undefined, "s-daemon"]);
});

// An organisation turning Claude Code off for an account leaves it signing in fine and reading full headroom. The seat is
// marked at the first refusal and later turns move off it. THE FAILURE THIS PREVENTS: only the unnamed pick read the mark,
// so every later turn of the conversation was sent back to the refused seat and refused again.
describe("a conversation on an account its organisation turned off", () => {
    const SEAT_OFF = { at: 0, reason: "Your organization has disabled Claude Code." };
    const roomy = {
        measuredAt: Date.now(),
        groups: allowanceGroups([{ group: { id: PLAN_GROUP, gates: "all" }, periodSeconds: 18_000, utilization: 20 }]),
    };
    // The seats are the test's record. `refuses` plays the provider turning a turn away itself.
    const fleet = (ids: readonly string[], ready: readonly string[]) => {
        const seats: Record<string, typeof SEAT_OFF> = {};
        const world = { refuses: "" };
        const tokens: string[] = [];
        const daemon = services({
            // Signed in, so what is said is a person's.
            auth: { authorize: async () => proven("owner@example.com", "owner"), authorizeOwner: async () => {} },
            claudeStore: claudeAccounts(...ids),
            claudeSeats: memorySeats(seats),
            accountUsage: {
                read: async () => Object.fromEntries(ready.map((id) => [id, roomy])),
                record: async () => {},
                markUnread: async () => undefined,
                contradict: async () => undefined,
                clear: async () => {},
            },
            async *agent({ credential }) {
                const token = credential?.kind === "claude-oauth" ? credential.token : "none";
                tokens.push(token);
                yield token === world.refuses
                    ? { kind: "error", code: "claude-not-entitled", message: SEAT_OFF.reason }
                    : { kind: "delta", text: "on it" };
                yield { kind: "done" };
            },
        });
        const client = clientFor(createApp(daemon), { bearer: "owner" });
        return {
            client,
            daemon,
            seats,
            tokens,
            world,
            say: (prompt: string, extra: object = {}) => runAgentTurn(client, { prompt, conversationId: "conv-seat", ...extra }),
            account: () => daemon.agents.entry("conv-seat")?.profile.account,
            held: (id: string) =>
                waitFor(async () => expect(await queueOf(client, "conv-seat")).toMatchObject({ items: [{ id }], paused: "refused" }), SETTLES),
        };
    };

    // Naming it is a preference, not an instruction to be refused (the owner's rule, 2026-10-28).
    it.each([undefined, "acct-a"])("moves a person's next message to a ready account, and the conversation with it (naming %p)", async (account) => {
        const { say, seats, tokens, account: on } = fleet(["acct-a", "acct-b", "acct-c"], ["acct-c"]);
        await say("start", { account: "acct-a" });
        seats["acct-a"] = SEAT_OFF;
        await say("carry on", { account });
        expect(tokens).toEqual(["tok-acct-a", "tok-acct-c"]);
        expect(on()).toBe("acct-c");
    });

    // THE FAILURE THIS PREVENTS: turns were kept off the marked account, so none ran there to lift the mark, and a user
    // with one account stayed held after their admin turned access back on. Their own message is the attempt, and nothing
    // is asked of the provider before it: refused, it spends nothing and waits; answered, the account is back.
    it.each([undefined, "acct-a"])("tries a person's message on a marked account when no other can serve: held while refused, run once it answers (naming %p)", async (account) => {
        const { client, say, seats, world, tokens, held, account: on } = fleet(["acct-a"], []);
        await say("start", { account: "acct-a" });
        seats["acct-a"] = SEAT_OFF;
        world.refuses = "tok-acct-a";
        await say("carry on", { messageId: "m-back", account });
        await held("m-back");
        expect(tokens).toEqual(["tok-acct-a", "tok-acct-a"]);
        expect(Object.keys(seats)).toEqual(["acct-a"]);

        world.refuses = "";
        await client.agent.queueResume({ conversationId: "conv-seat" });
        await waitFor(() => expect(tokens).toEqual(["tok-acct-a", "tok-acct-a", "tok-acct-a"]), SETTLES);
        await waitFor(() => expect(seats).toEqual({}), SETTLES);
        expect(on()).toBe("acct-a");
    });

    // The first refusal is the provider's: nothing had marked the seat yet.
    it("holds the words the provider refused for want of a seat, and sends them again on a ready account", async () => {
        const { client, say, seats, world, tokens, held, account } = fleet(["acct-a", "acct-c"], ["acct-c"]);
        await say("start", { account: "acct-a" });
        world.refuses = "tok-acct-a";
        await say("carry on", { messageId: "m-seat" });
        await held("m-seat");
        expect(seats["acct-a"]?.reason).toBe(SEAT_OFF.reason);

        await client.agent.queueResume({ conversationId: "conv-seat" });
        await waitFor(() => expect(tokens).toEqual(["tok-acct-a", "tok-acct-a", "tok-acct-c"]), SETTLES);
        await waitFor(() => expect(account()).toBe("acct-c"), SETTLES);
    });
});

test("an archived conversation takes the sandbox's words nowhere, and comes back with a person's message", async () => {
    const daemon = services();
    const client = clientFor(createApp(daemon));
    await runAgentTurn(client, { prompt: "draft the release notes", conversationId: "conv-filed" });
    await client.agents.archive({ ids: ["conv-filed"] });

    expect(await daemon.turns.say({ voice: "sandbox", turn: { prompt: "The watch fired.", conversationId: "conv-filed" } })).toEqual({
        why: expect.any(String),
    });
    expect(daemon.conversations.running("conv-filed")).toBe(false);
    expect(daemon.conversations.queued("conv-filed").items).toEqual([]);
    expect((await client.agents.archived()).agents.map((agent) => agent.id)).toEqual(["conv-filed"]);

    await runAgentTurn(client, { prompt: "and the changelog", conversationId: "conv-filed" });
    expect((await client.agents.archived()).agents).toEqual([]);
    expect(await cardOf(client, "conv-filed")).toMatchObject({ id: "conv-filed" });
});

// A native provider's accounts are picked by the daemon, so one account's spent allowance says nothing about the
// sibling's: filed against the account that refused, whatever the wording.
test("a rate-limited turn is filed as its account's limit even when the provider's wording is not one this daemon knows", async () => {
    const providerRefusals = memoryProviderRefusalStore({});
    const client = clientFor(
        createApp(
            services({
                claudeStore: claudeAccounts("acct-1", "acct-2"),
                providerRefusals,
                async *agent() {
                    yield { kind: "error", code: "rate_limit", message: "429 RESOURCE_EXHAUSTED: no headroom left" };
                    yield { kind: "done" };
                },
            }),
        ),
    );
    await runAgentTurn(client, { prompt: "keep going", conversationId: "conv-limit", agent: "claude", model: "opus", account: "acct-1" });
    await waitFor(
        async () =>
            expect(await providerRefusals.onFile()).toMatchObject({
                claude: [{ kind: "limit", account: "acct-1", model: "opus", message: "429 RESOURCE_EXHAUSTED: no headroom left" }],
            }),
        SETTLES,
    );
});

// A Codex subscription as the translator reads it, refusing every turn exactly as codex-agent.ts emits it: coded, with
// nothing else on it to read.
const codexRefusing = (utilization: number, resetsAt: number, extra: Overrides = {}) =>
    services({
        config: withTranslator,
        cliProxy: {
            ...codexConnectedProxy,
            accounts: async () => ({
                codex: [
                    {
                        name: "codex-user.json",
                        label: "user@example.com",
                        usage: {
                            measuredAt: Date.now() - 60_000,
                            groups: allowanceGroups([{ group: { id: PLAN_GROUP, gates: "all" }, periodSeconds: 18_000, utilization, resetsAt }]),
                        },
                    },
                ],
                grok: [],
                kimi: [],
                gemini: [],
            }),
        },
        async *codexAgent() {
            yield { kind: "error", code: "rate_limit", message: "429 You've hit your usage limit." };
            yield { kind: "done" };
        },
        ...extra,
    });

// The gate before the provider and the reset after it read the same verdict: what the records call spent is held for the
// instant they name, never sent to be refused.
test("a spent allowance on a native runtime carries the reset the translator already knew", async () => {
    const resetsAt = Math.floor(Date.now() / 1000) + 7_200;
    const { facts } = await runAgentTurn(clientFor(createApp(codexRefusing(100, resetsAt))), {
        prompt: "carry on",
        conversationId: "conv-native-limit",
        agent: "codex",
    });
    expect(facts).toContainEqual(
        expect.objectContaining({ kind: "error", code: "rate_limit", held: expect.objectContaining({ ran: false }), resetsAt }),
    );
});

// The bug behind a picker full of green rings over a model that refuses on sight (2026-10-09): the translator picks the
// credential itself, so a routed refusal names no account and is a fact about the model.
test("a routed spent allowance is filed against the model it refused, which every surface then reads spent", async () => {
    const reopensAt = Math.floor(Date.now() / 1000) + 7_200;
    const providerRefusals = memoryProviderRefusalStore({});
    const daemon = codexRefusing(10, reopensAt, { providerRefusals });
    await runAgentTurn(clientFor(createApp(daemon)), {
        prompt: "carry on",
        conversationId: "conv-model-refusal",
        agent: "codex",
        model: "gpt-5.6-sol",
    });

    await waitFor(async () => expect((await providerRefusals.onFile())["codex"]).toMatchObject([{ kind: "limit", model: "gpt-5.6-sol" }]), SETTLES);
    expect((await providerRefusals.onFile())["codex"]?.[0]?.account).toBeUndefined();
    expect(await fleetCapacityOf(daemon, "codex", { id: "gpt-5.6-sol" })).toMatchObject({ kind: "spent", reopensAt });
});

// Turns that fail with `failure` until the test clears it, each opening the same session; what each was sent is kept.
const failing = (
    failure: { readonly code?: "rate_limit" | "context-window-too-small"; readonly message: string; readonly resetsAt?: number },
    before: readonly AgentEvent[] = [],
) => {
    const world = { failing: true };
    const seen: { readonly prompt: string; readonly sessionId: string | undefined }[] = [];
    const daemon = services({
        async *agent({ spec }) {
            seen.push({ prompt: spec.prompt, sessionId: spec.sessionId });
            yield { kind: "session", sessionId: "s-1" };
            yield* before;
            yield world.failing ? { kind: "error", ...failure } : { kind: "delta", text: "on it" };
            yield { kind: "done" };
        },
    });
    return { client: clientFor(createApp(daemon)), daemon, seen, world };
};
const SPENT = { code: "rate_limit", message: "Claude usage limit reached." } as const;

test("a spent allowance holds the turn, and agent.resume runs that same turn again rather than a new message", async () => {
    const { client, seen, world } = failing(SPENT);
    const { facts } = await runAgentTurn(client, { prompt: "ship the parser", conversationId: "conv-held" });
    expect(facts).toContainEqual(expect.objectContaining({ kind: "error", code: "rate_limit", held: expect.objectContaining({ ran: false }) }));

    world.failing = false;
    const { run } = await client.agent.resume({ conversationId: "conv-held" });
    const frames = await collect(await client.agent.attach({ conversationId: "conv-held" }));
    expect(frames[0]).toMatchObject({ kind: "attached", run });
    expect(seen).toHaveLength(2);
    // The same request again, in full, behind a note saying why it's here and that nothing was done.
    expect(seen[1]?.prompt).toContain("ship the parser");
    expect(seen[1]?.prompt).toMatch(/no part of the request below/i);
    // Not onto the refused session: its whole content is the message the provider refused to read.
    expect(seen[1]?.sessionId).toBeUndefined();
    expect(attachedRows(frames)).toContainEqual(expect.objectContaining({ role: "assistant", text: "on it" }));
});

// An uncoded death is a hung runtime or a crashed harness: nothing to repair, so the turn is held whole and the press
// is a re-run. Without the hold, the only way on is the word "Continue" typed into somebody's record.
test("a runtime that dies with no code holds the turn too, and the press re-runs it with no word added", async () => {
    const { client, seen, world } = failing({ message: "Google turn timed out waiting for OpenCode." }, [{ kind: "delta", text: "looking" }]);
    const { facts } = await runAgentTurn(client, { prompt: "fix the pipeline", conversationId: "conv-stopped" });
    // `ran` is true: the provider answered before it hung, so the session still holds the work.
    expect(facts).toContainEqual(expect.objectContaining({ kind: "error", held: expect.objectContaining({ ran: true }) }));

    world.failing = false;
    await client.agent.resume({ conversationId: "conv-stopped" });
    await ended(client, "conv-stopped");
    expect(seen).toHaveLength(2);
    expect(seen[1]?.prompt).toContain("fix the pipeline");
    expect(seen[1]?.prompt).toMatch(/stopped before it finished/i);
    // Onto the session that holds what the dead turn managed, rather than starting the work over.
    expect(seen[1]?.sessionId).toBe("s-1");
});

test("a coded failure is not held, since pressing would only meet the same block again", async () => {
    const { client } = failing({ code: "context-window-too-small", message: "this model cannot hold the turn" });
    const { facts } = await runAgentTurn(client, { prompt: "fix the pipeline", conversationId: "conv-coded" });
    expect(facts.find((fact) => fact.kind === "error")).toMatchObject({ code: "context-window-too-small" });
    expect(facts.find((fact) => fact.kind === "error")).not.toHaveProperty("held");
    expect(await errorCode(client.agent.resume({ conversationId: "conv-coded" }))).toBe("NOT_FOUND");
});

// Nothing held (a Stop, a restart since, a failure that named its fix): a Continue carries the conversation on in its own
// session with the sandbox's note as the whole prompt. The words a client still sends for an older daemon go nowhere.
test("a Continue with nothing held carries the session on, adding no words of the person's", async () => {
    const { client, seen, world } = failing(SPENT);
    world.failing = false;
    await runAgentTurn(client, { prompt: "fix the pipeline", conversationId: "conv-carry" });
    const { rows } = await runAgentTurn(client, { prompt: "Continue", conversationId: "conv-carry", continues: true });
    expect(seen).toHaveLength(2);
    expect(seen[1]?.prompt).toContain(RESUME_NOTES.continued);
    expect(seen[1]?.prompt).not.toMatch(/^Continue$/im);
    expect(seen[1]?.sessionId).toBe("s-1");
    expect(rows.map(({ role }) => role)).toEqual(["notice", "assistant"]);
});

// A Continue pressed on a picture the conversation has left (another window pressed first and that turn ended too) starts
// nothing: a turn it would run spends an allowance nobody meant to spend.
test("a Continue runs the held turn again, and one naming an offer the conversation has moved past starts nothing", async () => {
    const { client, daemon, seen, world } = failing(SPENT);
    const offered = () => offerOf(daemon.agents.get("conv-offer")?.chat, "continue");
    const press = { prompt: "Continue", conversationId: "conv-offer", continues: true } as const;
    await runAgentTurn(client, { prompt: "ship the parser", conversationId: "conv-offer" });
    const first = offered();
    // Refused before it ran, so pressing again at once is refused the same way: the offer says until when.
    expect(first).toMatchObject({ kind: "continue", id: expect.any(String), restsUntil: expect.any(Number) });
    await runAgentTurn(client, { ...press, offer: first?.id });
    expect(seen).toHaveLength(2);
    expect(seen[1]?.prompt).toContain("ship the parser");
    expect(seen[1]?.prompt).not.toContain(RESUME_NOTES.continued);
    const second = offered();
    expect(second?.id).not.toBe(first?.id);

    world.failing = false;
    expect(await errorCode(client.agent.run({ ...press, offer: first?.id }))).toBe("CONFLICT");
    expect(seen).toHaveLength(2);
    await runAgentTurn(client, { ...press, offer: second?.id });
    expect(seen).toHaveLength(3);
    expect(offered()).toBeUndefined();
});

// The card offers Continue from the settle on, while the ended turn's run is still unwinding: a press made in that moment
// waits it out, where it used to be refused as "a turn is already running".
test("a Continue pressed the moment a turn settles goes, though its run is still unwinding", async () => {
    const { client, daemon, seen } = failing({ message: "the runtime died" });
    const pressed = Promise.withResolvers<unknown>();
    let asked = false;
    daemon.conversations.observe((conversationId, event, _before, after) => {
        if (!asked && conversationId === "conv-closing" && event.kind === "settle" && after.phase.kind === "closing") {
            asked = true;
            pressed.resolve(client.agent.run({ prompt: "Continue", conversationId: "conv-closing", continues: true }));
        }
    });
    await runAgentTurn(client, { prompt: "fix the pipeline", conversationId: "conv-closing" });
    expect(await pressed.promise).toMatchObject({ delivered: "started", run: expect.any(String) });
    await waitFor(() => expect(seen).toHaveLength(2), SETTLES);
});

// "Continue at 05:00" books a continuation, never the word "Continue" as the person's message (2026-10-18): when its time
// comes it is the very Continue a press makes now.
describe("a Continue booked for later", () => {
    it("waits in the queue as a continuation, then runs the held turn again as it was, adding no words", async () => {
        const { client, daemon, seen, world } = failing(SPENT);
        await runAgentTurn(client, { prompt: "ship the parser", conversationId: "conv-at" });
        world.failing = false;
        const at = Date.now() + HOUR;
        const book = { conversationId: "conv-at", sendAt: at, messageId: "c-1" };
        const queue = await client.agent.queueContinue(book);
        expect(queue).toMatchObject({ items: [{ id: "c-1", text: "", voice: "person", until: at, continues: true }], paused: "scheduled" });
        // The same press twice books it once.
        expect((await client.agent.queueContinue(book)).items).toHaveLength(1);
        // Booked by the person, it answers the stopped turn: the card leaves Attention.
        const card = await cardOf(client, "conv-at");
        expect(card === undefined ? undefined : laneOf(card)).toBe("active");

        await createTurnResumeScheduler(daemon).tick(at + 1_000);
        await waitFor(() => expect(seen).toHaveLength(2), SETTLES);
        expect(seen[1]?.prompt).toContain("ship the parser");
        expect(seen[1]?.prompt).not.toMatch(/^Continue$/im);
        await waitFor(async () => expect((await queueOf(client, "conv-at"))?.items).toEqual([]), SETTLES);
    });

    // A background job's report, waiting behind the limit when the person booked the turn, stood ahead of the Continue in the
    // queue: at its time the report opened the turn and the held one was dropped with its booking.
    it("goes ahead of the sandbox's own words that waited before it", async () => {
        const { client, daemon, seen, world } = failing({ ...SPENT, resetsAt: Math.round((Date.now() + HOUR) / 1000) });
        await runAgentTurn(client, { prompt: "ship the parser", conversationId: "conv-report" });
        world.failing = false;
        expect(await daemon.turns.say({ voice: "sandbox", turn: { prompt: "The build finished.", conversationId: "conv-report" } })).toMatchObject({ delivered: "queued" });
        const at = Date.now() + 2 * HOUR;
        expect((await client.agent.queueContinue({ conversationId: "conv-report", sendAt: at, messageId: "c-2" })).items).toHaveLength(2);

        await createTurnResumeScheduler(daemon).tick(at + 1_000);
        await waitFor(() => expect(seen.length).toBeGreaterThan(1), SETTLES);
        expect(seen[1]?.prompt).toContain("ship the parser");
    });

    it("is dropped when a turn starts before it goes: that turn already carried the conversation on", async () => {
        const { client, world } = failing(SPENT);
        await runAgentTurn(client, { prompt: "ship the parser", conversationId: "conv-moot" });
        await client.agent.queueContinue({ conversationId: "conv-moot", sendAt: Date.now() + HOUR, messageId: "c-moot" });
        world.failing = false;
        await runAgentTurn(client, { prompt: "actually, start with the lexer", conversationId: "conv-moot" });
        expect((await queueOf(client, "conv-moot"))?.items).toEqual([]);
    });
});

test("dismissing a question ends the turn there: its work settles on its branch, rewindable, and nothing lands in the main tree", async () => {
    const { work, worktree, worktrees } = await checkout("conv1");
    const raised = Promise.withResolvers<string>();
    const filed: { index: number; kind: string }[] = [];
    const client = clientFor(
        createApp(
            services({
                agentWorktrees: worktrees,
                turnCheckpoints: {
                    record: async (_id: string, index: number, anchor: { kind: string }) => void filed.push({ index, kind: anchor.kind }),
                    of: async () => undefined,
                    all: async () => new Map(),
                    truncate: async () => {},
                },
                async *agent(request) {
                    await writeFile(join(worktree, "app.ts"), "line one\nthe agent's work\n");
                    // Exactly what the `ask` tool does: the card names the conversation it parked.
                    const { id, wait } = request.hooks.cards.create(
                        "question",
                        { kind: "question", requestId: "", cancelled: true },
                        request.spec.conversationId,
                    );
                    yield { kind: "question", requestId: id, questions: [] };
                    raised.resolve(id);
                    const { resolved } = await wait(request.signal);
                    yield resolved;
                    yield { kind: "done" };
                },
            }),
        ),
    );
    await client.agent.run({ prompt: "rename Credits?", conversationId: "conv1", isolated: true });
    const dismissal = { kind: "question", requestId: await raised.promise, cancelled: true } as const;
    expect(await cardOf(client, "conv1")).toMatchObject({ status: "awaiting", attention: { question: true } });
    expect(await client.agent.reply(dismissal)).toEqual({ ok: true });

    // Settled by the time the reply answers.
    expect(await cardOf(client, "conv1")).toMatchObject({
        status: "idle",
        attention: { question: false },
        diff: { files: 1, insertions: 1, deletions: 0 },
    });
    expect(await gitOut(work, "status", "--porcelain")).toBe("");
    expect(await gitOut(work, "show", "--name-only", "--format=%s", "agent/conv1")).toContain("app.ts");
    expect(await errorCode(client.agent.reply(dismissal))).toBe("NOT_FOUND");
    // The state the message can be rewound to, filed under that message.
    const rows = attachedRows(await collect(await client.agent.attach({ conversationId: "conv1" })));
    expect(rows[0]).toMatchObject({ role: "user", text: "rename Credits?", checkpointId: "worktree:0" });
    expect(filed).toEqual([{ index: 0, kind: "worktree" }]);
});

test("a steer taken mid-turn lands in the run's frames, and in the record, between what came before and the answer", async () => {
    const taken = Promise.withResolvers<void>();
    const running = Promise.withResolvers<void>();
    const recorded: TranscriptRow[] = [];
    const { transcripts } = services({});
    const client = clientFor(
        createApp(
            services({
                transcripts: { ...transcripts, append: async (_agent, messages) => void recorded.push(...messages) },
                async *agent() {
                    yield { kind: "delta", text: "on it" };
                    // The sentence is over: one still being written would go on above the steer.
                    yield { kind: "text_end" };
                    // Yielding has handed those frames to the pump, so the steer below cannot land ahead of them.
                    running.resolve();
                    await taken.promise;
                    yield { kind: "delta", text: "will do" };
                    yield { kind: "done" };
                },
            }),
        ),
    );
    const { run } = await client.agent.run({ prompt: "ship it", conversationId: "conv-steer", isolated: true });
    await running.promise;
    const steer = { conversationId: "conv-steer", text: "and the tests", messageId: "m-steer" };
    expect(await client.agent.steer(steer)).toEqual({ delivered: "steered", run });
    // The answer was lost and the words sent again: said once, answered as the first time.
    expect(await client.agent.steer(steer)).toEqual({ delivered: "steered", run, duplicate: true });
    taken.resolve();

    const said = [
        ["user", "ship it"],
        ["assistant", "on it"],
        ["user", "and the tests"],
        ["assistant", "will do"],
    ];
    const [head] = await collect(await client.agent.attach({ conversationId: "conv-steer" }));
    expect(head?.kind === "attached" ? head.rows.map(({ role, text }) => [role, text]) : undefined).toEqual(said);
    await waitFor(() => expect(recorded).not.toHaveLength(0), SETTLES);
    expect(recorded.filter((row) => row.role !== "notice").map(({ role, text }) => [role, text])).toEqual(said);
});

describe("the ledger row a turn leaves", () => {
    const EDIT: AgentEvent = {
        kind: "tool_call",
        id: "1",
        name: "Edit",
        category: "edit",
        status: "completed",
        locations: [{ path: `${WORKSPACE_ROOT}/src/parser.ts` }],
    };
    const READ: AgentEvent = { ...EDIT, name: "Read", category: "read" };
    const CHECK: AgentEvent = {
        kind: "tool_call",
        id: "2",
        name: "Bash",
        category: "execute",
        status: "in_progress",
        target: "pnpm test src/parser.test.ts",
    };
    const PASSED: AgentEvent = {
        kind: "tool_call_update",
        id: "2",
        status: "completed",
        content: [{ type: "text", text: "2 passed\n--- [exit 0, 3s]" }],
    };
    const COST: AgentEvent = { kind: "usage", costUsd: 0.2 };

    const rowOf = async (frames: readonly AgentEvent[], extra: Overrides = {}) => {
        const ledger: Record<string, unknown>[] = [];
        const client = clientFor(
            createApp(
                services({
                    async *agent() {
                        yield* frames;
                        yield { kind: "done" };
                    },
                    usage: { record: async (turn) => void ledger.push(turn) },
                    ...extra,
                }),
            ),
        );
        const { facts } = await runAgentTurn(client, { prompt: "fix the parser", conversationId: "conv-row", model: "opus-4-6-thinking" });
        await waitFor(() => expect(ledger).toHaveLength(1), SETTLES);
        return { row: ledger[0] ?? {}, facts, card: await cardOf(client, "conv-row") };
    };

    // Folded off the generic frame stream, so a Codex or Cursor turn is judged the same way a Claude turn is.
    test.each<[string, AgentEvent[], Record<string, unknown>, readonly string[]]>([
        [
            "a refusal before the provider billed anything: its code and its sentence, and no verdict",
            [{ kind: "error", code: "claude-not-entitled", message: "Claude Code is not enabled for this organization" }],
            {
                outcome: "error",
                errorCode: "claude-not-entitled",
                errorMessage: "Claude Code is not enabled for this organization",
                turns: 0,
                costUsd: 0,
            },
            ["searchCalls", "verification", "compactions"],
        ],
        [
            "proven edits: the check that spoke",
            [EDIT, CHECK, PASSED, COST],
            {
                outcome: "ok",
                costUsd: 0.2,
                modelRequested: "opus-4-6-thinking",
                verification: "verified",
                check: "pnpm test src/parser.test.ts",
                filesEdited: 1,
            },
            ["errorCode", "errorMessage"],
        ],
        [
            "unproven edits, its own checklist still open",
            [
                {
                    kind: "todos",
                    items: [
                        { content: "read the parser", status: "completed" },
                        { content: "fix the parser", status: "in_progress" },
                        { content: "test it", status: "pending" },
                    ],
                },
                EDIT,
                { kind: "compact", trigger: "auto", preTokens: 180_000, postTokens: 40_000 },
                { kind: "context_usage", tokens: 148_000, contextWindow: 200_000 },
                COST,
            ],
            {
                outcome: "ok",
                verification: "unproven",
                filesEdited: 1,
                checklistTotal: 3,
                checklistOpen: 2,
                compactions: 1,
                contextTokens: 148_000,
                contextWindow: 200_000,
            },
            ["check"],
        ],
        // Prose is structurally identical to a short answer, so the turn must not be accused in the chat.
        [
            "a promise to act and nothing called",
            [{ kind: "delta", text: "I'll start by finding the topbar code." }, COST],
            { outcome: "ok", toolCalls: 0, filesEdited: 0 },
            [],
        ],
    ])("%s", async (_case, frames, expected, absent) => {
        const { row, facts } = await rowOf(frames);
        expect(row).toMatchObject(expected);
        expect(Object.keys(row).filter((key) => absent.includes(key))).toEqual([]);
        expect(facts.some((fact) => fact.kind === "error")).toBe(expected["outcome"] === "error");
    });

    test("a turn that ends with nothing to show for it is a failure in the chat, on the board and in the row", async () => {
        const { row, facts, card } = await rowOf([READ, { ...READ, id: "3" }, COST]);
        // Must be the last fact before `done`: every reader of a failed turn watches that spot.
        expect(facts.at(-1)).toMatchObject({ kind: "error", message: expect.stringContaining("2 tool calls") });
        // Uncoded on purpose: it's what lets the chat offer a Continue press instead of a dead end.
        expect(facts.at(-1)).not.toHaveProperty("code");
        expect(row).toMatchObject({ outcome: "error", filesEdited: 0, toolCalls: 2 });
        expect(card).toMatchObject({ status: "error" });
    });

    // The append once copied the stamps it knew by name, so an arm added to planning alone was drawn and then dropped.
    test("an arm planning drew rides the row without the append naming the field", async () => {
        const { row } = await withHoldouts("workspaceMap=0.5", () =>
            rowOf([{ kind: "delta", text: "done" }, COST], {
                sandboxSettings: { get: async () => SandboxSettingsSchema.parse({ workspaceMap: true }) },
            }),
        );
        expect(row).toMatchObject({ mapArm: experimentArm("workspace-map-or-none", "conv-row", 0.5), turnIndex: 0 });
    });
});

// Only the land-conflict errand is a client's to compose; every other one is the sandbox's, and a request naming one
// would pass its sender's words off as the sandbox's on the row.
test("a message keeps the land-conflict errand its window composed, and is refused any errand only the sandbox sends", async () => {
    const client = clientFor(createApp(services()));
    const composed = await runAgentTurn(client, { prompt: "resolve it", conversationId: "conv-errand", isolated: true, errand: "land-conflict" });
    expect(composed.rows[0]).toMatchObject({ role: "user", text: "resolve it", errand: "land-conflict" });
    const claimed = await runAgentTurn(client, { prompt: "fix main", conversationId: "conv-claimed", isolated: true, errand: "land-fix" });
    expect(claimed.rows[0]).toMatchObject({ role: "user", text: "fix main" });
    expect(claimed.rows[0]).not.toHaveProperty("errand");
});

// A fresh session opens on another conversation's work without its messages: hung under that conversation, still the
// person's own, and refused at the door when there is no such work to start from.
describe("a fresh session on another conversation's work", () => {
    it("is refused at the door without an origin with a copy of its own, and for a conversation that already exists", async () => {
        const client = clientFor(createApp(services()));
        const freshOf = { conversationId: "conv-origin", kind: "review" } as const;
        expect(await errorCode(client.agent.run({ prompt: "/code-review", conversationId: "conv-rev", isolated: true, freshOf }))).toBe(
            "BAD_REQUEST",
        );
        await runAgentTurn(client, { prompt: "work in the shared tree", conversationId: "conv-origin" });
        expect(await errorCode(client.agent.run({ prompt: "/code-review", conversationId: "conv-rev", isolated: true, freshOf }))).toBe(
            "BAD_REQUEST",
        );
        // A scheduled first message is refused now, not when its time comes and nobody is watching.
        expect(
            await errorCode(
                client.agent.run({ prompt: "/code-review", conversationId: "conv-rev", isolated: true, freshOf, sendAt: Date.now() + 60_000 }),
            ),
        ).toBe("BAD_REQUEST");
        await runAgentTurn(client, { prompt: "own conversation", conversationId: "conv-other", isolated: true });
        expect(
            await errorCode(
                client.agent.run({
                    prompt: "/code-review",
                    conversationId: "conv-other",
                    isolated: true,
                    freshOf: { conversationId: "conv-other-origin", kind: "review" },
                }),
            ),
        ).toBe("BAD_REQUEST");
    });

    // A review booked on a session still at work (sendAfterTurn) waits for that turn, not for a land: it starts the moment
    // the turn rests with work to look at, its link stamped then, so the work it reads is not already stale.
    it("booked on a session still at work, opens the moment that turn rests with work, without anything landing", async () => {
        const { worktree, worktrees } = await checkout("conv-work");
        let release: (() => void) | undefined;
        const gate = new Promise<void>((resolve) => (release = resolve));
        const prompts: string[] = [];
        const turns = services({
            agentWorktrees: worktrees,
            turnCheckpoints: { record: async () => {}, of: async () => undefined, all: async () => new Map(), truncate: async () => {} },
            async *agent(request) {
                prompts.push(request.spec.prompt);
                if (request.spec.conversationId === "conv-work") {
                    await writeFile(join(worktree, "app.ts"), "line one\nthe agent's work\n");
                    await gate;
                }
                yield { kind: "done" };
            },
        });
        // The fake checkout hands every conversation the one worktree, which the land standings never read as work held:
        // the session's is pinned to what the board would say of its finished, unlanded work.
        const standingOf = turns.agents.standingOf;
        Object.assign(turns.agents, { standingOf: (id: string) => (id === "conv-work" ? "ready" : standingOf(id)) });
        const client = clientFor(createApp(turns));
        await startedRun(client, { prompt: "build the thing", conversationId: "conv-work", isolated: true });
        await waitFor(() => expect(prompts).toHaveLength(1), SETTLES);

        const freshOf = { conversationId: "conv-work", kind: "review" } as const;
        const booked = {
            prompt: "/code-review",
            conversationId: "conv-rev",
            isolated: true,
            freshOf,
            sendAfter: "conv-work",
            sendAfterTurn: true,
        } as const;
        expect(await client.agent.run({ ...booked, messageId: "m-rev" })).toEqual({ delivered: "queued" });
        expect((await queueOf(client, "conv-rev"))?.items).toEqual([expect.objectContaining({ id: "m-rev", after: "conv-work", afterTurn: true })]);
        const card = (await client.agents.list()).agents.find((agent) => agent.id === "conv-rev");
        expect(card?.next).toEqual({ kind: "land", after: "conv-work", turn: true, count: 1 });
        // Hung under the work it waits for from the booking on, as the board draws it.
        expect(card?.fresh).toMatchObject({ of: "conv-work", kind: "review" });
        const bookedAt = card?.fresh?.at ?? Number.POSITIVE_INFINITY;

        // Still at work: nothing goes, however often the pass looks.
        const pass = createTurnResumeScheduler(turns);
        await pass.tick();
        expect(prompts).toHaveLength(1);

        release?.();
        await collect(await client.agent.attach({ conversationId: "conv-work" }));
        await pass.tick();
        await waitFor(() => expect(prompts).toHaveLength(2), SETTLES);
        expect(prompts[1]).toContain("/code-review");
        await collect(await client.agent.attach({ conversationId: "conv-rev" }));
        const review = (await client.agents.list()).agents.find((agent) => agent.id === "conv-rev");
        expect(review?.fresh).toMatchObject({ of: "conv-work", kind: "review" });
        // Stamped by the turn that opened it, not by the booking: the work it read is the work as the turn left it.
        expect(review?.fresh?.at).toBeGreaterThan(bookedAt);
    });

    // A batch that runs a few sessions at a time (sendAfterEnd): the next goes once the one before it is over, and one that
    // failed is over, where a wait for its land would hold everything behind it until somebody acted on the failure.
    it("goes once the conversation it waits for has failed, and waits in line behind one that has not started", async () => {
        let release: (() => void) | undefined;
        const gate = new Promise<void>((resolve) => (release = resolve));
        const ran: string[] = [];
        const turns = services({
            async *agent(request) {
                ran.push(request.spec.conversationId ?? "");
                if (request.spec.conversationId === "story-1") {
                    await gate;
                    yield { kind: "error", message: "the app never answered" };
                    return;
                }
                yield { kind: "done" };
            },
        });
        const client = clientFor(createApp(turns));
        await startedRun(client, { prompt: "walk story 1", conversationId: "story-1" });
        await waitFor(() => expect(ran).toEqual(["story-1"]), SETTLES);
        const after = (id: string, before: string) =>
            client.agent.run({ prompt: `walk ${id}`, conversationId: id, messageId: `m-${id}`, sendAfter: before, sendAfterEnd: true });
        expect(await after("story-2", "story-1")).toEqual({ delivered: "queued" });
        expect(await after("story-3", "story-2")).toEqual({ delivered: "queued" });
        expect((await client.agents.list()).agents.find((agent) => agent.id === "story-2")?.next).toEqual({
            kind: "land",
            after: "story-1",
            turn: true,
            count: 1,
        });

        const pass = createTurnResumeScheduler(turns);
        await pass.tick();
        expect(ran).toEqual(["story-1"]);

        release?.();
        await collect(await client.agent.attach({ conversationId: "story-1" }));
        await pass.tick();
        await waitFor(() => expect(ran).toEqual(["story-1", "story-2"]), SETTLES);
        await collect(await client.agent.attach({ conversationId: "story-2" }));
        await pass.tick();
        await waitFor(() => expect(ran).toEqual(["story-1", "story-2", "story-3"]), SETTLES);
        await collect(await client.agent.attach({ conversationId: "story-3" }));
    });

    it("refuses to wait for the turn of a conversation in the shared workspace, which has no work of its own to leave", async () => {
        const client = clientFor(createApp(services()));
        await runAgentTurn(client, { prompt: "work in the shared tree", conversationId: "conv-shared" });
        expect(
            await errorCode(client.agent.run({ prompt: "check it", conversationId: "conv-after", sendAfter: "conv-shared", sendAfterTurn: true })),
        ).toBe("BAD_REQUEST");
        expect(await errorCode(client.agent.run({ prompt: "check it", conversationId: "conv-after", sendAfterTurn: true }))).toBe("BAD_REQUEST");
    });
});

// Over the wire and through the real engine: what a window picks while a turn runs is drawn on the card for every window,
// and the next message, which names nothing, goes there (`agent.pick`, 2026-12-23).
describe("a pick made while a turn runs", () => {
    const pickTurns = () => {
        let release: (() => void) | undefined;
        const gate = new Promise<void>((resolve) => (release = resolve));
        const ran: string[] = [];
        const wired = services({
            async *agent() {
                ran.push("claude");
                await gate;
                yield { kind: "session", sessionId: "s-claude" };
                yield { kind: "done" };
            },
            async *codexAgent() {
                ran.push("codex");
                yield { kind: "session", sessionId: "s-codex" };
                yield { kind: "done" };
            },
            config: withTranslator,
            cliProxy: codexConnectedProxy,
        });
        const client = clientFor(createApp(wired));
        const card = async () => (await client.agents.list()).agents.find((agent) => agent.id === "conv-pick");
        return { client, card, ran, release: () => release?.() };
    };

    test("is taken, stands on the card until a turn begins, and is what the next message runs on", async () => {
        const { client, card, ran, release } = pickTurns();
        await startedRun(client, { prompt: "start", conversationId: "conv-pick", isolated: true });
        await waitFor(() => expect(ran).toEqual(["claude"]), SETTLES);

        const pick = { agent: "codex", harness: "native", model: "gpt-6", effort: "high" } as const;
        expect(await client.agent.pick({ conversationId: "conv-pick", ...pick })).toEqual({ picked: pick });
        expect(await card()).toMatchObject({ status: "running", provider: "claude", picked: pick });

        release();
        await collect(await client.agent.attach({ conversationId: "conv-pick" }));
        // Settled on what it ran on, with the pick beside it.
        await waitFor(
            async () => expect(await card()).toMatchObject({ status: "idle", provider: "claude", account: "default", picked: pick }),
            SETTLES,
        );

        await runAgentTurn(client, { prompt: "carry on", conversationId: "conv-pick", isolated: true });
        expect(ran).toEqual(["claude", "codex"]);
        const after = await card();
        // The account is Codex's own, bound by its session: none of the last provider's was taken along.
        expect(after).toMatchObject({ provider: "codex", model: "gpt-6", effort: "high", account: "codex-subscription" });
        expect(after).not.toHaveProperty("picked");
    });

    test("is NOT_FOUND for a conversation there is none of, and BAD_REQUEST for an account another provider lists", async () => {
        const { client, card, release } = pickTurns();
        release();
        expect(await errorCode(client.agent.pick({ conversationId: "conv-none", agent: "claude", harness: "native" }))).toBe("NOT_FOUND");
        await runAgentTurn(client, { prompt: "start", conversationId: "conv-pick", isolated: true });
        const [codexAccount] = (await codexConnectedProxy.accounts?.())?.codex ?? [];
        const crossed = client.agent.pick({ conversationId: "conv-pick", agent: "claude", harness: "native", account: codexAccount?.name ?? "" });
        await expect(crossed).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("pick it with a Codex model") });
        expect(await card()).not.toHaveProperty("picked");
    });
});
