import type { WalletPaymentRow } from "@intentic/api-contract/ingress";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import { CHAIN_GRACE_S, createReconciler, reconcilePayments, type ReconcileDeps } from "./wallet-reconcile.js";
import { type PaymentRow, settledRow, type WalletLedgerStore } from "./wallet-ledger.js";

// What a signature became is the platform's record or the chain's to say, never the endpoint's: a row closes only on
// their word, and a row neither can speak for yet stays open, counting against the caps.

const NOW_S = 1_800_000_000;
const FROM = "0x857b06519E91e3A54538791bDbb0E22373e36b66";

const row = (id: string, outcome: PaymentRow["outcome"], over: Partial<PaymentRow> = {}): PaymentRow => ({
    id,
    at: NOW_S * 1000,
    url: "https://api.example.com/x",
    host: "api.example.com",
    payTo: "0x209693Bc6afc0C5328bA36FaF03C514EF312287C",
    network: "eip155:8453",
    amountUsd: "0.10",
    outcome,
    from: FROM,
    nonce: `0x${id.padStart(64, "0")}`,
    validBefore: String(NOW_S - CHAIN_GRACE_S - 1),
    ...over,
});

const ledgerOf = (seed: readonly PaymentRow[]): WalletLedgerStore & { readonly rows: PaymentRow[] } => {
    const rows = [...seed];
    return {
        rows,
        open: async () => {
            throw new Error("nothing opens a row here");
        },
        settle: async (id, outcome, facts) => {
            const index = rows.findIndex((candidate) => candidate.id === id);
            rows[index] = settledRow(rows[index]!, outcome, facts);
        },
        record: async () => undefined,
        all: async () => rows,
    };
};

const platformRow = (id: string, status: WalletPaymentRow["status"], transaction?: string): WalletPaymentRow => ({
    id,
    network: "eip155:8453",
    kind: "x402",
    amountUsd: "0.10",
    host: "api.example.com",
    payTo: "0x209693Bc6afc0C5328bA36FaF03C514EF312287C",
    status,
    ...(transaction !== undefined ? { transaction } : {}),
    createdAt: "2026-12-21T12:00:00Z",
    validBefore: String(NOW_S),
    approved: "unasked",
});

interface Harness {
    readonly deps: ReconcileDeps;
    readonly ledger: ReturnType<typeof ledgerOf>;
    readonly audited: AuditEvent[];
    readonly asked: { readonly network: string; readonly ids: readonly string[] }[];
    readonly chainAsked: string[];
    readonly warned: string[];
}

const harness = (seed: readonly PaymentRow[], platform: readonly WalletPaymentRow[] | undefined, chain: (nonce: string) => boolean | Error = () => false): Harness => {
    const ledger = ledgerOf(seed);
    const audited: AuditEvent[] = [];
    const asked: Harness["asked"] = [];
    const chainAsked: string[] = [];
    const warned: string[] = [];
    return {
        ledger,
        audited,
        asked,
        chainAsked,
        warned,
        deps: {
            ledger,
            payments: async (network, ids) => {
                asked.push({ network, ids });
                return platform;
            },
            authorizationUsed: async (_network, from, nonce) => {
                expect(from).toBe(FROM);
                chainAsked.push(nonce);
                const said = chain(nonce);
                if (said instanceof Error) {
                    throw said;
                }
                return said;
            },
            audit: (event) => void audited.push(event),
            warn: (error) => void warned.push(error.message),
            now: () => NOW_S * 1000,
        },
    };
};

it("closes rows by the platform's record: settled is paid with its hash, expired is failed, signed stays open", async () => {
    const h = harness(
        [row("1", "uncertain", { paymentId: "pay_1" }), row("2", "pending", { paymentId: "pay_2" }), row("3", "uncertain", { paymentId: "pay_3" })],
        [platformRow("pay_1", "settled", `0x${"a".repeat(64)}`), platformRow("pay_2", "expired"), platformRow("pay_3", "signed")],
    );
    expect(await reconcilePayments(h.deps)).toEqual({ closed: 2, open: 1 });
    expect(h.asked).toEqual([{ network: "eip155:8453", ids: ["pay_1", "pay_2", "pay_3"] }]);
    expect(h.ledger.rows.map((kept) => kept.outcome)).toEqual(["paid", "failed", "uncertain"]);
    expect(h.ledger.rows[0]).toMatchObject({ transaction: `0x${"a".repeat(64)}` });
    // The platform answered for every row, so the chain was not asked.
    expect(h.chainAsked).toEqual([]);
    expect(h.audited).toEqual([
        expect.objectContaining({
            actor: { kind: "system", reason: "wallet reconcile" },
            action: "wallet.payment.paid",
            details: expect.objectContaining({ paymentId: "pay_1", transaction: `0x${"a".repeat(64)}`, reason: "the platform saw it settled" }),
        }),
        expect.objectContaining({ action: "wallet.payment.failed", outcome: "failed", details: expect.objectContaining({ reason: "the platform saw it expire unused" }) }),
    ]);
});

it("where the platform cannot say, asks the chain once the authorization can no longer be settled: used is paid, unused is failed", async () => {
    const h = harness(
        [row("1", "uncertain"), row("2", "uncertain", { paymentId: "pay_2" }), row("3", "pending")],
        undefined,
        (nonce) => nonce.endsWith("1"),
    );
    expect(await reconcilePayments(h.deps)).toEqual({ closed: 3, open: 0 });
    expect(h.ledger.rows.map((kept) => kept.outcome)).toEqual(["paid", "failed", "failed"]);
    expect(h.audited.map((event) => event.details?.["reason"])).toEqual([
        "the chain shows the authorization used",
        "the chain shows the authorization expired unused",
        "the chain shows the authorization expired unused",
    ]);
});

it("never marks failed what the chain has not shown unspent: still settleable, or the chain unreadable, it stays open", async () => {
    const live = String(NOW_S + 60);
    const justExpired = String(NOW_S - CHAIN_GRACE_S + 5);
    const h = harness(
        [row("1", "uncertain", { validBefore: live }), row("2", "uncertain", { validBefore: justExpired }), row("3", "uncertain")],
        undefined,
        () => new Error("the chain's RPC answered 429"),
    );
    expect(await reconcilePayments(h.deps)).toEqual({ closed: 0, open: 3 });
    expect(h.ledger.rows.map((kept) => kept.outcome)).toEqual(["uncertain", "uncertain", "uncertain"]);
    // Only the row past its expiry and the grace was worth a read.
    expect(h.chainAsked).toEqual([`0x${"3".padStart(64, "0")}`]);
    expect(h.audited).toEqual([]);
    // The failed read is logged, not taken for an answer.
    expect(h.warned).toEqual(["the chain's RPC answered 429"]);
});

it("leaves alone rows nothing can ever answer for, and closed rows", async () => {
    const legacy = row("1", "pending", { nonce: undefined, from: undefined, validBefore: undefined });
    const h = harness([legacy, row("2", "paid"), row("3", "refused")], [], () => true);
    expect(await reconcilePayments(h.deps)).toEqual({ closed: 0, open: 0 });
    expect(h.asked).toEqual([]);
    expect(h.chainAsked).toEqual([]);
});

describe("the timer", () => {
    beforeEach(() => void jest.useFakeTimers());
    afterEach(() => void jest.useRealTimers());

    it("comes round while a pass leaves a row open, stops once none is, and never after a stop", async () => {
        let open = 1;
        const pass = jest.fn(async () => ({ open }));
        const reconciler = createReconciler(pass, () => undefined, 1_000);
        reconciler.kick();
        await advanceTimersByTimeAsync(1_000);
        await advanceTimersByTimeAsync(1_000);
        expect(pass).toHaveBeenCalledTimes(2);
        open = 0;
        await advanceTimersByTimeAsync(10_000);
        expect(pass).toHaveBeenCalledTimes(3);
        reconciler.kick();
        reconciler.stop();
        await advanceTimersByTimeAsync(10_000);
        expect(pass).toHaveBeenCalledTimes(3);
    });

    it("runs one pass at a time, and says one that failed", async () => {
        const failed: string[] = [];
        const pass = jest.fn(async (): Promise<{ readonly open: number }> => {
            throw new Error("the ledger could not be read");
        });
        const reconciler = createReconciler(pass, (error) => void failed.push(error.message), 1_000);
        const [first, second] = [reconciler.run(), reconciler.run()];
        await expect(first).rejects.toThrow("the ledger could not be read");
        await expect(second).rejects.toThrow("the ledger could not be read");
        expect(pass).toHaveBeenCalledTimes(1);
        reconciler.kick();
        await advanceTimersByTimeAsync(1_000);
        expect(failed).toEqual(["the ledger could not be read"]);
    });
});

// (2026-12-21) A Solana payment has no nonce a contract burns: the chain's ledger is asked for its message, once its
// blockhash can no longer land, and the answer is the same three: landed, lapsed, or not yet known.
it("asks Solana's ledger for a Solana row's message: landed is paid with its signature, lapsed is failed, unknown stays open", async () => {
    const SOLANA = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
    const OWNER = "5pESZxM3GtU3msPbSQyKaP14u4tPDGdqqX5fLrTJ1jbu";
    const LANDED = "5j7s6NiJS3JAkvgkoc18WVAsiSaci2pxB2A6ueCJP4tprA2TFg9wSyTLeYouxPBJEMzJinENTkpA52YStRW5Dia7";
    const solanaRow = (id: string) => row(id, "uncertain", { network: SOLANA, from: OWNER, nonce: id.repeat(64), lastValidBlockHeight: "5150", payTo: OWNER });
    const h = harness([solanaRow("a"), solanaRow("b"), solanaRow("c"), row("4", "uncertain", { network: SOLANA, from: OWNER })], undefined);
    const queries: unknown[] = [];
    const answers = new Map([
        ["a".repeat(64), { state: "settled" as const, transaction: LANDED }],
        ["b".repeat(64), { state: "lapsed" as const }],
    ]);
    const result = await reconcilePayments({
        ...h.deps,
        svmPayment: async (network, query) => {
            expect(network.network).toBe(SOLANA);
            queries.push(query);
            return answers.get(query.messageHash) ?? { state: "open" };
        },
    });
    expect(result).toEqual({ closed: 2, open: 1 });
    expect(h.ledger.rows.map((kept) => kept.outcome)).toEqual(["paid", "failed", "uncertain", "uncertain"]);
    expect(h.ledger.rows[0]).toMatchObject({ transaction: LANDED });
    expect(queries[0]).toEqual({ payer: OWNER, messageHash: "a".repeat(64), lastValidBlockHeight: 5150n, transaction: undefined, signedAt: NOW_S });
    // The EVM contract is never asked about a Solana row; a Solana row without its height is nothing the chain can close.
    expect(h.chainAsked).toEqual([]);
    expect(queries).toHaveLength(3);
    expect(h.audited.map((event) => event.details?.["reason"])).toEqual([
        "the chain shows the transaction landed",
        "the chain shows the transaction can no longer land, and moved nothing",
    ]);
});
