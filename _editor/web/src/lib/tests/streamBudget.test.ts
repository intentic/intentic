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
    type StreamKind,
} from "../streamBudget";

beforeEach(() => {
    resetStreamBudget();
});

// Acquires and discards a slot, the shape most assertions need. Runs without Web Locks in this DOM stand-in,
// exercising the single-realm fallback path.
const take = async (signal?: AbortSignal): Promise<(() => void) | undefined> => acquireStreamSlot(`attach`, signal);

describe(`streamCapacity`, () => {
    it(`caps whatever the browser did not negotiate as h2 or h3, on any address`, () => {
        // The Linux app's WebKitGTK spoke HTTP/1.1 to the certified loopback name, which was assumed h2 by its kind.
        for (const kind of [`local`, `local-insecure`, `public`] as const) {
            expect(streamCapacity(kind, `http/1.1`)).toBe(4);
            expect(streamCapacity(kind, `h2`)).toBe(Number.POSITIVE_INFINITY);
            expect(streamCapacity(kind, `h3`)).toBe(Number.POSITIVE_INFINITY);
        }
    });

    it(`reads an unmeasured loopback route as HTTP/1.1 under WebKit and an unmeasured tunnel as multiplexed`, () => {
        expect(streamCapacity(`local`, undefined, true)).toBe(4);
        expect(streamCapacity(`local-insecure`, undefined, true)).toBe(4);
        expect(streamCapacity(`public`, undefined, true)).toBe(Number.POSITIVE_INFINITY);
        expect(streamCapacity(undefined, undefined, true)).toBe(Number.POSITIVE_INFINITY);
    });

    // A netd too old to send Timing-Allow-Origin leaves the protocol unknown for good: Blink and Gecko reach the
    // certified loopback name over h2, so capping them there would push a third window or stream to the tunnel.
    it(`leaves the certified loopback name uncapped for engines that multiplex it, and plain HTTP capped for all`, () => {
        expect(streamCapacity(`local`, undefined, false)).toBe(Number.POSITIVE_INFINITY);
        expect(streamCapacity(`local-insecure`, undefined, false)).toBe(4);
        expect(streamCapacity(`local`, `http/1.1`, false)).toBe(4);
    });

    it(`leaves the browser room for ordinary requests`, () => {
        // The point: connections are shared with ordinary requests, so streams may not claim all of them.
        expect(streamCapacity(`local`, `http/1.1`)).toBeLessThan(6);
    });
});

describe(`measuredProtocol`, () => {
    const timing = (name: string, nextHopProtocol: string) => ({ name, nextHopProtocol });

    it(`knows an origin's protocol once one of its responses was timed, and nothing before`, () => {
        expect(measuredProtocol(`https://box.example:4750`)).toBeUndefined();
        recordProtocols([timing(`https://box.example:4750/health`, `http/1.1`), timing(`https://tunnel.example/health`, `h2`)]);
        expect(measuredProtocol(`https://box.example:4750`)).toBe(`http/1.1`);
        expect(measuredProtocol(`https://tunnel.example`)).toBe(`h2`);
        expect(measuredProtocol(`https://box.example:4751`)).toBeUndefined();
    });

    it(`reads a plain http address as HTTP/1.1 before any response was timed, as every browser speaks it there`, () => {
        // A folder on the user's own computer: its server is the sandbox's own address, so its kind says nothing.
        expect(measuredProtocol(`http://127.0.0.1:47148`)).toBe(`http/1.1`);
        expect(streamCapacity(`public`, measuredProtocol(`http://127.0.0.1:47148`))).toBe(4);
    });

    it(`keeps what it knew through a response that hides its timing`, () => {
        // A cross-origin response without Timing-Allow-Origin reads as "", which says nothing about the connection.
        recordProtocols([timing(`https://box.example/health`, `h2`), timing(`https://box.example/agent/attach`, ``)]);
        expect(measuredProtocol(`https://box.example`)).toBe(`h2`);
    });
});

describe(`streamPermits`, () => {
    it(`splits the capped budget into pools that spend it exactly`, () => {
        // Disjoint and exhaustive: every permit belongs to one pool, and pools must never sum past capacity.
        const pools = streamPermits(`local`, undefined, `events`) + streamPermits(`local`, undefined, `attach`);
        expect(pools).toBe(streamCapacity(`local`, undefined));
    });

    it(`keeps a permit for liveness that the attaches cannot take`, () => {
        // /events makes a window live; sharing its queue with attaches is how a window ends up frozen on a stale view.
        expect(streamPermits(`local`, `http/1.1`, `events`)).toBe(2);
        expect(streamPermits(`local`, `http/1.1`, `attach`)).toBe(2);
    });

    it(`rations nothing on a transport that multiplexes`, () => {
        for (const stream of [`events`, `attach`] satisfies StreamKind[]) {
            expect(streamPermits(`local`, `h2`, stream)).toBe(Number.POSITIVE_INFINITY);
            expect(streamPermits(`public`, `h3`, stream)).toBe(Number.POSITIVE_INFINITY);
            expect(streamPermits(`public`, undefined, stream)).toBe(Number.POSITIVE_INFINITY);
        }
    });
});

describe(`acquireStreamSlot`, () => {
    it(`never queues on a transport that multiplexes`, async () => {
        setStreamCapacity(() => Number.POSITIVE_INFINITY);
        const slots = await Promise.all(Array.from({ length: 50 }, () => take()));
        expect(slots.every((release) => release !== undefined)).toBe(true);
    });

    it(`admits up to capacity and parks the rest`, async () => {
        setStreamCapacity(() => 2);
        expect(await take()).toEqual(expect.any(Function));
        expect(await take()).toEqual(expect.any(Function));

        let third = false;
        void take().then(() => (third = true));
        await Promise.resolve();
        expect(third).toBe(false);
    });

    it(`counts each kind against its own pool`, async () => {
        // Saturating the attaches must not cost /events its own permit.
        setStreamCapacity(() => 1);
        expect(await acquireStreamSlot(`attach`)).toEqual(expect.any(Function));
        expect(await acquireStreamSlot(`events`)).toEqual(expect.any(Function));
    });

    it(`hands a freed slot to a waiter`, async () => {
        setStreamCapacity(() => 1);
        const first = await take();
        let second: (() => void) | undefined;
        const queued = take().then((release) => (second = release));

        first?.();
        await queued;
        expect(second).toEqual(expect.any(Function));
    });

    it(`serves waiters in the order they asked, the order Web Locks grants in`, async () => {
        // Use one queueing policy regardless of the browser primitive.
        setStreamCapacity(() => 1);
        const held = await take();
        const order: string[] = [];
        let firstRelease: (() => void) | undefined;
        const first = take().then((release) => {
            order.push(`first`);
            firstRelease = release;
        });
        const second = take().then((release) => order.push(`second`) && release);

        held?.();
        await first;
        expect(order).toEqual([`first`]);

        // Parked, not dropped: the one behind it gets its turn as soon as the stream ahead ends.
        firstRelease?.();
        await second;
        expect(order).toEqual([`first`, `second`]);
    });

    it(`releases only once however often the caller calls it`, async () => {
        setStreamCapacity(() => 1);
        const first = await take();
        first?.();
        first?.();
        // A double release that decremented twice would let two streams past a capacity of one.
        expect(await take()).toEqual(expect.any(Function));
        let extra = false;
        void take().then(() => (extra = true));
        await Promise.resolve();
        expect(extra).toBe(false);
    });

    it(`stands down a caller aborted while queued, without stranding its slot`, async () => {
        setStreamCapacity(() => 1);
        const held = await take();
        const controller = new AbortController();
        const queued = take(controller.signal);
        controller.abort();
        expect(await queued).toBeUndefined();

        // The abandoned waiter must not still be holding a place in the queue: the next taker gets the slot.
        held?.();
        expect(await take()).toEqual(expect.any(Function));
    });

    it(`refuses an already-aborted caller before it opens anything`, async () => {
        setStreamCapacity(() => 4);
        expect(await take(AbortSignal.abort())).toBeUndefined();
    });

    it(`leaves the transport rather than waiting forever on a permit that is not coming`, async () => {
        // The tunnel has no cap, so a stuck window demotes to it and opens instead of waiting; waiting instead reads as
        // a frozen workspace.
        jest.useFakeTimers();
        try {
            setStreamCapacity(() => 1);
            const overflowed = jest.fn();
            setStreamOverflow(() => {
                overflowed();
                return true;
            });
            await take();

            const queued = take();
            await advanceTimersByTimeAsync(10_000);
            expect(overflowed).toHaveBeenCalledTimes(1);
            // Admitted, not refused: the caller opens on a transport with nothing to ration.
            expect(await queued).toEqual(expect.any(Function));
        } finally {
            jest.useRealTimers();
        }
    });

    it(`keeps short-request connections reserved when no alternate transport exists`, async () => {
        jest.useFakeTimers();
        try {
            setStreamCapacity(() => 1);
            setStreamOverflow(() => false);
            const release = await take();
            const queued = take();
            let admitted = false;
            void queued.then(() => {
                admitted = true;
            });
            await advanceTimersByTimeAsync(10_000);
            expect(admitted).toBe(false);
            release?.();
            expect(await queued).toEqual(expect.any(Function));
        } finally {
            jest.useRealTimers();
        }
    });

    it(`still opens a window's one /events stream when no alternate transport exists`, async () => {
        // Waiting there would leave the window never live; one stream past the pool costs a reserved connection.
        jest.useFakeTimers();
        try {
            setStreamCapacity(() => 1);
            setStreamOverflow(() => false);
            await acquireStreamSlot(`events`);
            const queued = acquireStreamSlot(`events`);
            await advanceTimersByTimeAsync(5_000);
            expect(await queued).toEqual(expect.any(Function));
        } finally {
            jest.useRealTimers();
        }
    });

    it(`does not read a stream that gave up as an abort`, async () => {
        // Told apart by re-reading the signal; confusing a caller's own abort with an overflow would demote the
        // endpoint
        // on every closed conversation.
        jest.useFakeTimers();
        try {
            setStreamCapacity(() => 1);
            const overflowed = jest.fn();
            setStreamOverflow(overflowed);
            await take();
            const controller = new AbortController();
            const queued = take(controller.signal);
            controller.abort();

            expect(await queued).toBeUndefined();
            await advanceTimersByTimeAsync(10_000);
            expect(overflowed).not.toHaveBeenCalled();
        } finally {
            jest.useRealTimers();
        }
    });

    describe(`a full pool serving the stream somebody is watching`, () => {
        // The incident: two chats nobody was looking at held both attach permits on plain-HTTP loopback, and the chat on
        // screen waited behind them for the whole turn, its question shown only by a reload (2026-11-22). A chat nobody
        // looks at no longer asks for a permit at all (below), so the one there is to take over is a chat that was shown
        // and was just looked away from, inside UNWATCHED_HOLD_MS.
        const claimed = (wanted: boolean) => ({ wanted: () => wanted, giveUp: jest.fn() });
        // A claim that reads a ref, as a chat's pane count is: shown at first, and looked away from by `away()`.
        const lookedAway = () => {
            const shown = ref(true);
            return { wanted: () => shown.value, giveUp: jest.fn(), away: () => (shown.value = false) };
        };
        // What a permit request has come to so far, read without awaiting it.
        const settledWith = <T>(promise: Promise<T>) => {
            let value: T | undefined;
            let settled = false;
            void promise.then((resolved) => {
                value = resolved;
                settled = true;
            });
            return { settled: () => settled, value: () => value };
        };

        beforeEach(() => {
            jest.useFakeTimers();
            setStreamCapacity(() => 1);
            setStreamOverflow(() => false);
        });

        afterEach(() => {
            jest.useRealTimers();
        });

        it(`takes the permit of a stream nobody is watching, which is told to give it up`, async () => {
            const idle = lookedAway();
            const idleRelease = await acquireStreamSlot(`attach`, undefined, idle);
            idle.away();
            const watched = settledWith(acquireStreamSlot(`attach`, undefined, claimed(true)));

            await advanceTimersByTimeAsync(499);
            expect(watched.settled()).toBe(false);
            await advanceTimersByTimeAsync(1);
            expect(watched.value()).toEqual(expect.any(Function));
            expect(idle.giveUp).toHaveBeenCalledTimes(1);

            // The permit changed hands, so the one that gave it up frees nothing: the pool still holds one stream.
            idleRelease?.();
            const third = settledWith(take());
            await advanceTimersByTimeAsync(0);
            expect(third.settled()).toBe(false);
            // The watched stream's own release is the one that frees it.
            watched.value()?.();
            await advanceTimersByTimeAsync(0);
            expect(third.value()).toEqual(expect.any(Function));
            // Taken over once, never given back a second time when its hold would have run out.
            await advanceTimersByTimeAsync(10_000);
            expect(idle.giveUp).toHaveBeenCalledTimes(1);
        });

        it(`never takes a permit from a stream somebody is watching, or from one that made no claim`, async () => {
            const shown = claimed(true);
            await acquireStreamSlot(`attach`, undefined, shown);
            const waiting = settledWith(acquireStreamSlot(`attach`, undefined, claimed(true)));
            await advanceTimersByTimeAsync(10_000);
            expect(waiting.settled()).toBe(false);
            expect(shown.giveUp).not.toHaveBeenCalled();

            resetStreamBudget();
            setStreamCapacity(() => 1);
            setStreamOverflow(() => false);
            // A terminal or a command stream says nothing of itself, and keeps what it holds.
            await take();
            const behindUnclaimed = settledWith(acquireStreamSlot(`attach`, undefined, claimed(true)));
            await advanceTimersByTimeAsync(10_000);
            expect(behindUnclaimed.settled()).toBe(false);
        });

        it(`asks once the chat waiting is shown, not only when it first asked`, async () => {
            const holder = await take();
            const shown = ref(false);
            const waiting = settledWith(acquireStreamSlot(`attach`, undefined, { wanted: () => shown.value, giveUp: jest.fn() }));
            await advanceTimersByTimeAsync(7_000);
            // A permit freeing is no reason for a chat nobody shows to take it.
            holder?.();
            await advanceTimersByTimeAsync(7_000);
            expect(waiting.settled()).toBe(false);
            shown.value = true;
            await advanceTimersByTimeAsync(0);
            expect(waiting.value()).toEqual(expect.any(Function));
        });

        it(`kicks nobody when a free permit serves the watched stream`, async () => {
            const idle = lookedAway();
            setStreamCapacity(() => 2);
            await acquireStreamSlot(`attach`, undefined, idle);
            idle.away();
            expect(await acquireStreamSlot(`attach`, undefined, claimed(true))).toEqual(expect.any(Function));
            await advanceTimersByTimeAsync(4_999);
            expect(idle.giveUp).not.toHaveBeenCalled();
        });

        it(`stands down a watched waiter that is stopped, taking nothing`, async () => {
            const idle = lookedAway();
            await acquireStreamSlot(`attach`, undefined, idle);
            idle.away();
            const controller = new AbortController();
            const waiting = acquireStreamSlot(`attach`, controller.signal, claimed(true));
            controller.abort();
            expect(await waiting).toBeUndefined();
            await advanceTimersByTimeAsync(4_999);
            expect(idle.giveUp).not.toHaveBeenCalled();
        });
    });

    describe(`a stream nobody is watching, where permits are rationed`, () => {
        // 2026-12-15: five running agents open in tabs and one chat on screen held both attach permits on plain HTTP and
        // kept three more asking, and each of those asking for five seconds read as a starved pool, which put up the
        // "Limited connection" card while the one chat anybody saw streamed fine.
        const settledWith = <T>(promise: Promise<T>) => {
            let value: T | undefined;
            let settled = false;
            void promise.then((resolved) => {
                value = resolved;
                settled = true;
            });
            return { settled: () => settled, value: () => value };
        };
        const watchedWhile = (shown: Ref<boolean>) => ({ wanted: () => shown.value, giveUp: jest.fn() });

        beforeEach(() => {
            jest.useFakeTimers();
            setStreamCapacity(() => 1);
        });

        afterEach(() => {
            jest.useRealTimers();
        });

        it(`holds no permit, takes no place in the queue, and starves nothing`, async () => {
            const overflowed = jest.fn(() => false);
            setStreamOverflow(overflowed);
            const unwatched = settledWith(acquireStreamSlot(`attach`, undefined, watchedWhile(ref(false))));
            // The one permit is still free: a stream that asks for it now gets it at once.
            expect(await take()).toEqual(expect.any(Function));
            await advanceTimersByTimeAsync(60_000);
            expect(unwatched.settled()).toBe(false);
            // Nothing waited on a full pool, so nothing told the route it was starved.
            expect(overflowed).not.toHaveBeenCalled();
        });

        it(`asks the moment it is shown`, async () => {
            setStreamOverflow(() => false);
            const shown = ref(false);
            const waiting = settledWith(acquireStreamSlot(`attach`, undefined, watchedWhile(shown)));
            await advanceTimersByTimeAsync(30_000);
            expect(waiting.settled()).toBe(false);
            shown.value = true;
            await advanceTimersByTimeAsync(0);
            expect(waiting.value()).toEqual(expect.any(Function));
            // And it holds the permit now: the next stream waits.
            const next = settledWith(take());
            await advanceTimersByTimeAsync(0);
            expect(next.settled()).toBe(false);
        });

        it(`opens free once the transport stops rationing, as every stream does on h2`, async () => {
            setStreamOverflow(() => false);
            const permits = ref(1);
            setStreamCapacity(() => permits.value);
            const waiting = settledWith(acquireStreamSlot(`attach`, undefined, watchedWhile(ref(false))));
            await advanceTimersByTimeAsync(5_000);
            expect(waiting.settled()).toBe(false);
            // The route was promoted to the tunnel, which multiplexes.
            permits.value = Number.POSITIVE_INFINITY;
            await advanceTimersByTimeAsync(0);
            expect(waiting.value()).toEqual(expect.any(Function));
        });

        it(`opens at once where nothing is rationed, watched or not`, async () => {
            setStreamCapacity(() => Number.POSITIVE_INFINITY);
            expect(await acquireStreamSlot(`attach`, undefined, watchedWhile(ref(false)))).toEqual(expect.any(Function));
        });

        it(`stands down when stopped while it waits unwatched`, async () => {
            setStreamOverflow(() => false);
            const controller = new AbortController();
            const waiting = acquireStreamSlot(`attach`, controller.signal, watchedWhile(ref(false)));
            controller.abort();
            expect(await waiting).toBeUndefined();
        });

        it(`gives a held permit back once nobody has watched it for five seconds, and keeps it through a glance away`, async () => {
            setStreamOverflow(() => false);
            const shown = ref(true);
            const claim = watchedWhile(shown);
            const release = await acquireStreamSlot(`attach`, undefined, claim);

            // Looked away and back inside the hold: nothing closes, nothing re-attaches.
            shown.value = false;
            await advanceTimersByTimeAsync(4_999);
            shown.value = true;
            await advanceTimersByTimeAsync(30_000);
            expect(claim.giveUp).not.toHaveBeenCalled();

            shown.value = false;
            await advanceTimersByTimeAsync(4_999);
            expect(claim.giveUp).not.toHaveBeenCalled();
            await advanceTimersByTimeAsync(1);
            expect(claim.giveUp).toHaveBeenCalledTimes(1);
            // The permit went back to the pool, so another stream has it now.
            const next = await take();
            expect(next).toEqual(expect.any(Function));
            // The caller's own release afterwards frees nothing more: the pool still holds that one stream.
            release?.();
            const third = settledWith(take());
            await advanceTimersByTimeAsync(0);
            expect(third.settled()).toBe(false);
            next?.();
            await advanceTimersByTimeAsync(0);
            expect(third.value()).toEqual(expect.any(Function));
        });

        it(`leaves the queue when it stops being watched while it waits, without reading as starved`, async () => {
            const overflowed = jest.fn(() => false);
            setStreamOverflow(overflowed);
            const holder = await take();
            const shown = ref(true);
            const waiting = settledWith(acquireStreamSlot(`attach`, undefined, watchedWhile(shown)));
            await advanceTimersByTimeAsync(1_000);
            shown.value = false;
            await advanceTimersByTimeAsync(10_000);
            expect(overflowed).not.toHaveBeenCalled();
            // The freed permit goes to whoever asks next, not to the stream nobody watches.
            holder?.();
            expect(await take()).toEqual(expect.any(Function));
            expect(waiting.settled()).toBe(false);
        });

        it(`leaves one chat on screen alone to stream when five agents run in tabs nobody shows`, async () => {
            // The attach pool on plain HTTP: two permits.
            setStreamCapacity(() => 2);
            const overflowed = jest.fn(() => false);
            setStreamOverflow(overflowed);
            const tabs = Array.from({ length: 4 }, () => settledWith(acquireStreamSlot(`attach`, undefined, watchedWhile(ref(false)))));
            const onScreen = await acquireStreamSlot(`attach`, undefined, watchedWhile(ref(true)));
            expect(onScreen).toEqual(expect.any(Function));
            await advanceTimersByTimeAsync(60_000);
            // One stream held, by the chat on screen: the other permit is free for anything else that asks.
            expect(tabs.some((tab) => tab.settled())).toBe(false);
            expect(await take()).toEqual(expect.any(Function));
            expect(overflowed).not.toHaveBeenCalled();
        });
    });

    it(`answers the free path without queuing: the abort gap there is the caller's to close`, async () => {
        // On the unbounded path, an abort during the synchronous acquire can't be observed here; closing that gap is
        // the
        // caller's job (conversation.ts re-checks after awaiting). This only asserts that release returns capacity on
        // the free path.
        setStreamCapacity(() => Number.POSITIVE_INFINITY);
        const controller = new AbortController();
        const release = await take(controller.signal);

        controller.abort();
        release?.();
        setStreamCapacity(() => 1);
        expect(await take()).toEqual(expect.any(Function));
    });
});
