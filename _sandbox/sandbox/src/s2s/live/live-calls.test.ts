import { LIVE_BEAT_MS, LIVE_RING_MS, LIVE_SEAT_GRACE_MS, LIVE_SEATS_MAX, LIVE_SILENT_MS, type LiveFrame, type LiveSignal } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { CallContact } from "../calls/call-client.js";
import type { CallCaller, CallHandlers } from "../calls/call-door.js";
import type { ContactRow } from "../contacts/contacts-store.js";
import { createLiveCalls, type LiveCalls, type LivePerson } from "./live-calls.js";
import type { Ended } from "./live-log.js";

// Whole calls between sandboxes that talk in memory, by a clock the test holds: who rings, who is seated, what reaches whom,
// and the line each side is left with. Ada hosts throughout; the others know her and not each other, as contacts are pairs.

const START = Date.parse("2026-12-27T09:00:00Z");
const ALL = { message: true };

interface Box {
    readonly calls: LiveCalls;
    readonly lines: Ended[];
    readonly rings: string[];
    readonly quiets: string[];
    readonly woken: string[];
    readonly lead: LivePerson;
    readonly other: LivePerson;
}

type Down = "asleep" | "outdated" | undefined;

const network = (names: readonly string[]) => {
    const boxes = new Map<string, Box>();
    const down = new Map<string, Down>();
    const rows = new Map<string, Partial<ContactRow>>();
    // What crossed between sandboxes, as "from>to method".
    const crossed: string[] = [];
    const rowOf = (at: string, to: string): ContactRow =>
        unstubbed<ContactRow>("contact", {
            id: to,
            state: "accepted",
            name: undefined,
            theirGrants: undefined,
            // SAFETY: the hub reads the message grant and the document's name alone.
            grants: ALL as never,
            document: { name: to } as never,
            ...rows.get(`${at}>${to}`),
        });
    for (const name of names) {
        const call: CallContact = async (to, method, input) => {
            crossed.push(`${name}>${to.id} ${method}`);
            const state = down.get(to.id);
            if (state !== undefined) {
                return state === "asleep" ? { ok: false, status: 0, message: "did not answer" } : { ok: false, status: 400, code: "unknown_kind", message: "does not know the call" };
            }
            const handler = boxes.get(to.id)?.calls.handlers[method] as ((input: unknown, who: CallCaller) => Promise<{ status: number; body: unknown }>) | undefined;
            const answer = await handler?.(JSON.parse(JSON.stringify(input)), unstubbed<CallCaller>("caller", { row: rowOf(to.id, name) }));
            // SAFETY: the answer of the very method asked for, as the door would hand it on.
            return (answer?.status === 200 ? { ok: true, value: answer.body } : { ok: false, status: answer?.status ?? 0, message: "refused", body: answer?.body }) as never;
        };
        const lines: Ended[] = [];
        const rings: string[] = [];
        const quiets: string[] = [];
        const woken: string[] = [];
        const calls = createLiveCalls({
            call,
            contacts: { get: async (id) => (names.includes(id) ? rowOf(name, id) : undefined) },
            name: async () => name,
            now: Date.now,
            logger: { info: () => undefined, warn: (_: object, message?: string) => expect(message).toBeUndefined() },
            changed: () => undefined,
            wake: async (to) => {
                woken.push(to.id);
            },
            rings: (from, { by }) => rings.push(`${by} at ${from.id}`),
            quiet: (_, how) => quiets.push(how),
            ended: async (ended) => {
                lines.push(ended);
            },
        });
        const person = (who: string): LivePerson => ({ email: `${who}@${name}.test`, name: who });
        boxes.set(name, { calls, lines, rings, quiets, woken, lead: person(name), other: person(`${name}-2`) });
    }
    const box = (name: string): Box => {
        const found = boxes.get(name);
        if (found === undefined) {
            throw new Error(`no ${name}`);
        }
        return found;
    };
    return { box, down, rows, crossed };
};

const offer = (from: string, to: string, seq = 0): LiveSignal => ({ kind: "offer", from, to, seq, sdp: `offer ${seq}` });
const candidate = (from: string, to: string, seq: number): LiveSignal => ({ kind: "candidate", from, to, seq, candidate: `candidate ${seq}`, mid: "0", line: 0 });
const answerTo = (signal: LiveSignal): LiveSignal => ({ kind: "answer", from: signal.to, to: signal.from, seq: 0, of: signal.seq, sdp: "answer" });

// A browser in a call: everything its stream said, read until the test lets go.
const browser = (box: Box, id: string, seat: string, who = box.lead) => {
    const frames: LiveFrame[] = [];
    const closing = new AbortController();
    const reading = (async () => {
        for await (const frame of box.calls.watch(who, id, seat, 0, closing.signal)) {
            frames.push(frame);
        }
    })();
    return {
        frames,
        signals: () => frames.flatMap((frame) => (frame.kind === "signals" ? frame.signals : [])),
        ended: () => frames.find((frame) => frame.kind === "ended"),
        close: async () => {
            closing.abort();
            await reading;
        },
    };
};
const settled = async (ms = 0): Promise<void> => {
    await advanceTimersByTimeAsync(ms);
};
const only = (box: Box) => {
    const [call, more] = box.calls.list("nobody", () => true);
    if (call === undefined || more !== undefined) {
        throw new Error("not one call");
    }
    return call;
};
const states = (box: Box): string[] => only(box).seats.map((seat) => `${seat.sandbox}:${seat.state}`);
const started = async (net: ReturnType<typeof network>, to: readonly string[], sdp?: string) => {
    const ada = net.box("ada");
    const made = await ada.calls.start(ada.lead, { ring: to.map((contact) => ({ contact, ...(sdp === undefined ? {} : { sdp }) })), video: false });
    const window = browser(ada, made.call.id, made.seat);
    await settled();
    return { ada, id: made.call.id, seat: made.seat, window };
};
// Whoever leads at `name` answers what rings there, in a browser of their own.
const answered = async (box: Box, id: string) => {
    const { ring } = only(box);
    if (ring === undefined) {
        throw new Error("nothing rings");
    }
    const made = await box.calls.join(box.lead, id, { seat: ring.seat, signals: ring.signals.filter((signal) => signal.kind === "offer").map(answerTo) });
    const window = browser(box, id, made.seat);
    await settled();
    return { ...made, window };
};

beforeEach(() => {
    jest.useFakeTimers({ now: START });
});
afterEach(() => {
    jest.useRealTimers();
});

test("the offer rings with the call, and the answer is all that crosses back", async () => {
    const net = network(["ada", "bob"]);
    const { ada, id, seat, window } = await started(net, ["bob"], "the offer");
    const bob = net.box("bob");
    expect(bob.rings).toEqual(["ada at ada"]);
    const { ring } = only(bob);
    expect(ring?.signals).toEqual([{ kind: "offer", from: seat, to: ring?.seat ?? "", seq: 0, sdp: "the offer" }]);

    net.crossed.length = 0;
    const theirs = await answered(bob, id);
    expect(theirs.seat).toBe(ring?.seat ?? "");
    expect(net.crossed[0]).toBe("bob>ada live.join");
    expect(window.signals()).toEqual([expect.objectContaining({ kind: "answer", from: theirs.seat, to: seat })]);
    expect(states(ada)).toEqual(["ada:in", "bob:in"]);
    expect(states(bob)).toEqual(["ada:in", "bob:in"]);
    expect(bob.quiets).toEqual(["answered"]);
    expect(only(ada).seats[1]).toMatchObject({ name: "bob", contact: "bob" });

    await ada.calls.say(ada.lead, id, seat, [candidate(seat, theirs.seat, 1)]);
    await settled();
    expect(theirs.window.signals().map((signal) => signal.kind)).toEqual(["offer", "candidate"]);

    await settled(125_000);
    await bob.calls.leave(bob.lead, id, theirs.seat);
    await settled();
    expect(window.ended()).toEqual({ kind: "ended" });
    expect(ada.calls.list("nobody", () => true)).toEqual([]);
    expect(bob.calls.list("nobody", () => true)).toEqual([]);
    expect(ada.lines.map(({ direction, log }) => ({ direction, ...log }))).toEqual([{ direction: "out", outcome: "answered", video: false, seconds: 125 }]);
    expect(bob.lines.map(({ direction, log }) => ({ direction, ...log }))).toEqual([{ direction: "in", outcome: "answered", video: false, seconds: 125, by: "ada" }]);
});

test("what the caller says while it is still ringing waits for whoever answers", async () => {
    const net = network(["ada", "bob"]);
    const { ada, id, seat } = await started(net, ["bob"], "the offer");
    const bob = net.box("bob");
    const to = only(ada).seats[1]?.id ?? "";
    await ada.calls.say(ada.lead, id, seat, [candidate(seat, to, 1), candidate(seat, to, 2)]);
    expect(only(bob).ring?.signals.map((signal) => signal.seq)).toEqual([0, 1, 2]);
});

test("three who know only the host are each reached by the others", async () => {
    const net = network(["ada", "bob", "cyn"]);
    const { ada, id, seat, window } = await started(net, ["bob", "cyn"], "the offer");
    const bob = await answered(net.box("bob"), id);
    const cyn = await answered(net.box("cyn"), id);
    expect(states(net.box("bob"))).toEqual(["ada:in", "bob:in", "cyn:in"]);
    expect(window.signals()).toHaveLength(2);

    // Cyn came last, so she offers to the one already there, over a host that is neither of them.
    await net.box("cyn").calls.say(net.box("cyn").lead, id, cyn.seat, [offer(cyn.seat, bob.seat)]);
    await settled();
    expect(bob.window.signals().at(-1)).toMatchObject({ kind: "offer", from: cyn.seat });
    await net.box("bob").calls.say(net.box("bob").lead, id, bob.seat, [answerTo(offer(cyn.seat, bob.seat))]);
    await settled();
    expect(cyn.window.signals().at(-1)).toMatchObject({ kind: "answer", from: bob.seat });

    // The host hangs up; the two go on over its sandbox until one of them does too.
    await settled(60_000);
    await ada.calls.leave(ada.lead, id, seat);
    await settled();
    expect(states(net.box("cyn"))).toEqual(["ada:left", "bob:in", "cyn:in"]);
    await net.box("cyn").calls.leave(net.box("cyn").lead, id, cyn.seat);
    await settled();
    expect(bob.window.ended()).toEqual({ kind: "ended" });
    expect(ada.lines.map(({ row, log }) => [row.id, log.outcome, log.people])).toEqual([
        ["bob", "answered", 3],
        ["cyn", "answered", 3],
    ]);
    expect(net.box("bob").lines[0]?.log).toEqual({ outcome: "answered", video: false, seconds: 60, people: 3, by: "ada" });
});

test("one contact is rung into a call going on, and at most a full house", async () => {
    const guests = Array.from({ length: LIVE_SEATS_MAX }, (_, index) => `guest${index}`);
    const net = network(["ada", ...guests]);
    const { ada, id, seat } = await started(net, ["guest0"]);
    await answered(net.box("guest0"), id);
    await ada.calls.invite(ada.lead, id, { seat, ring: guests.slice(1, -1).map((contact) => ({ contact, sdp: "later" })) });
    await settled();
    expect(only(net.box("guest3")).ring?.signals).toHaveLength(1);
    await expect(ada.calls.invite(ada.lead, id, { seat, ring: [{ contact: "guest7" }] })).rejects.toThrow("at most 8");
    await expect(net.box("guest0").calls.invite(net.box("guest0").lead, id, { seat, ring: [{ contact: "ada" }] })).rejects.toThrow();
});

test("the same contact is not rung twice over", async () => {
    const net = network(["ada", "bob"]);
    const { ada, id, seat } = await started(net, ["bob"]);
    await expect(ada.calls.invite(ada.lead, id, { seat, ring: [{ contact: "bob" }] })).rejects.toThrow("being rung already");
    await expect(ada.calls.start(ada.lead, { ring: [{ contact: "bob" }, { contact: "bob" }], video: false })).rejects.toThrow("being rung already");
    expect(ada.calls.list("nobody", () => true)).toHaveLength(1);
});

test("nobody takes it: missed on both sides, and quiet by itself", async () => {
    const net = network(["ada", "bob"]);
    const { ada, window } = await started(net, ["bob"]);
    const bob = net.box("bob");
    await settled(LIVE_RING_MS + 1_000);
    expect(bob.quiets).toEqual(["missed"]);
    expect(window.ended()).toMatchObject({ kind: "ended" });
    expect(ada.lines.map(({ log, unheard }) => [log.outcome, unheard])).toEqual([["missed", false]]);
    expect(bob.lines.map(({ log }) => log.outcome)).toEqual(["missed"]);
});

test("turned away: over at once, and each side's line says so", async () => {
    const net = network(["ada", "bob"]);
    const { ada, id, window } = await started(net, ["bob"]);
    const bob = net.box("bob");
    await bob.calls.decline(id);
    await settled();
    expect(window.ended()).toMatchObject({ kind: "ended" });
    expect(bob.quiets).toEqual(["declined"]);
    expect([...ada.lines, ...bob.lines].map(({ log }) => log.outcome)).toEqual(["declined", "declined"]);
});

test("hung up while it rings: it stops ringing over there and is missed", async () => {
    const net = network(["ada", "bob"]);
    const { ada, id, seat } = await started(net, ["bob"]);
    await settled(5_000);
    await ada.calls.leave(ada.lead, id, seat);
    await settled();
    const bob = net.box("bob");
    expect(bob.quiets).toEqual(["missed"]);
    expect(bob.calls.list("nobody", () => true)).toEqual([]);
    expect(bob.lines.map(({ log }) => log.outcome)).toEqual(["missed"]);
});

test("in a group, one who misses it can still come in while the others talk", async () => {
    const net = network(["ada", "bob", "cyn"]);
    const { id } = await started(net, ["bob", "cyn"]);
    await answered(net.box("bob"), id);
    const cyn = net.box("cyn");
    await settled(LIVE_RING_MS + 1_000);
    expect(cyn.lines.map(({ log }) => log.outcome)).toEqual(["missed"]);
    expect(only(cyn).ring).toBeUndefined();
    const late = await cyn.calls.join(cyn.lead, id, { signals: [] });
    const window = browser(cyn, id, late.seat);
    await settled();
    expect(states(net.box("bob"))).toEqual(["ada:in", "bob:in", "cyn:missed", "cyn:in"]);
    await window.close();
    await settled(LIVE_SEAT_GRACE_MS);
    expect(states(net.box("bob")).at(-1)).toBe("cyn:left");
});

test("two answer at one sandbox: the first has the seat that rang, the other one of their own", async () => {
    const net = network(["ada", "bob"]);
    const { ada, id } = await started(net, ["bob"]);
    const bob = net.box("bob");
    const seat = only(bob).ring?.seat ?? "";
    const [first, second] = await Promise.all([
        bob.calls.join(bob.lead, id, { seat, signals: [] }),
        bob.calls.join(bob.other, id, { seat, signals: [] }),
    ]);
    await settled();
    expect(first.seat).toBe(seat);
    expect(second.seat).not.toBe(seat);
    expect(only(ada).seats.map((each) => each.name)).toEqual(["ada", "bob", "bob-2"]);
    // They sit at one sandbox, so what they say to each other goes no further than it.
    net.crossed.length = 0;
    await bob.calls.say(bob.lead, id, first.seat, [offer(first.seat, second.seat)]);
    expect(net.crossed).toEqual([]);
});

test("a sandbox asleep is started and rung again; one that never comes is told it was called", async () => {
    const net = network(["ada", "bob"]);
    net.down.set("bob", "asleep");
    const { ada } = await started(net, ["bob"], "the offer");
    await settled(7_000);
    expect(ada.woken).toEqual(["bob"]);
    net.down.delete("bob");
    await settled(3_000);
    expect(only(net.box("bob")).ring?.signals).toHaveLength(1);

    const other = network(["ada", "bob"]);
    other.down.set("bob", "asleep");
    const gone = await started(other, ["bob"]);
    await settled(LIVE_RING_MS + 4_000);
    expect(gone.ada.lines.map(({ log, unheard }) => [log.outcome, unheard])).toEqual([["unreachable", true]]);
});

test("a build from before calls is said to be one, at once", async () => {
    const net = network(["ada", "bob"]);
    net.down.set("bob", "outdated");
    const { ada, window } = await started(net, ["bob"]);
    const last = window.frames.findLast((frame) => frame.kind === "call");
    expect(last?.kind === "call" ? last.call.seats[1] : undefined).toMatchObject({ state: "unreachable", reason: "bob runs a build from before calls" });
    expect(ada.lines.map(({ log, unheard }) => [log.outcome, unheard])).toEqual([["unreachable", false]]);
});

test("a stream that drops keeps its seat for a moment and reads on where it was", async () => {
    const net = network(["ada", "bob"]);
    const { ada, id, seat, window } = await started(net, ["bob"]);
    const theirs = await answered(net.box("bob"), id);
    await window.close();
    await net.box("bob").calls.say(net.box("bob").lead, id, theirs.seat, [candidate(theirs.seat, seat, 0)]);
    await settled(LIVE_SEAT_GRACE_MS - 1_000);
    expect(states(ada)).toEqual(["ada:in", "bob:in"]);
    const back = browser(ada, id, seat);
    await settled(LIVE_SEAT_GRACE_MS * 2);
    expect(back.signals()).toHaveLength(1);
    expect(states(ada)).toEqual(["ada:in", "bob:in"]);
    await back.close();
    await settled(LIVE_SEAT_GRACE_MS + 1_000);
    expect(theirs.window.ended()).toEqual({ kind: "ended" });
});

test("a host that forgot the call is noticed at the next beat, as lost and not as hung up", async () => {
    const net = network(["ada", "bob"]);
    const { id, ada, seat } = await started(net, ["bob"]);
    const theirs = await answered(net.box("bob"), id);
    net.down.set("bob", "asleep");
    await ada.calls.leave(ada.lead, id, seat);
    net.down.delete("bob");
    await settled(LIVE_BEAT_MS + 1_000);
    expect(theirs.window.ended()).toEqual({ kind: "ended", lost: true });
});

test("a guest that went silent is given up after a while", async () => {
    const net = network(["ada", "bob", "cyn"]);
    const { ada, id } = await started(net, ["bob", "cyn"]);
    await answered(net.box("bob"), id);
    await answered(net.box("cyn"), id);
    net.down.set("ada", "asleep");
    await settled(LIVE_SILENT_MS - LIVE_BEAT_MS);
    expect(states(ada)).toEqual(["ada:in", "bob:in", "cyn:in"]);
    await settled(LIVE_BEAT_MS * 3);
    expect(ada.lines).toHaveLength(2);
});

test("an answer the host never got is no call answered", async () => {
    const net = network(["ada", "bob"]);
    const { id } = await started(net, ["bob"]);
    const bob = net.box("bob");
    const seat = only(bob).ring?.seat ?? "";
    net.down.set("ada", "asleep");
    await expect(bob.calls.join(bob.lead, id, { seat, signals: [] })).rejects.toThrow("did not answer");
    expect(states(bob)).toEqual(["ada:in", "bob:missed"]);
    net.down.delete("ada");
    await settled(LIVE_RING_MS + LIVE_BEAT_MS + 1_000);
    expect(bob.lines.map(({ log }) => log.outcome)).toEqual(["missed"]);
});

test("a contact speaks for its own seats alone, and only about calls it was rung into", async () => {
    const net = network(["ada", "bob", "cyn", "eve"]);
    const { ada, id, seat, window } = await started(net, ["bob", "cyn"]);
    const bob = await answered(net.box("bob"), id);
    const cyn = await answered(net.box("cyn"), id);
    const from = (name: string) => unstubbed<CallCaller>("caller", { row: unstubbed<ContactRow>("contact", { id: name, name: undefined, state: "accepted", theirGrants: undefined, grants: ALL as never, document: { name } as never }) });
    const say = ada.calls.handlers["live.say"] as NonNullable<CallHandlers["live.say"]>;
    const joins = ada.calls.handlers["live.join"] as NonNullable<CallHandlers["live.join"]>;
    const seen = window.signals().length;
    const signal = new AbortController().signal;
    // Cyn may not speak as Bob, nor hang up for him; Eve was never rung.
    await say({ call: id, signals: [offer(bob.seat, seat, 9)], left: bob.seat }, from("cyn"), signal);
    expect((await say({ call: id, signals: [offer(cyn.seat, seat, 9)] }, from("eve"), signal)).status).toBe(404);
    expect((await joins({ call: id, name: "eve", signals: [] }, from("eve"), signal)).status).toBe(404);
    await settled();
    expect(window.signals()).toHaveLength(seen);
    expect(states(ada)).toEqual(["ada:in", "bob:in", "cyn:in"]);
    // Nobody but a contact that rang here moves a guest's list.
    const seats = net.box("bob").calls.handlers["live.seats"] as NonNullable<CallHandlers["live.seats"]>;
    expect((await seats({ call: id, seats: [], ended: true }, from("cyn"), signal)).status).toBe(404);
    // And a window here reads and speaks from no seat but its own.
    await expect(ada.calls.say(ada.other, id, seat, [offer(seat, bob.seat)])).rejects.toThrow("no seat of yours");
    await expect(ada.calls.watch(ada.other, id, seat, 0, undefined).next()).rejects.toThrow("no seat of yours");
});

test("a contact that may not message is neither rung nor heard", async () => {
    const net = network(["ada", "bob"]);
    net.rows.set("ada>bob", { grants: { message: false } as never });
    await expect(started(net, ["bob"])).rejects.toThrow("may not send messages here");
    const other = network(["ada", "bob"]);
    other.rows.set("bob>ada", { grants: { message: false } as never });
    const { ada } = await started(other, ["bob"]);
    expect(other.box("bob").rings).toEqual([]);
    expect(ada.lines.map(({ log }) => log.outcome)).toEqual(["unreachable"]);
});

test("a contact that rings without end is refused, not queued", async () => {
    const net = network(["ada", "bob"]);
    for (let ring = 0; ring < 6; ring += 1) {
        await started(net, ["bob"]);
    }
    expect(net.box("bob").rings).toHaveLength(4);
});
