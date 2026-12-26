import { waitFor, advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { dialPeer, LONG_OUTAGE_ATTEMPTS, LONG_OUTAGE_MS, PEER_TRY_AGAIN, type SocketLike } from "./peer-dial.js";

/* The loop every peer runs, over a socket the test plays and a clock it turns. */

class FakeSocket implements SocketLike {
    readyState = 0;
    readonly sent: string[] = [];
    closed: { readonly code: number | undefined; readonly reason: string | undefined } | undefined;
    private readonly listeners = new Map<string, Set<(event: { readonly code?: number }) => void>>();

    addEventListener(type: "open" | "close" | "error" | "message", listener: (event: { readonly code?: number }) => void): void {
        const set = this.listeners.get(type) ?? new Set();
        set.add(listener);
        this.listeners.set(type, set);
    }
    send(data: string): void {
        this.sent.push(data);
    }
    close(code?: number, reason?: string): void {
        this.closed = { code, reason };
        this.readyState = 3;
    }
    opens(): void {
        this.readyState = 1;
        this.emit("open");
    }
    drops(code: number): void {
        this.readyState = 3;
        this.emit("close", code);
    }
    // A frame from the sandbox: the heartbeat, or any call. Only that one arrived matters to the loop.
    says(): void {
        this.emit("message");
    }
    // What a socket that cannot reach its far end emits before it closes: no code, no reason, just a fault.
    errors(): void {
        this.emit("error");
    }
    private emit(type: string, code?: number): void {
        for (const listener of this.listeners.get(type) ?? []) {
            listener(code === undefined ? {} : { code });
        }
    }
}

// This door's silence deadline, and the one rung its ladder has.
const SILENCE_MS = 30_000;
const RUNG_MS = 60_000;

type Options = Parameters<typeof dialPeer<FakeSocket>>[0];

const dialling = (over: Partial<Options> = {}) => {
    const sockets: FakeSocket[] = [];
    const attached: FakeSocket[] = [];
    const said: string[] = [];
    // How long each socket held, as the ladder was told, and how often it was put back on its floor.
    const held: number[] = [];
    const reset = jest.fn();
    const revoked = jest.fn();
    const link = dialPeer<FakeSocket>({
        open: async () => {
            const socket = new FakeSocket();
            sockets.push(socket);
            return { socket, said: `connected #${sockets.length}` };
        },
        hello: () => ({ type: "hello", token: "iht_test" }),
        attach: (socket) => void attached.push(socket),
        backoff: {
            next: (heldMs) => {
                held.push(heldMs);
                return RUNG_MS;
            },
            reset,
        },
        silenceMs: SILENCE_MS,
        log: (message) => void said.push(message),
        revoked,
        ...over,
    });
    const dialled = (count: number): Promise<void> => waitFor(() => expect(sockets).toHaveLength(count));
    // `failures` dials in a row that drop, the ladder's wait between them; it stops at the last drop.
    const outage = async (failures: number): Promise<void> => {
        for (let attempt = 1; attempt <= failures; attempt += 1) {
            await dialled(attempt);
            sockets.at(-1)?.drops(1006);
            if (attempt < failures) {
                await advanceTimersByTimeAsync(RUNG_MS);
            }
        }
    };
    const ended = async (): Promise<void> => {
        link.stop();
        await link.done;
    };
    return { link, sockets, attached, said, held, reset, revoked, dialled, outage, ended };
};

beforeEach(() => {
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
});

test("the handler is attached before the hello goes out, and the hello is the first frame", async () => {
    const { link, sockets, attached, dialled, ended } = dialling();
    await dialled(1);
    expect(link.state()).toBe("connecting");
    sockets[0]?.opens();
    await waitFor(() => expect(sockets[0]?.sent).toHaveLength(1));
    expect(attached).toEqual([sockets[0]!]);
    expect(JSON.parse(sockets[0]?.sent[0] ?? "{}")).toEqual({ type: "hello", token: "iht_test" });
    expect(link.state()).toBe("open");
    await ended();
    expect(sockets[0]?.closed).toEqual({ code: 1000, reason: "stopping" });
    expect(link.state()).toBe("closed");
});

test("a drop redials on the ladder, telling it how long the socket held", async () => {
    const { link, sockets, held, dialled, ended } = dialling();
    await dialled(1);
    sockets[0]?.opens();
    await advanceTimersByTimeAsync(5_000);
    sockets[0]?.drops(1006);
    expect(link.state()).toBe("connecting");
    expect(held).toEqual([5_000]);
    await advanceTimersByTimeAsync(RUNG_MS);
    await dialled(2);
    await ended();
});

test("a socket that goes silent is abandoned and redialled, though no close ever arrives", async () => {
    const { link, sockets, dialled, ended } = dialling();
    await dialled(1);
    sockets[0]?.opens();
    // A frame inside every window holds the link: this is the sandbox's heartbeat, three beats of it.
    for (let beat = 0; beat < 3; beat += 1) {
        await advanceTimersByTimeAsync(SILENCE_MS - 1_000);
        sockets[0]?.says();
    }
    expect(link.state()).toBe("open");

    await advanceTimersByTimeAsync(SILENCE_MS);
    expect(sockets[0]?.closed).toEqual({ code: 1000, reason: "no heartbeat" });
    expect(link.state()).toBe("connecting");
    // A frame it had buffered arms no watchdog again: the ladder's wait is the one timer.
    sockets[0]?.says();
    expect(jest.getTimerCount()).toBe(1);

    await advanceTimersByTimeAsync(RUNG_MS);
    await dialled(2);
    // The close an abandoned socket may still emit minutes later must not put a second loop on the link.
    const armed = jest.getTimerCount();
    sockets[0]?.drops(1006);
    expect(jest.getTimerCount()).toBe(armed);
    await ended();
});

test("a far end that never answers is reported a few times, then retried quietly, and is loud again after it came back", async () => {
    const { sockets, said, dialled, outage, ended } = dialling();
    await outage(12);
    const quiet = said.length;
    expect(quiet).toBeLessThan(8);
    await advanceTimersByTimeAsync(RUNG_MS);
    await dialled(13);
    sockets.at(-1)?.errors();
    sockets.at(-1)?.drops(1006);
    expect(said).toHaveLength(quiet);

    await advanceTimersByTimeAsync(RUNG_MS);
    await dialled(14);
    sockets.at(-1)?.opens();
    await waitFor(() => expect(said.at(-1)).toBe("connected #14"));
    sockets.at(-1)?.drops(1006);
    expect(said.slice(quiet)).toEqual(["connected #14", "disconnected (1006); reconnecting in 60s"]);
    await ended();
});

test("a refused enrollment (1008) is never retried and is reported once", async () => {
    const { link, sockets, revoked, dialled } = dialling();
    await dialled(1);
    sockets[0]?.opens();
    sockets[0]?.drops(1008);
    await link.done;
    expect(revoked).toHaveBeenCalledTimes(1);
    await advanceTimersByTimeAsync(RUNG_MS * 2);
    expect(sockets).toHaveLength(1);
    expect(link.state()).toBe("closed");
});

// The other half of the same rule, and the one that cost real pairings: a sandbox mid-restart refuses sockets it
// cannot decide about, and every one of those refusals used to arrive as 1008. A loop that ended on one would leave
// someone walking to a laptop to paste a command.
test.each([PEER_TRY_AGAIN, 1002])("a refusal that is not about the credential (%i) keeps the loop on the ladder", async (code) => {
    const { sockets, revoked, dialled, ended } = dialling();
    await dialled(1);
    sockets[0]?.opens();
    sockets[0]?.drops(code);
    expect(revoked).not.toHaveBeenCalled();
    await advanceTimersByTimeAsync(RUNG_MS);
    await dialled(2);
    await ended();
});

// Never given up (a laptop closed for a fortnight has to find its sandboxes again), but not asked every half minute for
// ever either. A runner rests a minute rather than a quarter of an hour (runners/runner-link.ts).
test.each([
    ["the default", undefined, LONG_OUTAGE_MS],
    ["a door's own", 60_000, 60_000],
])("a link nobody has answered in a long time rests between tries, by %s, until one answers", async (_name, longOutageMs, rest) => {
    const { sockets, dialled, outage, ended } = dialling({ longOutageMs });
    await outage(LONG_OUTAGE_ATTEMPTS);
    // The rest comes on top of the ladder's own (jittered) draw, so links that went quiet together do not come back together.
    await advanceTimersByTimeAsync(rest + RUNG_MS - 1);
    expect(sockets).toHaveLength(LONG_OUTAGE_ATTEMPTS);
    await advanceTimersByTimeAsync(1);
    await dialled(LONG_OUTAGE_ATTEMPTS + 1);

    sockets.at(-1)?.opens();
    sockets.at(-1)?.drops(1006);
    await advanceTimersByTimeAsync(RUNG_MS);
    await dialled(LONG_OUTAGE_ATTEMPTS + 2);
    await ended();
});

/* A FAR END SOMEBODY KNOWS IS BACK (a sandbox the machine agent just woke) is dialled at once, whatever the ladder had
   left to wait, and a dial that still finds it booting is back on the ladder's first rung, not on the long rest. */
test("retryNow ends the long rest and dials at once, and the outage behind it no longer counts", async () => {
    const { link, sockets, reset, dialled, outage, ended } = dialling();
    const began = Date.now();
    await outage(LONG_OUTAGE_ATTEMPTS);
    expect(link.outage()).toEqual({ failures: LONG_OUTAGE_ATTEMPTS, since: began });

    link.retryNow();
    await dialled(LONG_OUTAGE_ATTEMPTS + 1);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(link.outage()).toBeUndefined();

    sockets.at(-1)?.drops(PEER_TRY_AGAIN);
    expect(link.outage()).toEqual({ failures: 1, since: Date.now() });
    await advanceTimersByTimeAsync(RUNG_MS);
    await dialled(LONG_OUTAGE_ATTEMPTS + 2);

    // Nothing of the cut wait is left to fire: the open socket's watchdog is the one timer armed.
    sockets.at(-1)?.opens();
    expect(jest.getTimerCount()).toBe(1);
    await ended();
});

test("retryNow dials nothing beside an open link or a dial in flight, and nothing once the link is stopped", async () => {
    const { link, sockets, reset, dialled, ended } = dialling();
    await dialled(1);
    // In flight: no second dial beside it, though its ladder is reset so a failure of it retries on the floor.
    link.retryNow();
    await advanceTimersByTimeAsync(0);
    expect([sockets.length, reset.mock.calls.length]).toEqual([1, 1]);

    sockets[0]?.opens();
    link.retryNow();
    await advanceTimersByTimeAsync(0);
    expect([sockets.length, reset.mock.calls.length, link.state()]).toEqual([1, 1, "open"]);

    sockets[0]?.drops(1006);
    await ended();
    link.retryNow();
    await advanceTimersByTimeAsync(RUNG_MS * 2);
    expect([sockets.length, reset.mock.calls.length, link.state()]).toEqual([1, 1, "closed"]);
});

// The redial used to be a bare timer: a link stopped while it waited on the ladder still dialled when the wait ran
// out, and held the process open for as long as the rung, fifteen minutes and more in a long outage.
test("a stop during the wait on the ladder ends the wait: nothing is dialled and nothing is left armed", async () => {
    const { link, sockets, outage, ended } = dialling();
    await outage(1);
    await ended();
    expect([link.state(), jest.getTimerCount()]).toEqual(["closed", 0]);
    await advanceTimersByTimeAsync(RUNG_MS * 2);
    expect(sockets).toHaveLength(1);
});

test("a socket a resolver hands over after the stop is closed, and never said hello to", async () => {
    let answer: (() => void) | undefined;
    const late = new FakeSocket();
    const { attached, ended } = dialling({
        open: async () => {
            await new Promise<void>((resolve) => {
                answer = resolve;
            });
            return { socket: late };
        },
    });
    await waitFor(() => expect(answer).toEqual(expect.any(Function)));
    await ended();
    answer?.();
    await waitFor(() => expect(late.closed).toEqual({ code: 1000, reason: "stopping" }));
    expect([late.sent, attached]).toEqual([[], []]);
});

// A hello that has to be fetched (the webext reads its token from storage) can resolve after the link is gone.
test("a hello that resolves after a stop sends nothing and announces no connection", async () => {
    let hand: ((hello: Record<string, unknown>) => void) | undefined;
    const { sockets, said, dialled, ended } = dialling({
        hello: () =>
            new Promise((resolve) => {
                hand = resolve;
            }),
    });
    await dialled(1);
    sockets[0]?.opens();
    await ended();
    hand?.({ type: "hello" });
    await advanceTimersByTimeAsync(0);
    expect([sockets[0]?.sent, said]).toEqual([[], []]);
});

test("a pairing that is gone by the next attempt ends the loop rather than dialling nowhere", async () => {
    const pairings = [new FakeSocket()];
    const [only] = pairings;
    const { link } = dialling({
        open: async () => {
            const socket = pairings.shift();
            return socket === undefined ? undefined : { socket };
        },
    });
    await waitFor(() => expect(pairings).toEqual([]));
    await advanceTimersByTimeAsync(0);
    only?.drops(1006);
    await advanceTimersByTimeAsync(RUNG_MS);
    await link.done;
    expect(link.state()).toBe("closed");
});
