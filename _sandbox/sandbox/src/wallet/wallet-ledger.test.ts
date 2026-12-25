import { usdToAtomic } from "@intentic/sandbox-contract/x402";
import { isOpen, type PaymentRow, settledRow, spentTodayAtomic, trimRows } from "./wallet-ledger.js";

// The ledger's rules as pure functions: what holds against a cap, how a row moves on, and what the 500-row cap may drop.

const NOON = Date.UTC(2026, 11, 21, 12);
const YESTERDAY = NOON - 24 * 60 * 60_000;

const row = (id: string, at: number, outcome: PaymentRow["outcome"], amountUsd = "0.10", conversationId?: string): PaymentRow => ({
    id,
    at,
    url: "https://api.example.com/x",
    host: "api.example.com",
    payTo: "0x209693Bc6afc0C5328bA36FaF03C514EF312287C",
    network: "eip155:8453",
    amountUsd,
    outcome,
    ...(conversationId !== undefined ? { conversationId } : {}),
});

describe("what holds against today's caps", () => {
    const rows = [
        row("paid", NOON, "paid", "1.00", "conv-1"),
        row("pending", NOON, "pending", "0.50", "conv-1"),
        row("uncertain", NOON, "uncertain", "0.25", "conv-2"),
        row("failed", NOON, "failed", "9.00", "conv-1"),
        row("refused", NOON, "refused", "9.00", "conv-1"),
        row("yesterday", YESTERDAY, "paid", "9.00", "conv-1"),
    ];

    it("counts today's paid, pending and uncertain rows: what moved, and what may still", () => {
        expect(spentTodayAtomic(rows, NOON, usdToAtomic)).toBe(usdToAtomic("1.75"));
    });

    it("narrows to one conversation's rows for its own cap", () => {
        expect(spentTodayAtomic(rows, NOON, usdToAtomic, "conv-1")).toBe(usdToAtomic("1.50"));
        expect(spentTodayAtomic(rows, NOON, usdToAtomic, "conv-2")).toBe(usdToAtomic("0.25"));
        expect(spentTodayAtomic(rows, NOON, usdToAtomic, "conv-3")).toBe(0n);
    });
});

describe("how a row moves on", () => {
    it("a pending row takes any outcome, and keeps the signer's id and the transaction", () => {
        expect(settledRow(row("a", NOON, "pending"), "pending", { paymentId: "pay_1" })).toMatchObject({ outcome: "pending", paymentId: "pay_1" });
        expect(settledRow(row("a", NOON, "pending"), "paid", { transaction: "0xabc" })).toMatchObject({ outcome: "paid", transaction: "0xabc" });
        expect(settledRow(row("a", NOON, "pending"), "uncertain")).toMatchObject({ outcome: "uncertain" });
    });

    it("an uncertain row moves only to what the platform or the chain said: paid or failed", () => {
        expect(settledRow(row("a", NOON, "uncertain"), "paid").outcome).toBe("paid");
        expect(settledRow(row("a", NOON, "uncertain"), "failed").outcome).toBe("failed");
        expect(settledRow(row("a", NOON, "uncertain"), "refused").outcome).toBe("uncertain");
    });

    it("a closed row stays closed, so a late writer never undoes what reconciling found; a paid row may still gain its hash", () => {
        expect(settledRow(row("a", NOON, "paid"), "uncertain").outcome).toBe("paid");
        expect(settledRow(row("a", NOON, "failed"), "paid").outcome).toBe("failed");
        expect(settledRow(row("a", NOON, "paid"), "paid", { transaction: "0xdef" })).toMatchObject({ outcome: "paid", transaction: "0xdef" });
    });
});

describe("the ledger's cap", () => {
    it("drops the oldest closed rows of earlier days first", () => {
        const rows = [row("old-1", YESTERDAY, "paid"), row("old-2", YESTERDAY, "refused"), row("today", NOON, "paid")];
        expect(trimRows(rows, 2, NOON, (kept) => isOpen(kept.outcome)).map((kept) => kept.id)).toEqual(["old-2", "today"]);
    });

    it("never drops a row of today, nor one still open, even past the cap", () => {
        const rows = [row("old-open", YESTERDAY, "uncertain"), row("old-pending", YESTERDAY, "pending"), row("today-1", NOON, "refused"), row("today-2", NOON, "paid")];
        expect(trimRows(rows, 2, NOON, (kept) => isOpen(kept.outcome)).map((kept) => kept.id)).toEqual(["old-open", "old-pending", "today-1", "today-2"]);
    });
});
