import { defaultPhase, deliveryErrorResponse, gatewayCadence } from "./gateway.js";
import { GatewayRefusal } from "./post-failure.js";

test("delivery responses expose only deliberate refusals", () => {
    const refusal = "no Slack app is connected";
    expect(deliveryErrorResponse("slack", new GatewayRefusal(refusal))).toBe(refusal);

    const internal = new Error("request failed\n    at postMessage (/srv/connector/provider.ts:42:7)");
    expect(deliveryErrorResponse("slack", internal)).toBe("the slack connector could not deliver that message");
});

test("a held connection shows as connected only while it hears its service", () => {
    const held = { holding: true, anyDesired: true, handle: "bot", hearing: true, connecting: false };
    expect(defaultPhase(held)).toBe("ready");
    expect(defaultPhase({ ...held, hearing: false })).toBe("connecting");
    expect(defaultPhase({ ...held, handle: undefined, hearing: false })).toBe("disconnected");
    expect(defaultPhase({ ...held, handle: undefined, hearing: false, connecting: true })).toBe("connecting");
    expect(defaultPhase({ ...held, holding: false })).toBe("idle");
});

// Moves the clock, then lets what the timers started finish (bun's fake timers have no async advance).
const advance = async (ms: number): Promise<void> => {
    jest.advanceTimersByTime(ms);
    for (let turn = 0; turn < 5; turn += 1) {
        await Promise.resolve();
    }
};

// A gateway's moves, counted: each reconcile and each status post.
const counted = (unsettled: () => boolean = () => false) => {
    const seen = { reconciles: 0, posts: 0 };
    const order: string[] = [];
    const cadence = gatewayCadence({
        reconcile: async () => void ((seen.reconciles += 1), order.push("reconcile")),
        post: async () => void ((seen.posts += 1), order.push("post")),
        unsettled,
        leaseMs: 30_000,
    });
    return { cadence, seen, order };
};

describe(`a gateway's cadence`, () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });
    afterEach(() => {
        jest.useRealTimers();
    });

    test(`a settled gateway's lease posts status and asks the daemon nothing`, async () => {
        const { cadence, seen } = counted();
        const stop = cadence.start();
        await advance(90_000);
        expect(seen).toEqual({ reconciles: 0, posts: 3 });
        stop();
        await advance(90_000);
        expect(seen.posts).toBe(3);
    });

    test(`an unsettled gateway's lease tick reconciles before it posts`, async () => {
        let dead = true;
        const { cadence, seen, order } = counted(() => dead);
        const stop = cadence.start();
        await advance(30_000);
        expect(order).toEqual(["reconcile", "post"]);
        dead = false;
        await advance(30_000);
        expect(seen).toEqual({ reconciles: 1, posts: 2 });
        stop();
    });

    test(`a fatal connect's backoff settles once when it ends, and a stop cancels one still waiting`, async () => {
        const { cadence, seen } = counted();
        cadence.settleIn(300_000);
        await advance(299_999);
        expect(seen.reconciles).toBe(0);
        await advance(1);
        expect(seen).toEqual({ reconciles: 1, posts: 1 });
        const stop = cadence.start();
        cadence.settleIn(300_000);
        stop();
        await advance(600_000);
        expect(seen.reconciles).toBe(1);
    });
});
