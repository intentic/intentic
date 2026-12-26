import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { type Ref, ref } from "vue";
import {
    acquireStreamSlot,
    measuredProtocol,
    recordProtocols,
    resetStreamBudget,
    setStreamCapacity,
    setStreamOverflow,
    streamCapacity,
    streamPermits,
} from "../streamBudget";

const FREE = Number.POSITIVE_INFINITY;

describe(`what a route can carry`, () => {
    it.each<[`local` | `local-insecure` | `public` | undefined, string | undefined, boolean, number]>([
        // What was measured decides on any address: the Linux app's WebKitGTK spoke HTTP/1.1 to the certified loopback name.
        [`local`, `http/1.1`, false, 4],
        [`public`, `http/1.1`, false, 4],
        [`local-insecure`, `h2`, true, FREE],
        [`local`, `h3`, true, FREE],
        // Unmeasured, WebKit's loopback is read as HTTP/1.1 and a tunnel as multiplexed; Blink and Gecko reach the certified
        // name over h2, so capping them there would push a third window to the tunnel.
        [`local`, undefined, true, 4],
        [`local`, undefined, false, FREE],
        [`local-insecure`, undefined, false, 4],
        [`public`, undefined, true, FREE],
        [undefined, undefined, true, FREE],
    ])(`%s over %s, WebKit %s, carries %s streams`, (kind, protocol, webkit, streams) => {
        expect(streamCapacity(kind, protocol, webkit)).toBe(streams);
    });

    // /events makes a window live; sharing its queue with attaches is how a window ends up frozen on a stale view.
    it(`splits a capped budget into pools that spend it exactly, and an uncapped one into none`, () => {
        const pools = [`events`, `attach`] as const;
        expect(pools.map((pool) => streamPermits(`local`, `http/1.1`, pool))).toEqual([2, 2]);
        expect(pools.map((pool) => streamPermits(`local`, `h2`, pool))).toEqual([FREE, FREE]);
    });

    it(`knows an origin's protocol from its timed responses, kept through one that hides its timing, and plain http outright`, () => {
        const timing = (name: string, nextHopProtocol: string) => ({ name, nextHopProtocol });
        expect(measuredProtocol(`https://box.example:4750`)).toBeUndefined();
        recordProtocols([timing(`https://box.example:4750/health`, `h2`), timing(`https://box.example:4750/agent/attach`, ``)]);
        expect(measuredProtocol(`https://box.example:4750`)).toBe(`h2`);
        expect(measuredProtocol(`https://box.example:4751`)).toBeUndefined();
        expect(measuredProtocol(`http://127.0.0.1:47148`)).toBe(`http/1.1`);
    });
});

// Without Web Locks in this DOM stand-in, so the single-realm fallback path.
describe(`acquireStreamSlot`, () => {
    // A permit asked for, and what has come of it so far, read without awaiting it.
    const ask = (
        claim?: { readonly shown: Ref<boolean>; readonly giveUp: () => void },
        options: { signal?: AbortSignal; stream?: `events` | `attach` } = {},
    ) => {
        const asked = { settled: false, release: undefined as (() => void) | undefined };
        void acquireStreamSlot(
            options.stream ?? `attach`,
            options.signal,
            claim === undefined ? undefined : { wanted: () => claim.shown.value, giveUp: claim.giveUp },
        ).then((release) => Object.assign(asked, { settled: true, release }));
        return asked;
    };
    // A chat's own stream, wanted while a pane shows it.
    const chat = (shown: boolean) => ({ shown: ref(shown), giveUp: jest.fn() });
    const after = (ms = 0): Promise<void> => advanceTimersByTimeAsync(ms);
    const overflow = jest.fn<() => boolean>();

    beforeEach(() => {
        jest.useFakeTimers();
        resetStreamBudget();
        overflow.mockReset().mockReturnValue(false);
        setStreamOverflow(overflow);
        setStreamCapacity(() => 1);
    });
    afterEach(() => void jest.useRealTimers());

    it(`never queues on a transport that multiplexes, watched or not`, async () => {
        setStreamCapacity(() => FREE);
        const all = [...Array.from({ length: 50 }, () => ask()), ask(chat(false))];
        await after();
        expect(all.every((asked) => asked.release !== undefined)).toBe(true);
    });

    it(`admits up to capacity in each kind's own pool, and hands a freed slot on in the order asked, once`, async () => {
        const [first, second, third] = [ask(), ask(), ask()];
        const events = ask(undefined, { stream: `events` });
        await after();
        expect([first, second, third, events].map((asked) => asked.settled)).toEqual([true, false, false, true]);
        // A second release that freed another slot would let two streams past a capacity of one.
        first.release?.();
        first.release?.();
        await after();
        expect([second.settled, third.settled]).toEqual([true, false]);
        second.release?.();
        await after();
        expect(third.settled).toBe(true);
    });

    it(`stands down a caller aborted before or while queued, stranding no slot and reading as no overflow`, async () => {
        const held = ask();
        await after();
        const controller = new AbortController();
        const queued = ask(undefined, { signal: controller.signal });
        const unwatched = ask(chat(false), { signal: controller.signal });
        await after();
        controller.abort();
        const late = ask(undefined, { signal: AbortSignal.abort() });
        await after(10_000);
        for (const asked of [queued, unwatched, late]) {
            expect(asked).toEqual({ settled: true, release: undefined });
        }
        expect(overflow).not.toHaveBeenCalled();
        held.release?.();
        const next = ask();
        await after();
        expect(next.release).not.toBeUndefined();
    });

    // The tunnel has no cap, so a stuck window demotes to it and opens; waiting instead reads as a frozen workspace.
    it(`leaves the transport rather than waiting on a permit that is not coming, and waits where there is no other`, async () => {
        const held = ask();
        const queued = ask();
        await after(10_000);
        expect([overflow.mock.calls.length > 0, queued.settled]).toEqual([true, false]);
        held.release?.();
        await after();
        expect(queued.settled).toBe(true);
        overflow.mockReturnValue(true);
        const third = ask();
        await after(5_000);
        expect(third.release).not.toBeUndefined();
    });

    it(`still opens a window's one /events stream with no other transport, since without it the window never lives`, async () => {
        ask(undefined, { stream: `events` });
        const queued = ask(undefined, { stream: `events` });
        await after(5_000);
        expect(queued.release).not.toBeUndefined();
    });

    // Two chats nobody was looking at once held both permits on plain-HTTP loopback, and the chat on screen waited behind
    // them for the whole turn, its question shown only by a reload.
    it(`gives a watched stream the permit of one looked away from, whose own release then frees nothing`, async () => {
        const idle = chat(true);
        const idling = ask(idle);
        await after();
        idle.shown.value = false;
        const watched = ask(chat(true));
        await after(499);
        expect(watched.settled).toBe(false);
        await after(1);
        expect([watched.settled, idle.giveUp.mock.calls.length]).toEqual([true, 1]);
        idling.release?.();
        const third = ask();
        await after();
        expect(third.settled).toBe(false);
        watched.release?.();
        await after(10_000);
        // Taken over once, never given back a second time when its hold would have run out.
        expect([third.settled, idle.giveUp.mock.calls.length]).toEqual([true, 1]);
    });

    // A terminal or a command stream says nothing of itself, and keeps what it holds.
    it.each([
        [`a stream being watched`, chat(true)],
        [`one that says nothing of itself`, undefined],
    ])(`never takes the permit of %s`, async (_whose, holder) => {
        ask(holder);
        await after();
        const waiting = ask(chat(true));
        await after(10_000);
        expect(waiting.settled).toBe(false);
        expect(holder?.giveUp.mock.calls ?? []).toEqual([]);
    });

    it(`asks nobody to give up when a permit is free, or once the watched stream that asked has stopped`, async () => {
        const idle = chat(true);
        setStreamCapacity(() => 2);
        ask(idle);
        await after();
        idle.shown.value = false;
        ask(chat(true));
        const controller = new AbortController();
        ask(chat(true), { signal: controller.signal });
        await after();
        controller.abort();
        await after(4_998);
        expect(idle.giveUp).not.toHaveBeenCalled();
    });

    // Five running agents in tabs and one chat on screen: those nobody saw kept asking, which read as a starved pool.
    it(`leaves a stream nobody watches out of the queue until it is shown, starving nothing`, async () => {
        const hidden = chat(false);
        const waiting = ask(hidden);
        const other = ask();
        await after(60_000);
        expect([waiting.settled, other.settled, overflow.mock.calls.length]).toEqual([false, true, 0]);
        other.release?.();
        await after();
        expect(waiting.settled).toBe(false);
        hidden.shown.value = true;
        await after();
        expect(waiting.settled).toBe(true);
        const next = ask();
        await after();
        expect(next.settled).toBe(false);
    });

    it(`drops a waiting stream from the queue when it stops being watched, without reading as starved`, async () => {
        const held = ask();
        const leaving = chat(true);
        await after();
        const waiting = ask(leaving);
        await after(1_000);
        leaving.shown.value = false;
        await after(10_000);
        expect(overflow).not.toHaveBeenCalled();
        held.release?.();
        const next = ask();
        await after();
        expect([next.settled, waiting.settled]).toEqual([true, false]);
    });

    it(`opens an unwatched stream once the transport stops rationing`, async () => {
        const permits = ref(1);
        setStreamCapacity(() => permits.value);
        const waiting = ask(chat(false));
        await after(5_000);
        expect(waiting.settled).toBe(false);
        permits.value = FREE;
        await after();
        expect(waiting.settled).toBe(true);
    });

    it(`gives a held permit back once nobody has watched it for five seconds, and keeps it through a glance away`, async () => {
        const held = chat(true);
        const holding = ask(held);
        await after();
        held.shown.value = false;
        await after(4_999);
        held.shown.value = true;
        await after(30_000);
        expect(held.giveUp).not.toHaveBeenCalled();
        held.shown.value = false;
        await after(5_000);
        expect(held.giveUp).toHaveBeenCalledTimes(1);
        const next = ask();
        await after();
        holding.release?.();
        const third = ask();
        await after();
        expect([next.settled, third.settled]).toEqual([true, false]);
    });
});
