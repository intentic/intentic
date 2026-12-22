import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AuditEventSchema } from "@intentic/sandbox-contract/schemas/audit";
import { unstubbed } from "@intentic/testing";
import { fileAuditLog } from "../audit/audit-store.js";
import { askAnswered } from "../conversations/asks/ask-calls.js";
import { WALLET_AUDIT_ACTIONS, walletActor, walletAuditEvent, type WalletAuditKind } from "./wallet-audit.js";
import type { OpenedPayment } from "./wallet-ledger.js";

// (2026-12-21) Payments were not on the hash-chained trail: only the owner's change to the cap that decided them was.
// Every outcome is now a record there, which verifies as part of the chain like any other.

const failOnWarn = (message: string, error: Error): never => {
    throw new Error(`${message}: ${error.message}`);
};

const FACTS = { host: "api.example.com", network: "eip155:8453", amountUsd: "0.10", payTo: "0x209693Bc6afc0C5328bA36FaF03C514EF312287C" };

test("every payment outcome is a record the trail takes, chained and verified, naming the conversation that asked", async () => {
    const log = fileAuditLog(mkdtempSync(join(tmpdir(), "wallet-audit-")), failOnWarn);
    const kinds: WalletAuditKind[] = ["signed", "paid", "uncertain", "failed", "refused", "declined", "approvalRequired"];
    expect(Object.keys(WALLET_AUDIT_ACTIONS).sort()).toEqual([...kinds].sort());
    for (const kind of kinds) {
        const event = walletAuditEvent(kind, walletActor("conv-1"), { ...FACTS, paymentId: "pay_1", reason: kind });
        expect(AuditEventSchema.parse(event)).toEqual(event);
        log.record(event);
    }
    await log.flush();
    const { records } = await log.list({ limit: 100, action: "wallet.payment." });
    expect(records.map((record) => record.action).toReversed()).toEqual([
        "wallet.payment.signed",
        "wallet.payment.paid",
        "wallet.payment.uncertain",
        "wallet.payment.failed",
        "wallet.payment.refused",
        "wallet.payment.declined",
        "wallet.payment.approval_required",
    ]);
    expect(records.map((record) => record.outcome).toReversed()).toEqual([undefined, undefined, "failed", "failed", "refused", "refused", "refused"]);
    expect(records[0]).toMatchObject({ actor: { kind: "agent", conversationId: "conv-1" }, target: "api.example.com", details: { amountUsd: "0.10", paymentId: "pay_1" } });
    expect(await log.verify()).toMatchObject({ ok: true, checked: kinds.length });
});

test("the owner's no on a queued payment is a declined record beside the ledger's row", async () => {
    const recorded: unknown[] = [];
    const rows: { readonly payment: OpenedPayment; readonly outcome: string }[] = [];
    await askAnswered(
        unstubbed<Parameters<typeof askAnswered>[0]>("services", {
            walletLedger: unstubbed("walletLedger", { record: async (payment, outcome) => void rows.push({ payment, outcome }) }),
            audit: unstubbed("audit", { record: (event) => void recorded.push(event) }),
        }),
        {
            conversationId: "conv-7",
            why: "the free tier has no intraday data",
            subject: {
                kind: "queued",
                call: { gate: "payment", amountUsd: "0.10", payTo: FACTS.payTo, host: FACTS.host, network: FACTS.network, method: "GET", url: "https://api.example.com/x" },
                useCase: "payments",
                source: "cap",
                because: "$0.10 is above the owner's cap for payments made unasked",
                key: "k",
            },
        },
        { answer: "declined" },
    );
    expect(rows).toEqual([{ payment: expect.objectContaining({ conversationId: "conv-7", amountUsd: "0.10" }), outcome: "declined" }]);
    expect(recorded).toEqual([
        expect.objectContaining({ action: "wallet.payment.declined", outcome: "refused", actor: { kind: "agent", conversationId: "conv-7" }, details: expect.objectContaining({ approval: "need" }) }),
    ]);
});
