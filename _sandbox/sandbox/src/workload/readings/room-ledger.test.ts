import type { RoomLedgerAnswer, RoomLedgerAsk } from "@intentic/sandbox-contract/schemas/room-ledger";
import { createRoomLedger, DOWN_MS, FRESH_MS, type LedgerExchange, type OwnShare } from "./room-ledger.js";

const GIB = 1024 ** 3;
const POOL = { pool: "client-test-pool-0001", totalBytes: 40 * GIB };
const NOTHING: OwnShare = { heldBytes: 0, waitingBytes: 0 };
const OTHERS: RoomLedgerAnswer = { heldBytes: 3 * GIB, waitingBytes: 0, sandboxes: 1 };

const settled = async (): Promise<void> => {
    for (let turn = 0; turn < 10; turn += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
};

// A ledger whose computer's daemon answers as `answer` says, on a clock the test moves; what it was asked, in order.
const ledgerOf = (answer: (ask: RoomLedgerAsk, signal: AbortSignal) => Promise<RoomLedgerAnswer>, own: () => OwnShare = () => NOTHING) => {
    let at = 0;
    const asked: RoomLedgerAsk[] = [];
    const exchange: LedgerExchange = async (ask, signal) => {
        asked.push(ask);
        return await answer(ask, signal);
    };
    const ledger = createRoomLedger({ door: async () => exchange, own, pool: async () => POOL, now: () => at, answerMs: 50, renewMs: 20 });
    return {
        ledger,
        asked,
        pass: (ms: number) => {
            at += ms;
        },
    };
};

test("what the others hold is read without waiting, from the last answer while it is fresh", async () => {
    const { ledger, pass } = ledgerOf(async () => OTHERS);
    expect(ledger.neighbours()).toBeUndefined();
    ledger.changed();
    await settled();
    expect(ledger.neighbours()).toEqual(OTHERS);
    pass(FRESH_MS + 1);
    expect(ledger.neighbours()).toBeUndefined();
});

test("no computer's daemon to ask is no ledger: nothing is read, no claim is judged, and nothing throws", async () => {
    const ledger = createRoomLedger({ door: async () => undefined, own: () => NOTHING, pool: async () => POOL });
    expect(ledger.asks()).toBe(true);
    expect(await ledger.confirm({ bytes: GIB, needBytes: GIB, availableBytes: GIB, tookBytes: 0, person: false })).toBeUndefined();
    expect(ledger.asks()).toBe(false);
    expect(ledger.neighbours()).toBeUndefined();
    await ledger.renewed(0);
    ledger.stop();
});

test("a kernel that does not say its pool is no ledger either", async () => {
    let asked = 0;
    const ledger = createRoomLedger({
        door: async () => async () => {
            asked += 1;
            return OTHERS;
        },
        own: () => NOTHING,
        pool: async () => undefined,
    });
    expect(await ledger.confirm({ bytes: GIB, needBytes: GIB, availableBytes: GIB, tookBytes: 0, person: false })).toBeUndefined();
    expect(asked).toBe(0);
});

test("an answer that does not come in time starts the work, and the daemon is left alone for a while after", async () => {
    const { ledger, asked, pass } = ledgerOf(
        (_ask, signal) =>
            new Promise((_resolve, reject) => {
                signal.addEventListener("abort", () => reject(signal.reason));
            }),
    );
    expect(await ledger.confirm({ bytes: GIB, needBytes: GIB, availableBytes: GIB, tookBytes: 0, person: false })).toBeUndefined();
    expect(ledger.asks()).toBe(false);
    // Meanwhile nothing waits on it: no exchange is even made.
    expect(await ledger.confirm({ bytes: GIB, needBytes: GIB, availableBytes: GIB, tookBytes: 0, person: false })).toBeUndefined();
    ledger.changed();
    await ledger.renewed(0);
    expect(asked).toHaveLength(1);
    pass(DOWN_MS);
    expect(ledger.asks()).toBe(true);
});

test("a refusal (an older daemon, a field it does not know) is no answer either", async () => {
    const { ledger } = ledgerOf(async () => {
        throw new Error("BAD_REQUEST");
    });
    expect(await ledger.confirm({ bytes: GIB, needBytes: GIB, availableBytes: GIB, tookBytes: 0, person: false })).toBeUndefined();
    expect(ledger.neighbours()).toBeUndefined();
});

test("exchanges go one at a time, in order, each saying what this sandbox holds as it leaves", async () => {
    let held = 0;
    const answers: ((answer: RoomLedgerAnswer) => void)[] = [];
    const { ledger, asked } = ledgerOf(
        () => new Promise((resolve) => answers.push(resolve)),
        () => ({ heldBytes: held, waitingBytes: 0 }),
    );
    ledger.changed();
    await settled();
    held = 2 * GIB;
    const confirmed = ledger.confirm({ bytes: GIB, needBytes: 2 * GIB, availableBytes: 9 * GIB, tookBytes: 0, person: false });
    ledger.changed();
    ledger.changed();
    await settled();
    expect(asked).toHaveLength(1);
    answers.shift()?.(OTHERS);
    await settled();
    expect(asked).toHaveLength(2);
    expect(asked[1]).toMatchObject({ heldBytes: 2 * GIB, claim: { bytes: GIB } });
    answers.shift()?.({ ...OTHERS, granted: true });
    expect(await confirmed).toBe(true);
    await settled();
    // The two changes told during the claim are told once, after it.
    expect(asked).toHaveLength(3);
    expect(asked.map((ask) => ask.seq)).toEqual([1, 2, 3]);
    expect(new Set(asked.map((ask) => ask.boot)).size).toBe(1);
    answers.shift()?.(OTHERS);
    ledger.stop();
});

test("what it holds is renewed while it holds anything, and no longer once it holds nothing", async () => {
    let held = GIB;
    const { ledger, asked } = ledgerOf(async () => OTHERS, () => ({ heldBytes: held, waitingBytes: 0 }));
    ledger.changed();
    await new Promise((resolve) => setTimeout(resolve, 70));
    expect(asked.length).toBeGreaterThanOrEqual(3);
    held = 0;
    await new Promise((resolve) => setTimeout(resolve, 40));
    const after = asked.length;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(asked.length).toBe(after);
    expect(asked.at(-1)).toMatchObject({ heldBytes: 0 });
    ledger.stop();
});
