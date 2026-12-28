import { IN_MEMORY } from "@intentic/base/sqlite";
import { RESUME_NOTES, withResumeNote } from "@intentic/sandbox-contract/events/resume";
import type { ErrorFrame } from "../frames/classify-failure.js";
import { beginTurn } from "../../../conversations/actor/conversation-actors.testing.js";
import { restoreLimitHolds } from "../../../conversations/actor/limit-hold.js";
import { fleetStoreOver } from "../../../conversations/registry/agents-registry.testing.js";
import { openConversationsDb } from "../../../store/conversations-db.js";
import { type Internet, provideInternet } from "../../../system/listeners/internet.js";
import { OUTAGE_MAX_ATTEMPTS, providerOutage, recordProviderFailure, recordProviderSuccess } from "../../../usage/serviceability/provider-health.js";
import type { HeldTurn } from "./holds/held-turn.js";
import { heldFleet, PROMPT } from "./holds/held-fleet.testing.js";
import { goesOnceBack, INTERNET_LOOK_MS, INTERNET_SPREAD_MS } from "./turn-resume.js";

/* A TURN HELD FOR THE INTERNET CONNECTION (2026-12-28). A line that dropped overnight was read as the provider being down:
   its six tries were spent within 38 minutes, the hour it had to come back passed, and in the morning the agent sat
   waiting for somebody to press. The clock and the connection here are the test's own. */

const NOW = Date.UTC(2026, 11, 28, 22);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const PROVIDER = "claude";

const net = { is: "gone" as Internet, asked: 0 };
let undo = (): void => {};
beforeEach(() => {
    Object.assign(net, { is: "gone", asked: 0 });
    undo = provideInternet({
        ask: async () => {
            net.asked += 1;
            return net.is;
        },
        linkUpSince: () => undefined,
    });
});
afterEach(() => {
    undo();
    recordProviderSuccess(PROVIDER);
});

const input = (conversationId: string) => ({ conversationId, prompt: PROMPT, agent: PROVIDER, harness: "native" as const });
const offline = (id = "c1"): HeldTurn => ({ input: input(id), reason: "outage", offline: true, ran: true });
const outage = (id = "c1"): HeldTurn => ({ input: input(id), reason: "outage", ran: true });
const LOST: ErrorFrame = { kind: "error", code: "provider-outage", message: "The sandbox lost its internet connection.", own: true, offline: true, autoResume: "scheduled" };

const RETRY = { turnBreaks: { outage: "retry" } };
type Fleet = Awaited<ReturnType<typeof heldFleet>>;

// The pass as its own clock runs it, every quarter of a minute from `from` to `until`.
const passes = async (at: Fleet, from: number, until: number, step = INTERNET_LOOK_MS): Promise<void> => {
    for (let now = from; now <= until; now += step) {
        await at.tick(now);
    }
};

test("a turn cut off at ten in the evening goes by itself within a minute of the line coming back at eight", async () => {
    const at = await heldFleet({ settings: RETRY });
    await at.strand(offline(), NOW, LOST);
    await passes(at, NOW + 10_000, NOW + 10 * HOUR, 5 * MINUTE);
    expect(at.started).toEqual([]);
    expect(at.held()).toMatchObject({ offline: true, fired: false });
    expect(providerOutage(PROVIDER)).toBeUndefined();
    // What the card and the chat say of it meanwhile: it goes by itself, and what for.
    expect(at.agents.get("c1")).toMatchObject({
        next: { kind: "rerun", offline: true },
        chat: { ending: { reason: "outage", offline: true, scheduled: true } },
    });

    net.is = "online";
    const back = NOW + 10 * HOUR + 1_000;
    await passes(at, back, back + MINUTE);
    expect(at.started.map((turn) => turn.prompt)).toEqual([withResumeNote(PROMPT, RESUME_NOTES.offline)]);
    expect(at.held()).toBeUndefined();
});

test("a sign-in page is not the internet back", async () => {
    const at = await heldFleet({ settings: RETRY });
    await at.strand(offline(), NOW, LOST);
    net.is = "unclear";
    await passes(at, NOW + 10_000, NOW + 10 * MINUTE);
    expect(at.started).toEqual([]);
});

test("a fleet that waited goes within half a minute of the return, never all at once, and in the same order after another look", async () => {
    const at = await heldFleet({ settings: RETRY });
    const ids = Array.from({ length: 20 }, (_, n) => `forest-${n}`);
    for (const id of ids) {
        await at.strand(offline(id), NOW, LOST);
    }
    await at.tick(NOW + HOUR);
    net.is = "online";
    const back = NOW + 2 * HOUR;
    const wentIn: number[] = [];
    for (let now = back; now <= back + INTERNET_SPREAD_MS; now += 1_000) {
        const before = at.started.length;
        await at.tick(now);
        wentIn.push(at.started.length - before);
    }
    expect(at.started.map((turn) => turn.conversationId).toSorted()).toEqual(ids.toSorted());
    expect(Math.max(...wentIn)).toBeLessThanOrEqual(4);
    for (const id of ids) {
        expect(goesOnceBack(id, back)).toBeWithin(back, back + INTERNET_SPREAD_MS);
    }
});

test("a whole weekend without internet is waited out, and past three days the turn is left for a press, whole", async () => {
    const at = await heldFleet({ settings: RETRY });
    await at.strand(offline(), NOW, LOST);
    await passes(at, NOW + HOUR, NOW + 72 * HOUR, 6 * HOUR);
    expect(at.held()).toMatchObject({ offline: true, fired: false });

    net.is = "online";
    await passes(at, NOW + 72 * HOUR + MINUTE, NOW + 72 * HOUR + 3 * MINUTE);
    expect(at.started).toEqual([]);
    expect(at.held()).toMatchObject({ input: { prompt: PROMPT }, fired: true });
    expect(at.agents.get("c1")).toMatchObject({ status: "error", chat: { offers: [{ kind: "continue" }] } });
    expect(at.agents.get("c1")?.failure).toContain("three days");
    expect(at.agents.get("c1")?.next).toBeUndefined();
});

test("a computer that restarts while offline goes on waiting, from when the turn was first held", async () => {
    const store = fleetStoreOver(openConversationsDb(IN_MEMORY));
    const before = await heldFleet({ settings: RETRY, store });
    await before.strand(offline(), NOW, LOST);
    await before.tick(NOW + HOUR);

    const at = await heldFleet({ settings: RETRY, store });
    expect(restoreLimitHolds(at.services)).toBe(1);
    expect(at.held()).toMatchObject({ reason: "outage", offline: true, recordedAt: NOW, fired: false });
    expect(at.agents.get("c1")?.next).toMatchObject({ kind: "rerun", offline: true });
    await passes(at, NOW + 3 * HOUR, NOW + 4 * HOUR, MINUTE);
    expect(at.started).toEqual([]);
    net.is = "online";
    await passes(at, NOW + 5 * HOUR, NOW + 5 * HOUR + MINUTE);
    expect(at.started).toHaveLength(1);
});

/* WHAT ENDS THE WAIT: the same as ends any held turn's. */

test("a new message ends the wait: nothing goes again behind it", async () => {
    const at = await heldFleet({ settings: RETRY });
    await at.strand(offline(), NOW, LOST);
    await beginTurn(at.conversations, { conversationId: "c1", isolated: true, prompt: "Never mind", profile: { agent: PROVIDER, harness: "native" } }, NOW + HOUR);
    at.conversations.send("c1", { kind: "resume-superseded" });
    await at.conversations.send("c1", { kind: "settle" }, NOW + HOUR + 1_000).settled;
    net.is = "online";
    await passes(at, NOW + 2 * HOUR, NOW + 2 * HOUR + MINUTE);
    expect([at.started, at.held()]).toEqual([[], undefined]);
});

test("a Stop ends the wait", async () => {
    const at = await heldFleet({ settings: RETRY });
    await at.strand(offline(), NOW, LOST);
    at.conversations.send("c1", { kind: "resume-dropped", cancelled: true });
    net.is = "online";
    await passes(at, NOW + HOUR, NOW + HOUR + MINUTE);
    expect([at.started, at.held()]).toEqual([[], undefined]);
});

test("nobody is asked whether the internet is back where the conversation waits for a press, until its answer changes", async () => {
    const at = await heldFleet({ settings: { turnBreaks: { outage: "wait" } } });
    await at.strand(offline(), NOW, { ...LOST, autoResume: "available" });
    net.is = "online";
    await passes(at, NOW + 10_000, NOW + 80 * HOUR, HOUR);
    expect([net.asked, at.started]).toEqual([0, []]);
    expect(at.held()).toMatchObject({ offline: true, fired: false });
    expect(at.agents.get("c1")).toMatchObject({ status: "error", chat: { ending: { reason: "outage", offline: true } } });

    const again = await heldFleet({ settings: { turnBreaks: { outage: "wait" } } });
    await again.strand(offline(), NOW, { ...LOST, autoResume: "available" });
    again.answer(RETRY);
    await passes(again, NOW + HOUR, NOW + HOUR + MINUTE);
    expect(again.started).toHaveLength(1);
});

/* WHERE THE TWO MEET: a provider down as the line drops, or a line that had been dead for seconds and still read as up. */

test("a turn held for its provider spends no try while the internet is gone, and waits for that instead", async () => {
    const at = await heldFleet({ settings: RETRY });
    const { retryAt } = recordProviderFailure(PROVIDER, NOW);
    await at.strand(outage(), NOW);
    await at.tick(retryAt);
    expect(at.started).toEqual([]);
    expect(at.held()).toMatchObject({ offline: true, recordedAt: NOW });
    expect(providerOutage(PROVIDER)).toBeUndefined();
    await passes(at, retryAt + MINUTE, NOW + 12 * HOUR, 10 * MINUTE);
    expect(at.started).toEqual([]);

    net.is = "online";
    await passes(at, NOW + 12 * HOUR + MINUTE, NOW + 12 * HOUR + 2 * MINUTE);
    expect(at.started).toHaveLength(1);
});

test("a provider found down once the internet is back is waited for on its own clock, its hour counted from then", async () => {
    const at = await heldFleet({ settings: RETRY });
    await at.strand(offline(), NOW, LOST);
    await at.tick(NOW + HOUR);
    net.is = "online";
    const back = NOW + 8 * HOUR;
    await at.tick(back);
    // Another conversation's turn went first and its provider failed it.
    const { retryAt } = recordProviderFailure(PROVIDER, back + 1);
    await at.tick(back + INTERNET_SPREAD_MS);
    expect(at.started).toEqual([]);
    expect(at.held()).not.toHaveProperty("offline");
    expect(at.held()).toMatchObject({ reason: "outage", recordedAt: back + INTERNET_SPREAD_MS });
    await at.tick(Math.max(retryAt, back + INTERNET_SPREAD_MS));
    expect(at.started).toHaveLength(1);
    expect(providerOutage(PROVIDER)?.attempt).toBe(1);
});

test("a provider that is down with the internet up is retried and given up on as before", async () => {
    net.is = "online";
    const at = await heldFleet({ settings: RETRY });
    let now = NOW;
    for (let tries = 1; tries <= OUTAGE_MAX_ATTEMPTS; tries += 1) {
        const { retryAt } = recordProviderFailure(PROVIDER, now);
        await at.strand(outage(), now);
        now = retryAt;
        await at.tick(now - 1);
        expect(at.started).toHaveLength(tries - 1);
        await at.tick(now);
        expect(at.started).toHaveLength(tries);
    }
    recordProviderFailure(PROVIDER, now);
    await at.strand(outage(), now);
    await at.tick(now + HOUR);
    expect(at.held()).toMatchObject({ reason: "outage", fired: false });
    await at.tick(now + HOUR + 1);
    expect(at.started).toHaveLength(OUTAGE_MAX_ATTEMPTS);
    expect(at.held()).toBeUndefined();
});
