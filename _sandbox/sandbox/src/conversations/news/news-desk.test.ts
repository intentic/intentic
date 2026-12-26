import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { homeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { IN_MEMORY } from "@intentic/base/sqlite";
import { framedSummary } from "../../auth/fleet-scope.js";
import { childActor } from "../../auth/principal.js";
import type { Caller } from "../../auth/auth.js";
import type { DomainEventMap } from "../../seams/domain-events.js";
import { openConversationsDb } from "../../store/conversations-db.js";
import { beginTurn } from "../actor/conversation-actors.testing.js";
import type { BeginTurn } from "../actor/conversation-decide.js";
import { fleetStoreOver, memoryFleet } from "../registry/agents-registry.testing.js";
import type { FleetStore } from "../registry/agents-registry.js";
import { conversationEntry } from "../registry/agents-store.testing.js";
import { ASKS_STAND_MS, BOOT_QUIET_MS, FINISHED_STANDS_MS, openNewsDesk } from "./news-desk.js";

/* THE DESK OVER A REAL FLEET, on a clock of the suite's own: what it tells, when, and that whatever it told stands on the
   card of whoever it was told to. */

const ADA = "ada@example.com";
const OWNER: Caller = { email: ADA, tier: "owner" };
const QUESTION: AgentEvent = { kind: "question", requestId: "q1", questions: [] } as unknown as AgentEvent;
const ANSWERED: AgentEvent = { kind: "resolved", requestId: "q1" } as unknown as AgentEvent;
const ANSWER: AgentEvent = { kind: "text", text: "Done." } as unknown as AgentEvent;

const started = async (store: FleetStore = fleetStoreOver(openConversationsDb(IN_MEMORY)), from = 1_000_000) => {
    let at = from;
    let due: { readonly at: number; readonly run: () => void } | undefined;
    const fleet = memoryFleet(store);
    const told: string[] = [];
    let ended: (turn: DomainEventMap["turn.finished"]) => void = () => undefined;
    const desk = openNewsDesk({
        agents: fleet.agents,
        turns: (listener) => {
            ended = listener;
            return () => undefined;
        },
        told: ({ kind, card, turn }) => told.push([kind, card.id, ...(turn?.closing === undefined ? [] : [turn.closing])].join(":")),
        failed: (error) => {
            throw error;
        },
        now: () => at,
        wake: (afterMs, run) => {
            const armed = { at: at + afterMs, run };
            due = armed;
            return () => {
                due = due === armed ? undefined : due;
            };
        },
    });
    // The reading writes before it tells, so each run is let finish before the clock goes on.
    const pass = async (ms: number): Promise<void> => {
        const until = at + ms;
        while (due !== undefined && due.at <= until) {
            const { at: when, run } = due;
            due = undefined;
            at = Math.max(at, when);
            run();
            await new Promise((resolve) => setImmediate(resolve));
        }
        at = until;
    };
    await fleet.agents.init();
    await pass(BOOT_QUIET_MS + 1_000);
    // A turn Ada sent, or one that began `byItself`: a report, a wake, a resume.
    const turn = async (id: string, over: Partial<BeginTurn> = {}, byItself = false): Promise<void> => {
        const opening = { conversationId: id, isolated: false, prompt: "Tidy up", profile: { agent: "claude", harness: "native" }, startedBy: ADA, owner: { email: ADA } } as const;
        await beginTurn(fleet.conversations, { ...opening, ...(byItself ? {} : { typed: "sent" as const }), ...over }, at);
    };
    const settle = async (id: string, frames: readonly AgentEvent[] = [ANSWER], said: Partial<DomainEventMap["turn.finished"]> = {}): Promise<void> => {
        for (const frame of frames) {
            fleet.conversations.send(id, { kind: "frame", frame }, at);
        }
        await fleet.conversations.send(id, { kind: "settle" }, at).settled;
        ended({ conversationId: id, prompt: "Tidy up", outcome: { ok: true }, ...said });
    };
    const news = (id: string, caller: Caller | undefined = OWNER) => {
        const card = fleet.agents.list().find((agent) => agent.id === id);
        return card === undefined ? undefined : framedSummary(caller, card)?.news;
    };
    return { fleet, desk, told, pass, turn, settle, news, at: () => at, armed: () => due !== undefined };
};

test("an ending is told once, after it has stood, and its card carries it until its reader opens it", async () => {
    const { fleet, told, pass, turn, settle, news, at, armed } = await started();
    await turn("c1");
    await settle("c1");
    const ending = at();
    await pass(FINISHED_STANDS_MS - 1_000);
    expect([told, news("c1")]).toEqual([[], undefined]);
    await pass(2_000);
    expect(told).toEqual(["finished:c1"]);
    expect(news("c1")).toMatchObject({ id: `finished-${ending}`, kind: "finished" });
    // Another member, who took no part in it, is told nothing by its card.
    expect(news("c1", { email: "bob@example.com", tier: "maintainer" })).toBeUndefined();
    await pass(60_000);
    expect(told).toHaveLength(1);
    // Nothing is owed: an idle fleet costs no reading at all.
    expect(armed()).toBe(false);
    await fleet.agents.markSeen("c1", { owner: true }, at());
    expect(news("c1")).toBeUndefined();
});

test("a chat that goes on before its ending has stood was never news", async () => {
    const { told, pass, turn, settle } = await started();
    await turn("c1");
    await settle("c1");
    await pass(4_000);
    await turn("c1", {}, true);
    await pass(60_000);
    expect(told).toEqual([]);
    await settle("c1");
    await pass(FINISHED_STANDS_MS + 1_000);
    expect(told).toEqual(["finished:c1"]);
});

test("an ask is told after a moment, again when it asks again, and never while its card says otherwise", async () => {
    const { fleet, told, pass, turn, news, at } = await started();
    await turn("c1");
    fleet.conversations.send("c1", { kind: "frame", frame: QUESTION });
    await pass(1_000);
    expect(told).toEqual([]);
    await pass(ASKS_STAND_MS + 3_000);
    expect(told).toEqual(["asks:c1"]);
    const first = news("c1");
    expect(first?.kind).toBe("asks");
    fleet.conversations.send("c1", { kind: "frame", frame: ANSWERED }, at());
    // Answered: its card says so at once, before the desk has read it.
    expect(news("c1")).toBeUndefined();
    await pass(1_000);
    fleet.conversations.send("c1", { kind: "frame", frame: { ...QUESTION, requestId: "q2" } as AgentEvent }, at());
    await pass(ASKS_STAND_MS + 1_000);
    expect(told).toEqual(["asks:c1", "asks:c1"]);
    expect(news("c1")?.id).not.toBe(first?.id);
});

test("an ending waits for the land under way, and is told once that is through", async () => {
    const { fleet, told, pass, turn, settle, at } = await started();
    await turn("c1", { isolated: true });
    fleet.conversations.send("c1", { kind: "land-leased" }, at());
    await settle("c1");
    await pass(5 * 60_000);
    expect(told).toEqual([]);
    fleet.conversations.send("c1", { kind: "land-released" }, at());
    await pass(FINISHED_STANDS_MS + 1_000);
    expect(told).toEqual(["finished:c1"]);
});

test("a turn a person had a hand in is told in a subagent's or a routine's chat; the ones nobody did are not", async () => {
    const { fleet, told, pass, turn, settle, at } = await started();
    const extension = { id: "intentic.pipelines", job: "pipeline-repair" };
    await turn("parent");
    await turn("sub", { startedBy: childActor("parent") }, true);
    await turn("run", { extension }, true);
    await settle("sub");
    await settle("run");
    await pass(30_000);
    expect(told).toEqual([]);
    await turn("sub");
    await turn("run");
    await settle("sub");
    await settle("run");
    await pass(30_000);
    expect(told.splice(0).toSorted()).toEqual(["finished:run", "finished:sub"]);
    // Joined by a person while it ran: the routine's is theirs now, the subagent's still its parent's to hear.
    for (const id of ["sub", "run"]) {
        await turn(id, {}, true);
        fleet.conversations.send(id, { kind: "person-steered" }, at());
        await settle(id);
    }
    await pass(30_000);
    expect(told).toEqual(["finished:run"]);
});

test("an assistant with nothing to say to a signal is no news; its words, and an answer to its person, are", async () => {
    const home = homeConversationId(ADA);
    const { told, pass, turn, settle, news } = await started();
    const signal = { speaker: { kind: "sandbox", source: "automation:scrolling" } } as const;
    await turn(home, { home: true }, true);
    await settle(home, [ANSWER], { ...signal, closing: "Nothing to say." });
    await pass(30_000);
    expect([told, news(home)]).toEqual([[], undefined]);
    await turn(home, {}, true);
    await settle(home, [ANSWER], { ...signal, closing: "Twenty minutes of videos." });
    await pass(30_000);
    expect(told).toEqual([`finished:${home}:Twenty minutes of videos.`]);
});

test("a restart tells nothing twice, and nothing from before the sandbox told any news", async () => {
    const store = fleetStoreOver(openConversationsDb(IN_MEMORY));
    store.agents.save([conversationEntry({ id: "old", identity: { startedBy: ADA }, social: { owner: { email: ADA, since: 1 }, reactions: [] }, answeredAt: 500 })]);
    const before = await started(store);
    expect(before.told).toEqual([]);
    // Its card says what stands unread, as it did.
    expect(before.news("old")).toEqual({ id: "finished-500", kind: "finished", at: 500 });
    await before.turn("c1");
    await before.settle("c1");
    await before.pass(30_000);
    const carried = before.news("c1");
    before.desk.stop();

    const after = await started(store, before.at());
    await after.pass(60_000);
    expect(after.told).toEqual([]);
    expect(after.news("c1")).toEqual(carried);
});

test("an ending a restart fell on is told once the sandbox is back", async () => {
    const store = fleetStoreOver(openConversationsDb(IN_MEMORY));
    const before = await started(store);
    await before.turn("c1");
    await before.settle("c1");
    before.desk.stop();
    const after = await started(store, before.at());
    expect(after.told).toEqual(["finished:c1"]);
});
