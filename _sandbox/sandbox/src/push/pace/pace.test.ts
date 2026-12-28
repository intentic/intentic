import { NO_ATTENTION } from "@intentic/sandbox-contract/models/agent-lanes";
import type { NotifyLevel } from "@intentic/sandbox-contract/schemas/agent-people";
import type { PushNotification, PushReach } from "@intentic/sandbox-contract/schemas/push";
import { awaitedOf, FINISHED_STANDS_MS } from "../../conversations/news/news-desk.js";
import { deskClock } from "../../conversations/news/news-desk.testing.js";
import type { PersistedAgent } from "../../conversations/registry/agents-store.js";
import { conversationEntry } from "../../conversations/registry/agents-store.testing.js";
import type { RosterCard } from "../../conversations/registry/projection/board-places.js";
import { awaitingResolved, turnAwaiting, turnFinished } from "../notifications.js";
import type { PushSender } from "../push.js";
import { OPERATORS, peopleAudience } from "../push-audience.js";
import { ASK_GRACE_MS, ASKS_JOIN_MS, createPacedSender, ENDING_GRACE_MS, FIRST_GAP_MS } from "./pace.js";

/* WHAT RINGS A PHONE AND WHAT IT ONLY SHOWS, on a clock moved by hand: a fleet whose chats start and finish, one person
 * who comes and goes, and every notification as their phone would get it. */

const ADA = "ada@example.com";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const TO_ADA = peopleAudience([ADA]);

const world = ({ reach = "smart", unnamed = false }: { readonly reach?: PushReach; readonly unnamed?: boolean } = {}) => {
    const clock = deskClock(1_000_000);
    const cards = new Map<string, RosterCard>();
    const entries = new Map<string, PersistedAgent>();
    const phone: { readonly at: number; readonly title: string; readonly body: string; readonly rings: boolean }[] = [];
    const here = new Set<string>();
    const looked = new Map<string, { at: number; handheld: boolean }>();
    let moved = (): void => undefined;
    const show = async ({ title, body, quiet, silent }: PushNotification) => {
        phone.push({ at: clock.now(), title, body, rings: quiet !== true && silent !== true });
        return { delivered: 1, failed: 0 };
    };
    const sender: PushSender = {
        notify: show,
        notifyIfAway: show,
        notifyOne: show,
        notifyUnnamed: show,
        reached: async () => ({ registered: true, members: unnamed ? [] : [ADA], unnamed }),
        test: show,
        withdraw: async () => ({ delivered: 0, failed: 0 }),
        sent: () => undefined,
    };
    const paced = createPacedSender({
        sender,
        agents: { list: () => [...cards.values()], entry: (id) => entries.get(id) },
        endings: { awaited: awaitedOf, standsMs: FINISHED_STANDS_MS },
        reach: async () => reach,
        roster: async () => ({ callerOf: (email) => ({ email, tier: "owner" }) }),
        presence: {
            here: () => here,
            lastLooked: (email) => looked.get(email),
            visits: (listener) => {
                moved = listener;
                return () => undefined;
            },
        },
        failed: (error) => {
            throw error;
        },
        now: clock.now,
        wake: clock.wake,
    });
    const put = (id: string, card: Partial<RosterCard>, entry: Partial<PersistedAgent>): void => {
        const { social, ...kept } = entries.get(id) ?? conversationEntry({ id, identity: { startedBy: ADA }, social: { owner: { email: ADA, since: 1 }, reactions: [] } });
        entries.set(id, { ...kept, ...entry, social: { ...social, ...entry.social } });
        const base = { id, status: "idle", attention: NO_ATTENTION, provider: "claude", harness: "native", updatedAt: 1, title: id, startedBy: ADA, owner: { email: ADA, since: 1 } } as const;
        cards.set(id, { ...(cards.get(id) ?? base), ...card });
    };
    return {
        clock,
        phone,
        paced,
        rung: () => phone.filter((one) => one.rings).map((one) => one.title),
        leave: (handheld = false) => {
            here.delete(ADA);
            looked.set(ADA, { at: clock.now(), handheld });
            moved();
        },
        come: () => {
            here.add(ADA);
            moved();
        },
        // `by`: whether a person's words started it, or something nobody is waiting on.
        start: (id: string, by: "person" | "watch" = "person") => put(id, { status: "running", board: { lane: "active", why: "none" } }, by === "person" ? { awaited: true } : { awaited: entries.get(id)?.awaited ?? false }),
        finish: async (id: string, { notify, tell = [], said }: { readonly notify?: NotifyLevel; readonly tell?: readonly string[]; readonly said?: boolean } = {}) => {
            const at = clock.now();
            const awaited = entries.get(id)?.awaited === true;
            put(
                id,
                { status: "idle", answeredAt: at, board: { lane: "finished", why: "none" }, told: { finished: { turn: at, at, ...(awaited ? { awaited: true } : {}) } } },
                { answeredAt: at, awaited: false, ...(notify === undefined ? {} : { social: { reactions: [], notify: [{ email: ADA, level: notify, at: 1 }] } }) },
            );
            await paced.ended({ id, words: turnFinished(id, id, { ok: true }), awaited, tell, ...(said === undefined ? {} : { said }) }, TO_ADA);
        },
        open: (id: string) => put(id, { seenAt: clock.now() }, {}),
        ask: (id: string) => paced.notifyIfAway(turnAwaiting(id, "question", { requestId: `q-${id}`, detail: "Which one?" }, id), TO_ADA),
    };
};
// Gone long enough that nothing waits for them to come back, by default ten minutes.
const away = async (options?: Parameters<typeof world>[0], gone = 10 * MINUTE) => {
    const at = world(options);
    at.leave();
    await at.clock.pass(gone);
    return at;
};

test("one agent at work: every ending rings, in its own words", async () => {
    const { start, finish, clock, phone } = await away();
    start("a");
    await finish("a");
    await clock.pass(0);
    expect(phone).toMatchObject([{ title: "Turn finished", body: "a", rings: true }]);
});

test("many at work: each ending joins one quiet summary, and the last one rings", async () => {
    const { start, finish, clock, phone } = await away();
    for (const id of ["a", "b", "c"]) {
        start(id);
    }
    for (const id of ["a", "b", "c"]) {
        await finish(id);
        await clock.pass(MINUTE);
    }
    expect(phone).toMatchObject([
        { title: "1 chat finished", body: "a\n2 still running", rings: false },
        { title: "2 chats finished", body: "a\nb\n1 still running", rings: false },
        { title: "3 chats finished", body: "a\nb\nc", rings: true },
    ]);
});

test("while something keeps running, what finished rings after 30 minutes, then after 1, 2 and 4 hours", async () => {
    const { start, finish, clock, phone } = await away({}, HOUR);
    const from = clock.now();
    start("long");
    // One more done every ten minutes, all day.
    for (let step = 0; step < 100; step += 1) {
        start(`s${step}`);
        await finish(`s${step}`);
        await clock.pass(10 * MINUTE);
    }
    const rang = phone.filter((one) => one.rings).map((one) => one.at - from);
    // It was already an hour since they left, so the first is due at once.
    expect(rang.slice(0, 5)).toEqual([0, HOUR, 3 * HOUR, 7 * HOUR, 11 * HOUR]);
});

test("an ending alone waits out the 30 minutes, and rings though nothing else happens", async () => {
    const at = world();
    at.leave();
    at.start("long");
    at.start("a");
    await at.finish("a");
    await at.clock.pass(ENDING_GRACE_MS);
    expect(at.phone).toMatchObject([{ title: "1 chat finished", rings: false }]);
    await at.clock.pass(FIRST_GAP_MS - ENDING_GRACE_MS - 1);
    expect(at.rung()).toEqual([]);
    await at.clock.pass(1);
    expect(at.rung()).toEqual(["1 chat finished"]);
    await at.clock.pass(12 * HOUR);
    expect(at.rung()).toHaveLength(1);
});

test("coming back starts it over: nothing held is sent, and the next absence begins at 30 minutes", async () => {
    const at = await away({}, HOUR);
    at.start("long");
    at.start("a");
    await at.finish("a");
    await at.clock.pass(0);
    expect(at.rung()).toHaveLength(1);
    at.come();
    at.start("b");
    await at.finish("b");
    await at.clock.pass(HOUR);
    expect(at.phone).toHaveLength(1);
    at.leave();
    at.start("c");
    await at.finish("c");
    await at.clock.pass(FIRST_GAP_MS);
    // Only what finished since they left again.
    expect(at.phone.slice(1)).toMatchObject([
        { title: "1 chat finished", body: "c\n1 still running", rings: false },
        { title: "1 chat finished", body: "c\n1 still running", rings: true },
    ]);
});

test("a chat they opened somewhere else is not in the summary", async () => {
    const at = await away();
    at.start("long");
    at.start("a");
    at.start("b");
    await at.finish("a");
    await at.clock.pass(MINUTE);
    at.open("a");
    await at.finish("b");
    await at.clock.pass(MINUTE);
    expect(at.phone.at(-1)).toMatchObject({ title: "1 chat finished", body: "b\n1 still running" });
});

test("a turn nobody started never rings, not even as the last, and is counted beside the ones they wait for", async () => {
    const at = await away();
    at.start("watch", "watch");
    await at.finish("watch");
    await at.clock.pass(12 * HOUR);
    expect(at.phone).toMatchObject([{ title: "1 chat finished", body: "watch", rings: false }]);
    // Nor does one still at work keep an ending they wait for from ringing.
    at.start("other", "watch");
    at.start("a");
    await at.finish("a");
    await at.clock.pass(0);
    expect(at.phone.at(-1)).toMatchObject({ title: "2 chats finished", body: "a\nand 1 that carried on by itself", rings: true });
});

test("the computer is given five minutes to be looked at again, a phone one", async () => {
    for (const [handheld, grace] of [
        [false, ENDING_GRACE_MS],
        [true, ASK_GRACE_MS],
    ] as const) {
        const at = world();
        at.leave(handheld);
        at.start("a");
        await at.finish("a");
        await at.clock.pass(grace - 1);
        expect(at.phone).toEqual([]);
        await at.clock.pass(1);
        expect(at.rung()).toEqual(["Turn finished"]);
    }
});

test("an ending is not sent to somebody who came back within the wait", async () => {
    const at = world();
    at.leave();
    at.start("a");
    await at.finish("a");
    await at.clock.pass(MINUTE);
    at.come();
    await at.clock.pass(HOUR);
    expect(at.phone).toEqual([]);
});

test("a question rings a minute after they left, more within ten minutes join it quietly, and later ones ring", async () => {
    const at = world();
    at.leave();
    expect(await at.ask("a")).toMatchObject({ skipped: "held for now" });
    await at.clock.pass(ASK_GRACE_MS);
    await at.ask("b");
    await at.clock.pass(ASKS_JOIN_MS);
    await at.ask("c");
    expect(at.phone.map((one) => [one.body, one.rings])).toEqual([
        ["Which one?", true],
        ["Which one?", false],
        ["Which one?", true],
    ]);
});

test("a question answered while it was held is never sent, and one answered after it rang lets the next ring", async () => {
    const at = world();
    at.leave();
    await at.ask("a");
    await at.paced.withdraw(awaitingResolved("a", "q-a"));
    await at.clock.pass(HOUR);
    expect(at.phone).toEqual([]);
    await at.ask("b");
    await at.paced.withdraw(awaitingResolved("b", "q-b"));
    await at.ask("c");
    expect(at.rung()).toHaveLength(2);
});

test("something held is let go of where it no longer waits by the time it is due", async () => {
    const at = world();
    at.leave();
    let waits = true;
    await at.paced.notifyIfAway({ title: "It stopped", body: "" }, TO_ADA, { still: () => waits });
    waits = false;
    await at.clock.pass(HOUR);
    expect(at.phone).toEqual([]);
});

test("a call and an alert ring at once, and nobody at a screen is sent anything", async () => {
    const at = world();
    at.leave();
    await at.paced.notifyIfAway({ title: "Sam is calling", body: "" }, TO_ADA, { weight: "now" });
    expect(at.rung()).toEqual(["Sam is calling"]);
    at.come();
    expect(await at.paced.notifyIfAway({ title: "Sam is calling", body: "" }, TO_ADA, { weight: "now" })).toMatchObject({ skipped: "everyone is watching" });
    expect(at.phone).toHaveLength(1);
});

test("a chat they asked to be told of rings by itself among many, and is not said again in the summary", async () => {
    const at = await away();
    for (const id of ["long", "a", "b"]) {
        at.start(id);
    }
    await at.finish("a", { tell: [ADA] });
    await at.finish("b", { notify: "all" });
    await at.clock.pass(HOUR);
    expect(at.phone.map(({ title, body, rings }) => [title, body, rings])).toEqual([
        ["Turn finished", "a", true],
        ["Turn finished", "b", true],
    ]);
});

test("Everything sends each ending as it comes; Only when it needs me sends none but the ones asked for", async () => {
    const all = world({ reach: "all" });
    all.leave();
    all.start("long");
    all.start("a");
    await all.finish("a");
    expect(all.rung()).toEqual(["Turn finished"]);
    const asks = await away({ reach: "asks" });
    asks.start("a");
    asks.start("b");
    await asks.finish("a");
    await asks.clock.pass(12 * HOUR);
    expect(asks.phone).toEqual([]);
    await asks.ask("c");
    await asks.finish("b", { tell: [ADA] });
    expect(asks.phone.map(({ title, rings }) => [title, rings])).toEqual([
        ["c: a question for you", true],
        ["Turn finished", true],
    ]);
});

test("an assistant's words ring however many agents are at work, but not somebody who wants only what needs them", async () => {
    for (const [reach, rung] of [
        ["smart", ["Turn finished"]],
        ["asks", []],
    ] as const) {
        const at = await away({ reach });
        at.start("long");
        at.start("home", "watch");
        await at.finish("home", { said: true });
        await at.clock.pass(MINUTE);
        expect(at.rung()).toEqual([...rung]);
    }
});

test("a watch's own news is shown without a sound, and not at all to somebody who wants only what needs them", async () => {
    const smart = await away();
    await smart.paced.notifyIfAway({ title: "Turn finished", body: "nightly" }, TO_ADA, { weight: "news" });
    expect(smart.phone).toMatchObject([{ rings: false }]);
    const asks = await away({ reach: "asks" });
    expect(await asks.paced.notifyIfAway({ title: "Turn finished", body: "nightly" }, TO_ADA, { weight: "news" })).toMatchObject({ skipped: "they chose not to hear it" });
});

test("a device that names nobody is sent the sandbox's own news as before", async () => {
    const at = world({ unnamed: true });
    at.leave();
    expect(await at.paced.notifyIfAway({ title: "The disk is nearly full", body: "" }, OPERATORS)).toMatchObject({ delivered: 1 });
    expect(at.rung()).toEqual(["The disk is nearly full"]);
});

test("stopped, it holds nothing and wakes for nothing", async () => {
    const at = world();
    at.leave();
    await at.ask("a");
    at.paced.stop();
    expect(at.clock.armed()).toBe(false);
});
