import { RoomLedgerAnswerSchema, type RoomLedgerAsk, RoomLedgerAskSchema } from "../schemas/room-ledger.js";
import { createRoomLedger, EXPIRY_MS, WAITING_MS } from "./room-ledger-book.js";

const GIB = 1024 ** 3;
const POOL = "6f1c0a52-9d1e-4b5e-a8e2-pool-of-rog";
const ELSEWHERE = "0a4e7d10-2c55-41d0-b0b1-another-vm";

// A ledger on a clock the test moves, and each link's exchanges numbered as its sandbox would.
const ledgerOf = () => {
    let at = 1_000;
    const ledger = createRoomLedger({ now: () => at });
    const seqs = new Map<string, number>();
    const exchange = (link: string, ask: Partial<RoomLedgerAsk> = {}) => {
        const seq = (seqs.get(link) ?? 0) + 1;
        seqs.set(link, seq);
        const full = RoomLedgerAskSchema.parse({ pool: POOL, boot: `boot-of-${link}`.padEnd(8, "-"), seq, totalBytes: 40 * GIB, heldBytes: 0, waitingBytes: 0, ...ask });
        return RoomLedgerAnswerSchema.parse(ledger.exchange(link, full));
    };
    return {
        ledger,
        exchange,
        pass: (ms: number) => {
            at += ms;
        },
    };
};

test("a sandbox is answered with what the others on its memory pool hold, never its own, nor another pool's", () => {
    const { exchange } = ledgerOf();
    exchange("a", { heldBytes: 3 * GIB });
    exchange("b", { heldBytes: 2 * GIB });
    exchange("elsewhere", { pool: ELSEWHERE, heldBytes: 9 * GIB });
    expect(exchange("a", { heldBytes: 3 * GIB })).toEqual({ heldBytes: 2 * GIB, waitingBytes: 0, sandboxes: 1 });
    expect(exchange("c")).toEqual({ heldBytes: 5 * GIB, waitingBytes: 0, sandboxes: 2 });
    expect(exchange("d", { pool: ELSEWHERE })).toEqual({ heldBytes: 9 * GIB, waitingBytes: 0, sandboxes: 1 });
});

test("of two claims for the last room in the same instant, the first is granted and the second is told what it got", () => {
    const { exchange } = ledgerOf();
    const claim = { bytes: 5 * GIB, needBytes: 6 * GIB, availableBytes: 10 * GIB, tookBytes: 0, person: false };
    expect(exchange("a", { claim })).toMatchObject({ granted: true, heldBytes: 0 });
    expect(exchange("b", { claim })).toMatchObject({ granted: false, heldBytes: 5 * GIB });
    // What the first was granted is its own from then on, renewed as it says it holds it.
    expect(exchange("a", { heldBytes: 5 * GIB })).toMatchObject({ heldBytes: 0 });
    // Once it has grown into memory it holds nothing more, and the second fits on what is then available.
    exchange("a", { heldBytes: 0 });
    expect(exchange("b", { claim: { ...claim, availableBytes: 6 * GIB } })).toMatchObject({ granted: true, heldBytes: 0 });
});

// What the asking gate keeps for others' growth lately and what the others hold are guesses at the same neighbours' next
// growth: the larger is counted, never both.
test("a claim counts the larger of what others took lately and what they hold, never both", () => {
    const claim = { bytes: 3 * GIB, needBytes: 4 * GIB, availableBytes: 8 * GIB, tookBytes: 4 * GIB, person: false };
    const asked = (tookGib: number, heldGib: number): boolean | undefined => {
        const { exchange } = ledgerOf();
        exchange("a", { heldBytes: heldGib * GIB });
        return exchange("b", { claim: { ...claim, tookBytes: tookGib * GIB } }).granted;
    };
    // 8 GiB less 4 kept, whether the 3 held are counted inside it or not: added, it would be refused.
    expect(asked(4, 3)).toBe(true);
    expect(asked(3, 4)).toBe(true);
    expect(asked(4.5, 3)).toBe(false);
    expect(asked(3, 4.5)).toBe(false);
});

test("a claim counts what the asker already holds, and leaves what it needs", () => {
    const { exchange } = ledgerOf();
    exchange("a", { heldBytes: 2 * GIB });
    const claim = { bytes: 3 * GIB, needBytes: 4 * GIB, availableBytes: 10 * GIB, tookBytes: 0, person: false };
    expect(exchange("b", { heldBytes: 4 * GIB, claim }).granted).toBe(true);
    expect(exchange("c", { heldBytes: 4.5 * GIB, claim }).granted).toBe(false);
});

test("an entry nobody renews is gone after its expiry, and a restarted sandbox's first word replaces its last", () => {
    const { exchange, pass, ledger } = ledgerOf();
    exchange("a", { heldBytes: 6 * GIB });
    pass(EXPIRY_MS - 1);
    expect(exchange("b").heldBytes).toBe(6 * GIB);
    pass(2);
    expect(exchange("b").heldBytes).toBe(0);
    expect(ledger.size()).toBe(1);
    // A sandbox that restarted numbers its exchanges from one again, under a new boot.
    exchange("c", { boot: "boot-c-first", seq: 40, heldBytes: 4 * GIB });
    exchange("c", { boot: "boot-c-second", seq: 1 });
    expect(exchange("b").heldBytes).toBe(0);
});

test("an exchange that arrives after a later one changes nothing, and its claim is not granted", () => {
    const { ledger } = ledgerOf();
    const ask = (seq: number, heldGib: number, claim?: RoomLedgerAsk["claim"]): RoomLedgerAsk =>
        RoomLedgerAskSchema.parse({ pool: POOL, boot: "boot-of-a", seq, totalBytes: 40 * GIB, heldBytes: heldGib * GIB, waitingBytes: 0, claim });
    ledger.exchange("a", ask(5, 3));
    expect(ledger.exchange("a", ask(4, 0, { bytes: GIB, needBytes: GIB, availableBytes: 30 * GIB, tookBytes: 0, person: false })).granted).toBe(false);
    expect(ledger.exchange("b", { ...ask(1, 0), boot: "boot-of-b" }).heldBytes).toBe(3 * GIB);
});

test("no sandbox counts for more than a quarter of the pool, and all of them for no more than half", () => {
    const { exchange } = ledgerOf();
    exchange("greedy", { heldBytes: 30 * GIB, waitingBytes: 30 * GIB });
    // A quarter of 40 GiB.
    expect(exchange("a")).toMatchObject({ heldBytes: 10 * GIB });
    exchange("greedy-too", { heldBytes: 30 * GIB });
    exchange("and-three", { heldBytes: 30 * GIB });
    expect(exchange("a")).toMatchObject({ heldBytes: 20 * GIB, waitingBytes: 0 });
    // On a small pool, a claim still counts for up to 4 GiB.
    expect(exchange("small", { totalBytes: 8 * GIB, pool: ELSEWHERE })).toMatchObject({ heldBytes: 0 });
    exchange("big", { totalBytes: 8 * GIB, pool: ELSEWHERE, heldBytes: 6 * GIB });
    expect(exchange("small", { totalBytes: 8 * GIB, pool: ELSEWHERE }).heldBytes).toBe(4 * GIB);
});

test("work a person waits on goes first: always granted, and what a person waits on elsewhere holds work nobody waits on, for two minutes", () => {
    const { exchange, pass } = ledgerOf();
    const background = { bytes: 2 * GIB, needBytes: 3 * GIB, availableBytes: 8 * GIB, tookBytes: 0, person: false };
    exchange("a", { waitingBytes: 6 * GIB });
    expect(exchange("b", { claim: background })).toMatchObject({ granted: false, waitingBytes: 6 * GIB });
    // A person's claim is granted on any room, and what it holds counts against the others from then on.
    expect(exchange("b", { claim: { ...background, availableBytes: 0, tookBytes: 0, person: true } }).granted).toBe(true);
    expect(exchange("c").heldBytes).toBe(2 * GIB);
    // The same wait, two minutes on, no longer holds anyone: nothing waits behind it for ever.
    for (let elapsed = 0; elapsed < WAITING_MS; elapsed += 10_000) {
        pass(10_000);
        exchange("a", { waitingBytes: 6 * GIB });
        exchange("b", { heldBytes: 2 * GIB });
    }
    expect(exchange("c")).toMatchObject({ waitingBytes: 0 });
    // A new wait, after one that ended, counts again.
    exchange("a");
    exchange("a", { waitingBytes: GIB });
    expect(exchange("c").waitingBytes).toBe(GIB);
});

test("the answer is totals, and nothing that names another sandbox", () => {
    const { exchange } = ledgerOf();
    exchange("https://sandbox-secret.sbx.intentic.dev", { heldBytes: GIB, boot: "boot-private" });
    const answer = exchange("b", { claim: { bytes: GIB, needBytes: GIB, availableBytes: 20 * GIB, tookBytes: 0, person: false } });
    expect(Object.keys(answer).toSorted()).toEqual(["granted", "heldBytes", "sandboxes", "waitingBytes"]);
    expect(JSON.stringify(answer)).not.toContain("secret");
    expect(JSON.stringify(answer)).not.toContain("private");
});
