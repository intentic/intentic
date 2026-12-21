import { generateKeyPairSync, sign as signEd25519 } from "node:crypto";
import type { WalletSettleBody, WalletSignerStatus, WalletSignSvmBody } from "@intentic/api-contract/ingress";
import {
    base58Encode,
    checkSvmPayment,
    decodeSvmBase64,
    encodeSvmTransaction,
    MEMO_PROGRAM,
    type SvmTransaction,
    toBase64,
    TOKEN_PROGRAM,
} from "@intentic/sandbox-contract/protocol/solana/x402-svm";
import { usdcEvmNonce } from "@intentic/sandbox-contract/protocol/mpp/payment-auth";
import { canonicalJson } from "@intentic/sandbox-contract/protocol/s2s/canonical";
import { SOLANA_USDC_NETWORKS } from "@intentic/sandbox-contract/x402";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import { type WalletConfig, WalletConfigSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { z } from "zod";
import { opt } from "../opt.js";
import { gatedPaidFetch, type PaymentGateDeps } from "./payment-offer.js";
import type { PaidFetchRequest } from "./wallet-pay.js";
import { type PaymentRow, settledRow, type WalletLedgerStore } from "./wallet-ledger.js";
import type { SignerView, WalletSigner } from "./wallet-signer.js";
import { parkedCards } from "../conversations/actor/parked-cards.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import { createHeldCards } from "../guard/held-cards.js";
import { queuedGateCases, queuedNeedsHarness } from "../guard/queue/queued-needs.testing.js";
import { guardrailsAt } from "../guardrails/guardrails.testing.js";

// Where a turn here parks its cards: one fleet's actors.
const cards = parkedCards(memoryFleet().conversations);
// Where a payment the owner's guardrails queue waits for them: real needs, fresh for every test.
const queued = queuedNeedsHarness({ ownerEmail: "owner@corp.com" });
beforeEach(() => queued.reset());

// Drives the payment gate end to end: a signature is requested only when policy allows it and, unless the owner's
// guardrail lets it through unasked, a click approves it; every other path spends nothing.
// The fake endpoint runs the real x402 handshake: 402 with a challenge, then 200 to the retry carrying payment.

const ADDRESS = "0x857b06519E91e3A54538791bDbb0E22373e36b66";
const PAY_TO = "0x209693Bc6afc0C5328bA36FaF03C514EF312287C";
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

const base64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64");

const challengeFor = (amountAtomic: string, over: Record<string, unknown> = {}): string =>
    base64({
        x402Version: 2,
        resource: { url: "https://api.example.com/premium", description: "Premium market data" },
        accepts: [
            {
                scheme: "exact",
                network: "eip155:8453",
                amount: amountAtomic,
                asset: USDC_BASE,
                payTo: PAY_TO,
                maxTimeoutSeconds: 60,
                extra: { name: "USD Coin", version: "2" },
                ...over,
            },
        ],
    });

// The owner's guardrail for payments: `ask` unless a test says otherwise, so every payment raises its card and waits;
// `allowUpTo` is Comfort's allow with the owner's cap.
const ASKS = guardrailsAt({ useCases: { payments: "ask" } });
const allowUpTo = (paymentCapUsd: string) => guardrailsAt({ paymentCapUsd });

const wallet = (over: Partial<WalletConfig> = {}): WalletConfig => ({
    network: "eip155:8453",
    address: ADDRESS,
    perPaymentMaxUsd: "1.00",
    dailyCapUsd: "5.00",
    requirePasskey: "off",
    ...over,
});

// An in-memory ledger with the real store's semantics: open/settle/record and the same spent-today rule (paid plus
// in-flight).
const memoryLedger = (seed: readonly PaymentRow[] = []): WalletLedgerStore & { readonly rows: PaymentRow[] } => {
    const rows: PaymentRow[] = [...seed];
    let next = 0;
    return {
        rows,
        open: async (payment, authorization) => {
            const id = `row-${(next += 1)}`;
            rows.push({ id, at: Date.now(), outcome: "pending", ...payment, ...authorization });
            return id;
        },
        settle: async (id, outcome, facts) => {
            const index = rows.findIndex((row) => row.id === id);
            if (index >= 0) {
                rows[index] = settledRow(rows[index]!, outcome, facts);
            }
        },
        record: async (payment, outcome) => {
            rows.push({ id: `row-${(next += 1)}`, at: Date.now(), outcome, ...payment });
        },
        all: async () => rows,
    };
};

interface Fake {
    readonly deps: PaymentGateDeps;
    readonly frames: AgentEvent[];
    readonly signed: unknown[];
    readonly ledger: WalletLedgerStore & { readonly rows: PaymentRow[] };
    readonly paidHeaders: (string | null)[];
    // Every card the owner's devices were told a turn now waits on.
    readonly awaited: { readonly conversationId: string; readonly kind: string }[];
    // Ends the turn the cards went up in (and starts the next, as a wake does), which settles a card nobody answered.
    readonly endTurn: () => void;
    readonly held: ReturnType<typeof createHeldCards>;
    readonly woken: string[];
    // Every record the gate wrote to the audit trail.
    readonly audited: AuditEvent[];
}

// The platform's signer as a test sets it: its view of the wallet, what it was told after each paid retry, and how
// often its cached view was dropped.
const signerOf = (view: SignerView): Pick<WalletSigner, "status" | "invalidate" | "settle"> & { readonly reported: WalletSettleBody[]; invalidated: number; view: SignerView } => {
    const signer = {
        view,
        reported: [] as WalletSettleBody[],
        invalidated: 0,
        status: async () => signer.view,
        invalidate: () => {
            signer.invalidated += 1;
        },
        settle: async (body: WalletSettleBody) => {
            signer.reported.push(body);
        },
    };
    return signer;
};

// The signer's numbers: generous unless a test narrows one.
const signerStatus = (over: Partial<WalletSignerStatus> = {}): SignerView => ({
    kind: "known",
    status: {
        network: "eip155:8453",
        address: ADDRESS,
        perPaymentMaxUsd: "1.00",
        dailyCapUsd: "5.00",
        unaskedMaxUsd: "1.00",
        allowHosts: [],
        denyHosts: [],
        requirePasskey: false,
        spentTodayUsd: "0.00",
        ...over,
    },
});

// What the signer answers to a signature it releases, naming its row.
const SIGNED_WITH_ID = { status: 200, contentType: "application/json", body: JSON.stringify({ signature: `0x${"ab".repeat(65)}`, paymentId: "pay_1" }) };

const fake = (
    over: Partial<PaymentGateDeps> = {},
    endpoint?: { readonly challenge?: string; readonly retryStatus?: number; readonly settlement?: unknown; readonly retryThrows?: boolean },
): Fake => {
    const audited: AuditEvent[] = [];
    const frames: AgentEvent[] = [];
    const signed: unknown[] = [];
    const paidHeaders: (string | null)[] = [];
    const awaited: { conversationId: string; kind: string }[] = [];
    const ledger = memoryLedger();
    let turn = Promise.withResolvers<void>();
    const woken: string[] = [];
    const held = createHeldCards(async (_conversationId, prompt) => void woken.push(prompt));
    const deps: PaymentGateDeps = {
        cards,
        hold: { held, finished: () => turn.promise, queue: queued.queue },
        wallet: async () => wallet(),
        ledger,
        sign: async (request) => {
            signed.push(request);
            return { status: 200, contentType: "application/json", body: JSON.stringify({ signature: `0x${"ab".repeat(65)}` }) };
        },
        fetchFn: (async (_url: string | URL, init?: RequestInit) => {
            const header = new Headers(init?.headers).get("PAYMENT-SIGNATURE");
            paidHeaders.push(header);
            if (header === null) {
                return new Response("", { status: 402, headers: { "payment-required": endpoint?.challenge ?? challengeFor("100000") } });
            }
            if (endpoint?.retryThrows === true) {
                throw new Error("socket hang up");
            }
            return new Response(`{"data":"ok"}`, {
                status: endpoint?.retryStatus ?? 200,
                headers: {
                    "content-type": "application/json",
                    "payment-response": base64(endpoint?.settlement ?? { success: true, transaction: "0xdeadbeef", network: "eip155:8453" }),
                },
            });
        }) as unknown as typeof fetch,
        liveRun: (conversationId) => ({ conversationId: conversationId ?? "sole-conv", push: (event) => frames.push(event) }),
        observe: () => {},
        awaiting: (conversationId, kind) => awaited.push({ conversationId, kind }),
        tainted: () => false,
        guardrails: ASKS,
        audit: (event) => void audited.push(event),
        ...over,
    };
    const endTurn = (): void => {
        turn.resolve();
        turn = Promise.withResolvers<void>();
    };
    return { deps, frames, signed, ledger, paidHeaders, awaited, endTurn, held, woken, audited };
};

const asked = (over: Partial<PaidFetchRequest> = {}): PaidFetchRequest => ({
    url: "https://api.example.com/premium",
    method: "GET",
    body: undefined,
    contentType: undefined,
    maxUsd: undefined,
    why: "the free tier has no intraday data",
    conversationId: "conv-1",
    signal: new AbortController().signal,
    ...over,
});

// (2026-12-21) An MPP endpoint (draft-httpauth-payment-01): a 402 whose WWW-Authenticate carries the `Payment`
// challenges `challenges` makes for its nth unpaid request (with `v1Body` as its body where the 402 is x402 v1 too), then
// to a retry carrying a credential or an x402 payment, `retry`'s answer and its Payment-Receipt. `sent` is what each
// request carried.
const mppEndpoint = (
    challenges: (probe: number) => string,
    retry: { readonly status?: number; readonly body?: string; readonly receipt?: unknown; readonly v1Body?: string } = {},
) => {
    const sent: { readonly authorization: string | null; readonly paymentAuthorization: string | null; readonly x402: string | null }[] = [];
    let probes = 0;
    const fetchFn = (async (_url: string | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        const carried = { authorization: headers.get("authorization"), paymentAuthorization: headers.get("payment-authorization"), x402: headers.get("x-payment") };
        sent.push(carried);
        if (carried.authorization === null && carried.paymentAuthorization === null && carried.x402 === null) {
            probes += 1;
            const problem = JSON.stringify({ type: "https://paymentauth.org/problems/payment-required", title: "Payment Required", status: 402 });
            return new Response(retry.v1Body ?? problem, { status: 402, headers: { "www-authenticate": challenges(probes), "content-type": "application/problem+json" } });
        }
        const receipt = retry.receipt === undefined ? undefined : Buffer.from(JSON.stringify(retry.receipt)).toString("base64url");
        return new Response(retry.body ?? `{"data":"ok"}`, { status: retry.status ?? 200, headers: { "content-type": "application/json", ...opt("payment-receipt", receipt) } });
    }) as unknown as typeof fetch;
    return { fetchFn, sent, probes: () => probes };
};

// A `Payment` challenge for `method`, its request JCS-serialized and base64url-encoded as an endpoint sends it.
const requestParam = (request: unknown): string => Buffer.from(canonicalJson(request)).toString("base64url");
const paymentChallenge = (method: string, id: string, request: unknown, expires: string, more = ""): string =>
    `Payment id="${id}", realm="api.example.com", method="${method}", intent="charge", request="${requestParam(request)}", expires="${expires}"${more}`;

// A credential as the endpoint decodes it.
const CredentialSchema = z.object({ challenge: z.record(z.string(), z.string()), source: z.string(), payload: z.record(z.string(), z.unknown()) });
const credentialOf = (value: string | null | undefined) => CredentialSchema.parse(JSON.parse(Buffer.from((value ?? "").replace(/^Payment /, ""), "base64url").toString("utf8")));

const answerCard = async (frames: AgentEvent[], approve: boolean, approvalId?: string): Promise<void> => {
    while (frames.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 1));
    }
    const raised = frames[0]!;
    if (raised.kind !== "payment_offer") {
        throw new Error(`expected a payment_offer frame, got ${raised.kind}`);
    }
    cards.resolve({ kind: "payment_offer", requestId: raised.requestId, approve, ...(approvalId !== undefined ? { approvalId } : {}) });
};

it("pays only after the click, and receipts the endpoint's own settlement", async () => {
    const { deps, frames, signed, ledger, paidHeaders, awaited } = fake();
    const pending = gatedPaidFetch(deps, asked());
    await answerCard(frames, true);
    const answer = await pending;
    expect(answer.status).toBe(200);
    expect(answer.paidUsd).toBe("0.10");
    expect(answer.transaction).toBe("0xdeadbeef");
    // The unpaid probe goes first, then exactly one retry carrying the payment header.
    expect(paidHeaders).toEqual([null, expect.any(String)]);
    expect(signed).toHaveLength(1);
    // Every number on the card comes from the challenge; the agent's only contribution is the `why` line.
    expect(frames[0]).toMatchObject({
        kind: "payment_offer",
        offer: { amountUsd: "0.10", payTo: PAY_TO, network: "eip155:8453", dailyCapUsd: "5.00", why: "the free tier has no intraday data", host: "api.example.com" },
    });
    expect(frames.map((frame) => frame.kind)).toEqual(["payment_offer", "resolved", "payment_receipt"]);
    expect(frames[2]).toMatchObject({ kind: "payment_receipt", outcome: "paid", amountUsd: "0.10", transaction: "0xdeadbeef" });
    expect(ledger.rows.at(-1)).toMatchObject({ outcome: "paid", amountUsd: "0.10", host: "api.example.com" });
    // A payment card parks the turn like any other, so the owner's devices hear it waits.
    expect(awaited).toEqual([{ conversationId: "conv-1", kind: "payment_offer" }]);
});

// The wallet that pays is the owner's, so the card that releases a payment is the owner's to answer: another member's
// click is refused and leaves the card waiting, as a stranger's would on any card addressed to a person.
it("takes a payment's approval from the owner alone, leaving the card up for anyone else's click", async () => {
    const { deps, frames, signed } = fake({ ownerEmail: async () => "ada@example.com" });
    const pending = gatedPaidFetch(deps, asked());
    while (frames.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 1));
    }
    const { requestId } = frames[0] as Extract<AgentEvent, { kind: "payment_offer" }>;
    const approve = { kind: "payment_offer", requestId, approve: true } as const;
    for (const role of ["maintainer", "collaborator"] as const) {
        expect(cards.resolve(approve, { email: `${role}@example.com`, tier: role })).toEqual({ refused: "Only the owner (ada@example.com) can approve a payment from this sandbox's wallet." });
    }
    expect(cards.resolve(approve)).toEqual({ refused: expect.stringContaining("Only the owner") });
    expect(signed).toEqual([]);
    expect(cards.resolve(approve, { email: "ADA@example.com", tier: "owner" })).toBe("settled");
    expect((await pending).status).toBe(200);
    expect(signed).toHaveLength(1);
});

it("a skip signs nothing and says nothing was spent", async () => {
    const { deps, frames, signed, ledger, audited } = fake();
    const pending = gatedPaidFetch(deps, asked());
    await answerCard(frames, false);
    const answer = await pending;
    expect(answer.status).toBe(403);
    expect(signed).toEqual([]);
    expect(answer.body).toContain("nothing was spent");
    expect(ledger.rows.at(-1)).toMatchObject({ outcome: "declined" });
    expect(audited).toEqual([
        expect.objectContaining({ action: "wallet.payment.declined", outcome: "refused", actor: { kind: "agent", conversationId: "conv-1" }, target: "api.example.com" }),
    ]);
});

it("an offer nobody answered before its turn ended spends nothing, and says so", async () => {
    const { deps, signed, frames, endTurn, ledger } = fake();
    const pending = gatedPaidFetch(deps, asked());
    while (frames.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 1));
    }
    endTurn();
    const answer = await pending;
    expect(answer.status).toBe(408);
    expect(signed).toEqual([]);
    expect(answer.body).toContain("The turn ended before the owner answered");
    expect(ledger.rows.at(-1)).toMatchObject({ outcome: "unanswered" });
});

it("waits for the owner however long it takes: an approval long past ten minutes still pays", async () => {
    jest.useFakeTimers();
    const { deps, frames, signed } = fake();
    const pending = gatedPaidFetch(deps, asked());
    try {
        for (let tick = 0; tick < 50 && frames.length === 0; tick += 1) {
            await Promise.resolve();
            jest.advanceTimersByTime(1);
        }
        jest.advanceTimersByTime(3 * 60 * 60_000);
    } finally {
        jest.useRealTimers();
    }
    await answerCard(frames, true);
    expect((await pending).status).toBe(200);
    expect(signed).toHaveLength(1);
});

it("keeps the offer up when the CLI stops waiting; a late yes wakes the conversation and the same request pays once with no second card", async () => {
    const { deps, frames, signed, held, woken, endTurn } = fake();
    const gone = new AbortController();
    const first = gatedPaidFetch(deps, asked({ signal: gone.signal }));
    while (frames.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 1));
    }
    gone.abort();
    const waiting = await first;
    expect(waiting.status).toBe(409);
    expect(waiting.body).toContain("Still waiting for the owner");

    const closing = held.hold("conv-1", undefined);
    await answerCard(frames, true);
    await closing;
    endTurn();
    expect(woken).toHaveLength(1);
    expect(woken[0]).toContain("The owner allowed paying $0.10 to api.example.com after your turn ended.");

    expect((await gatedPaidFetch(deps, asked())).status).toBe(200);
    expect(signed).toHaveLength(1);
    expect(frames.filter((frame) => frame.kind === "payment_offer")).toHaveLength(1);
    // Used once: the next request asks afresh.
    const again = gatedPaidFetch(deps, asked());
    while (frames.filter((frame) => frame.kind === "payment_offer").length < 2) {
        await new Promise((resolve) => setTimeout(resolve, 1));
    }
    const second = frames.findLast((frame) => frame.kind === "payment_offer");
    if (second?.kind !== "payment_offer") {
        throw new Error("no second offer");
    }
    cards.resolve({ kind: "payment_offer", requestId: second.requestId, approve: false });
    expect((await again).status).toBe(403);
});

it("refuses a price over the per-payment ceiling without even raising a card", async () => {
    const { deps, frames, signed } = fake({}, { challenge: challengeFor("2500000") });
    const answer = await gatedPaidFetch(deps, asked());
    expect(answer.status).toBe(403);
    expect(answer.body).toContain("per-payment ceiling");
    expect(frames).toEqual([]);
    expect(signed).toEqual([]);
});

it("refuses when the day's cap is already committed, counting in-flight payments", async () => {
    const ledger = memoryLedger([
        { id: "old", at: Date.now(), url: "https://x", host: "x", payTo: PAY_TO, network: "eip155:8453", amountUsd: "4.50", outcome: "paid" },
        // A pending row holds against the cap conservatively: its fate is still unknown.
        { id: "flight", at: Date.now(), url: "https://y", host: "y", payTo: PAY_TO, network: "eip155:8453", amountUsd: "0.45", outcome: "pending" },
    ]);
    const { deps, signed, frames } = fake({ ledger });
    const answer = await gatedPaidFetch(deps, asked());
    expect(answer.status).toBe(403);
    expect(answer.body).toContain("daily cap");
    expect(frames).toEqual([]);
    expect(signed).toEqual([]);
});

// An empty history would read as nothing spent today, reopening the whole cap to payments made unasked.
it("refuses when the ledger cannot be read, even where the guardrail pays unasked: the cap cannot be checked", async () => {
    const ledger = memoryLedger();
    const unreadable: WalletLedgerStore = {
        ...ledger,
        all: async () => {
            throw new Error("the wallet ledger could not be read (the file is not valid JSON), so today's spending is unknown");
        },
    };
    const { deps, signed, frames } = fake({ ledger: unreadable, guardrails: allowUpTo("0.25") });
    const answer = await gatedPaidFetch(deps, asked());
    expect(answer.status).toBe(500);
    expect(JSON.parse(answer.body)).toEqual({
        error: {
            type: "ledger_unreadable",
            message:
                "This payment cannot be checked against the daily cap, so nothing was spent: the wallet ledger could not be read (the file is not valid JSON), so today's spending is unknown.",
        },
    });
    expect(frames).toEqual([]);
    expect(signed).toEqual([]);
    expect(ledger.rows).toEqual([]);
});

it("honours the agent's own --max as a narrowing bound", async () => {
    const { deps, signed } = fake();
    const answer = await gatedPaidFetch(deps, asked({ maxUsd: "0.05" }));
    expect(answer.status).toBe(403);
    expect(answer.body).toContain("--max");
    expect(signed).toEqual([]);
});

// The owner's guardrail for `payments` (docs/architecture/guardrails.md): Comfort's allow pays up to the owner's cap
// unasked and queues a payment above it; queue queues every payment; never refuses; ask is the card every test above
// waits on. A queued payment raises no card: it answers at once that nothing was paid, and waits for the owner as a need.
describe("the owner's guardrail for payments", () => {
    it("under Comfort a payment up to the cap goes through unasked: one equal to the cap is paid", async () => {
        const { deps, frames, signed, ledger } = fake({ guardrails: allowUpTo("0.10") });
        const answer = await gatedPaidFetch(deps, asked());
        expect(answer.status).toBe(200);
        expect(signed).toHaveLength(1);
        expect(frames).toEqual([]);
        expect(ledger.rows.at(-1)).toMatchObject({ outcome: "paid", auto: true });
    });

    it("one a millionth of a dollar above the cap is queued: no card, a need only the owner answers, and their yes lets the same request pay once", async () => {
        const { deps, frames, signed, ledger } = fake({ guardrails: allowUpTo("0.099999") });
        const answer = await gatedPaidFetch(deps, asked());
        expect(answer.status).toBe(409);
        expect(JSON.parse(answer.body)).toMatchObject({ error: { type: "queued_for_owner" } });
        expect(answer.body).toContain("Queued for the owner: $0.10 is above the owner's cap for payments made unasked");
        expect(signed).toEqual([]);
        expect(frames).toEqual([]);
        const [need] = await queued.all();
        expect(need).toMatchObject({
            conversationId: "conv-1",
            title: "Pay $0.10 to api.example.com?",
            why: "the free tier has no intraday data",
            subject: {
                kind: "queued",
                call: { gate: "payment", amountUsd: "0.10", payTo: PAY_TO, host: "api.example.com", network: "eip155:8453", method: "GET", url: "https://api.example.com/premium" },
                useCase: "payments",
                source: "cap",
                because: "$0.10 is above the owner's cap for payments made unasked",
            },
        });
        // Another member with Full access cannot spend the owner's money; the owner can.
        await expect(queued.approve(need?.id ?? "", { email: "eve@corp.com", maintainer: true })).rejects.toThrow("Only the owner (owner@corp.com)");
        await queued.approve(need?.id ?? "");
        expect(queued.woken[0]?.prompt).toContain("The owner allowed paying $0.10 to api.example.com");
        const paid = await gatedPaidFetch(deps, asked());
        expect(paid.status).toBe(200);
        expect(signed).toHaveLength(1);
        expect(frames).toEqual([]);
        expect(ledger.rows.at(-1)).toMatchObject({ outcome: "paid", auto: false });
    });

    describe("a payment queued above the cap", () => {
        const queuing = fake({ guardrails: allowUpTo("0.05") });
        queuedGateCases({
            gate: "payment",
            harness: queued,
            conversationId: "conv-1",
            heldCards: queuing.held,
            call: () => gatedPaidFetch(queuing.deps, asked()),
            ran: (answer) => answer.status === 200,
            said: (answer) => answer.body,
            standingRuns: false,
        });
    });

    it("under Secure a payment under the cap waits on the owner's card, and is paid only after the click", async () => {
        const { deps, frames, signed } = fake({ guardrails: guardrailsAt({ posture: "secure", paymentCapUsd: "10" }) });
        const pending = gatedPaidFetch(deps, asked());
        await answerCard(frames, true);
        expect((await pending).status).toBe(200);
        expect(frames[0]).toMatchObject({ kind: "payment_offer", offer: { amountUsd: "0.10" } });
        expect(signed).toHaveLength(1);
    });

    it("queue queues every payment, even one under the cap; never refuses it and records the refusal", async () => {
        const queuing = fake({ guardrails: guardrailsAt({ useCases: { payments: "queue" } }) });
        const answer = await gatedPaidFetch(queuing.deps, asked({ conversationId: "conv-queue" }));
        expect(answer.status).toBe(409);
        expect(answer.body).toContain("the owner's guardrails hold payments for them as set for the whole use case");
        expect(queuing.signed).toEqual([]);
        expect(await queued.all()).toEqual([expect.objectContaining({ conversationId: "conv-queue", subject: expect.objectContaining({ source: "useCase" }) })]);

        const refusing = fake({ guardrails: guardrailsAt({ useCases: { payments: "never" } }) });
        const refused = await gatedPaidFetch(refusing.deps, asked());
        expect(refused.status).toBe(403);
        expect(JSON.parse(refused.body)).toMatchObject({ error: { type: "refused_by_guardrails" } });
        expect(refusing.frames).toEqual([]);
        expect(refusing.signed).toEqual([]);
        expect(refusing.ledger.rows.at(-1)).toMatchObject({ outcome: "refused" });
    });

    it("a wallet card stored with the auto-approve band it once had still parses, and under ask a payment inside it waits on the card", async () => {
        const stored = WalletConfigSchema.parse({ ...wallet(), autoApproveUnderUsd: "1.00" });
        const { deps, frames, signed } = fake({ wallet: async () => stored });
        const pending = gatedPaidFetch(deps, asked());
        await answerCard(frames, true);
        expect((await pending).status).toBe(200);
        expect(frames[0]).toMatchObject({ kind: "payment_offer" });
        expect(signed).toHaveLength(1);
    });

    it("on a turn that has read outside content, Comfort asks first and waits, as the band it replaced did", async () => {
        // The guardrail covers the agent's own judgment; content read from outside replaces that judgment.
        const { deps, frames, signed } = fake({ guardrails: allowUpTo("0.25"), tainted: () => true });
        const pending = gatedPaidFetch(deps, asked());
        await answerCard(frames, true);
        expect((await pending).status).toBe(200);
        expect(signed).toHaveLength(1);
        expect(frames[0]).toMatchObject({ kind: "payment_offer" });
    });

    // Every turn presents the same agent token: one that dropped its stamp, or a process its finished turn left behind,
    // must not spend unasked where its turn's taint would have asked.
    it("asks first on a payment no live turn vouches for", async () => {
        const unnamed = fake({ guardrails: allowUpTo("0.25") });
        const pending = gatedPaidFetch(unnamed.deps, asked({ conversationId: undefined }));
        await answerCard(unnamed.frames, true);
        expect((await pending).status).toBe(200);
        expect(unnamed.frames[0]).toMatchObject({ kind: "payment_offer" });
        expect(unnamed.signed).toHaveLength(1);
        // A conversation with no live turn has nowhere to ask, so nothing is spent at all.
        const ended = fake({ guardrails: allowUpTo("0.25"), liveRun: () => undefined });
        const answer = await gatedPaidFetch(ended.deps, asked({ conversationId: "conv-1" }));
        expect(answer.status).toBe(409);
        expect(answer.body).toContain("needs a live conversation");
        expect(ended.signed).toEqual([]);
    });

    it("queues a payment under the cap when the host is not on the allow list", async () => {
        const { deps, frames, signed } = fake({ guardrails: allowUpTo("0.25"), wallet: async () => wallet({ allow: "trusted.example" }) });
        const answer = await gatedPaidFetch(deps, asked({ conversationId: "conv-allow-list" }));
        expect(answer.status).toBe(409);
        expect(answer.body).toContain("the host is not on the wallet's allow list");
        expect(signed).toEqual([]);
        expect(frames).toEqual([]);
        expect(await queued.all()).toEqual([expect.objectContaining({ subject: expect.objectContaining({ source: "allow-list" }) })]);
    });
});

it("refuses a denied host outright, whatever the price", async () => {
    const { deps, signed, frames } = fake({ guardrails: allowUpTo("1.00"), wallet: async () => wallet({ deny: "example.com" }) });
    const answer = await gatedPaidFetch(deps, asked());
    expect(answer.status).toBe(403);
    expect(answer.body).toContain("deny list");
    expect(frames).toEqual([]);
    expect(signed).toEqual([]);
});

// A deny entry means its domain however the host is spelled and however the entry was pasted: before, a trailing dot on
// the URL's host slipped the list and, where payments went through unasked with no allow list, paid with no card at all.
describe("deny and allow lists read hosts the way secret host lists do", () => {
    const denied = async (deny: string, url: string) => {
        const { deps, signed, frames } = fake({ guardrails: allowUpTo("1.00"), wallet: async () => wallet({ deny }) });
        const answer = await gatedPaidFetch(deps, asked({ url }));
        return { answer, signed, frames };
    };

    it.each([
        ["evil.com", "https://evil.com./x"],
        ["evil.com", "https://API.Evil.com/x"],
        ["https://evil.com", "https://evil.com/x"],
        ["https://evil.com/pay", "https://api.evil.com/x"],
        ["*.evil.com", "https://api.evil.com/x"],
        ["Evil.com.", "https://evil.com/x"],
        ["evil.com:443", "https://evil.com/x"],
    ])("a deny entry %s refuses %s", async (deny, url) => {
        const { answer, signed, frames } = await denied(deny, url);
        expect(answer.status).toBe(403);
        expect(answer.body).toContain("deny list");
        expect(signed).toEqual([]);
        expect(frames).toEqual([]);
    });

    it("a wildcard covers only the hosts under it, and a domain never a lookalike", async () => {
        const wildcard = await denied("*.evil.com", "https://evil.com/x");
        expect(wildcard.answer.status).toBe(200);
        const lookalike = await denied("evil.com", "https://notevil.com/x");
        expect(lookalike.answer.status).toBe(200);
    });

    it("a host no list can name is never paid unasked, and is refused while a deny list stands", async () => {
        const banded = fake({ guardrails: allowUpTo("1.00") });
        const held = await gatedPaidFetch(banded.deps, asked({ url: "https://[::1]/x", conversationId: "conv-ipv6" }));
        expect(held.status).toBe(409);
        expect(held.body).toContain("Queued for the owner");
        expect(await queued.all()).toHaveLength(1);
        expect(banded.signed).toEqual([]);

        const { answer, signed } = await denied("other.example", "https://[::1]/x");
        expect(answer.status).toBe(403);
        expect(answer.body).toContain("cannot be checked against the wallet's deny list");
        expect(signed).toEqual([]);
    });

    it("an allow entry pasted as a URL or with a trailing dot still lets the guardrail pay unasked", async () => {
        for (const allow of ["https://api.example.com/v1", "example.com.", "*.example.com"]) {
            const { deps, frames, signed } = fake({ guardrails: allowUpTo("0.25"), wallet: async () => wallet({ allow }) });
            expect((await gatedPaidFetch(deps, asked())).status).toBe(200);
            expect(frames).toEqual([]);
            expect(signed).toHaveLength(1);
        }
    });

    it("an allow list of nothing readable still queues every payment", async () => {
        const { deps, frames, signed } = fake({ guardrails: allowUpTo("0.25"), wallet: async () => wallet({ allow: "not a host!" }) });
        const answer = await gatedPaidFetch(deps, asked({ conversationId: "conv-unreadable-list" }));
        expect(answer.status).toBe(409);
        expect(frames).toEqual([]);
        expect(await queued.all()).toHaveLength(1);
        expect(signed).toEqual([]);
    });
});

it("refuses a rail the wallet does not hold, naming what the endpoint accepts", async () => {
    const { deps, signed } = fake(
        {},
        { challenge: challengeFor("100000", { network: "eip155:1", asset: "0xdac17f958d2ee523a2206206994597c13d831ec7" }) },
    );
    const answer = await gatedPaidFetch(deps, asked());
    expect(answer.status).toBe(409);
    expect(answer.body).toContain("rails this wallet does not hold");
    expect(signed).toEqual([]);
});

it("passes a free endpoint straight through without a card or a signature", async () => {
    const { deps, frames, signed } = fake({
        fetchFn: (async () =>
            new Response(`{"free":true}`, { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch,
    });
    const answer = await gatedPaidFetch(deps, asked());
    expect(answer.status).toBe(200);
    expect(answer.body).toBe(`{"free":true}`);
    expect(answer.paidUsd).toBeUndefined();
    expect(frames).toEqual([]);
    expect(signed).toEqual([]);
});

// (2026-12-21) This said "nothing was spent". Whoever holds the signed authorization can settle it and still answer an
// error, so after the signature leaves only the platform or the chain can say nothing moved (wallet-reconcile.ts).
it("a paid retry the endpoint refuses leaves the payment uncertain: it may have gone through, and it counts until reconciled", async () => {
    const { deps, frames, ledger, audited } = fake({}, { retryStatus: 402, settlement: { success: false, errorReason: "insufficient_funds" } });
    const pending = gatedPaidFetch(deps, asked());
    await answerCard(frames, true);
    const answer = await pending;
    expect(answer.status).toBe(502);
    const said = JSON.parse(answer.body) as { error: { type: string; message: string } };
    expect(said.error.type).toBe("payment_uncertain");
    expect(said.error.message).toContain("may have gone through: insufficient_funds");
    expect(said.error.message).toContain("Do not pay again for this request");
    expect(said.error.message).toContain("`wallet history` shows that outcome within minutes");
    expect(said.error.message).not.toContain("nothing was spent");
    expect(ledger.rows.at(-1)).toMatchObject({ outcome: "uncertain", nonce: expect.stringMatching(/^0x[0-9a-f]{64}$/), from: ADDRESS, conversationId: "conv-1" });
    expect(frames.at(-1)).toMatchObject({ kind: "payment_receipt", outcome: "uncertain" });
    expect(audited.map((event) => event.action)).toEqual(["wallet.payment.signed", "wallet.payment.uncertain"]);
});

it("refuses when the platform declines to sign, without retrying the endpoint", async () => {
    const { deps, frames, paidHeaders, ledger } = fake({
        sign: async () => ({ status: 403, contentType: "application/json", body: `{"error":"over the daily cap"}` }),
    });
    const pending = gatedPaidFetch(deps, asked());
    await answerCard(frames, true);
    const answer = await pending;
    expect(answer.status).toBe(403);
    expect(answer.body).toContain("declined to sign");
    expect(paidHeaders).toEqual([null]);
    expect(ledger.rows.at(-1)).toMatchObject({ outcome: "refused" });
});

it("refuses the payment when the ledger cannot be written: no spend without a record", async () => {
    const ledger = memoryLedger();
    const { deps, frames, signed } = fake({
        ledger: {
            ...ledger,
            open: async () => {
                throw new Error("disk full");
            },
        },
    });
    const pending = gatedPaidFetch(deps, asked());
    await answerCard(frames, true);
    const answer = await pending;
    expect(answer.status).toBe(500);
    expect(signed).toEqual([]);
});

it("refuses without a wallet, and without a live conversation to ask in", async () => {
    const { deps: noWallet } = fake({ wallet: async () => undefined });
    expect((await gatedPaidFetch(noWallet, asked())).status).toBe(409);
    const { deps: noRun, signed } = fake({ liveRun: () => undefined });
    const answer = await gatedPaidFetch(noRun, asked());
    expect(answer.status).toBe(409);
    expect(answer.body).toContain("live conversation");
    expect(signed).toEqual([]);
});

it("refuses a plain-http URL: a challenge over http could be anyone's", async () => {
    const { deps } = fake();
    expect((await gatedPaidFetch(deps, asked({ url: "http://api.example.com/premium" }))).status).toBe(400);
});

// (2026-12-21) The platform's signer checks what the container checked: above its "pay without asking" ceiling, or for a
// host off its allow list, it signs only against the owner's approval made on the platform, which the card's yes and the
// queued need's yes carry. Its numbers, not the agent-writable wallet card's, bound what is paid unasked.
describe("the platform's signer", () => {
    it("bounds what is paid unasked by its own ceiling: a payment above it is queued for the owner, whatever the guardrail's cap", async () => {
        const signer = signerOf(signerStatus({ unaskedMaxUsd: "0.05" }));
        const { deps, signed, frames } = fake({ guardrails: allowUpTo("10"), signer, wallet: async () => wallet({ unaskedMaxUsd: "5.00" }) });
        const answer = await gatedPaidFetch(deps, asked({ conversationId: "conv-signer-cap" }));
        expect(answer.status).toBe(409);
        expect(answer.body).toContain("$0.10 is above what the wallet's signer pays without the owner's approval ($0.05)");
        expect(signed).toEqual([]);
        expect(frames).toEqual([]);
        expect(await queued.all()).toEqual([expect.objectContaining({ subject: expect.objectContaining({ source: "cap", call: expect.objectContaining({ host: "api.example.com" }) }) })]);
    });

    it("a payment within its ceiling and the guardrail's cap goes through unasked, carrying the conversation it is for", async () => {
        const signer = signerOf(signerStatus({ unaskedMaxUsd: "0.25" }));
        const signed: unknown[] = [];
        const { deps, ledger } = fake({
            guardrails: allowUpTo("1.00"),
            signer,
            sign: async (request) => {
                signed.push(request);
                return SIGNED_WITH_ID;
            },
        });
        const answer = await gatedPaidFetch(deps, asked());
        expect(answer.status).toBe(200);
        expect(signed).toEqual([expect.objectContaining({ conversationId: "conv-1", host: "api.example.com", amountUsd: "0.10" })]);
        expect(signed[0]).not.toHaveProperty("approvalId");
        expect(ledger.rows.at(-1)).toMatchObject({ outcome: "paid", paymentId: "pay_1", conversationId: "conv-1" });
        // What the signer is told of the outcome: settled (the fake endpoint's "0xdeadbeef" is no transaction hash, so none).
        expect(signer.reported).toEqual([{ paymentId: "pay_1", seen: "settled" }]);
    });

    it("its deny list refuses, and its allow list queues a host off it", async () => {
        const denying = fake({ guardrails: allowUpTo("1.00"), signer: signerOf(signerStatus({ denyHosts: ["example.com"] })) });
        const denied = await gatedPaidFetch(denying.deps, asked());
        expect(denied.status).toBe(403);
        expect(JSON.parse(denied.body)).toMatchObject({ error: { type: "denied_host" } });
        expect(denying.signed).toEqual([]);
        expect(denying.ledger.rows.at(-1)).toMatchObject({ outcome: "refused" });

        const allowing = fake({ guardrails: allowUpTo("1.00"), signer: signerOf(signerStatus({ allowHosts: ["trusted.example"] })) });
        const held = await gatedPaidFetch(allowing.deps, asked({ conversationId: "conv-signer-allow" }));
        expect(held.status).toBe(409);
        expect(held.body).toContain("the host is not on the wallet's allow list on the platform");
        expect(allowing.signed).toEqual([]);
    });

    it("refuses what it would not sign before any card goes up: its per-payment ceiling and its day's spend", async () => {
        const ceiling = fake({ signer: signerOf(signerStatus({ perPaymentMaxUsd: "0.05" })) });
        const over = await gatedPaidFetch(ceiling.deps, asked());
        expect(JSON.parse(over.body)).toMatchObject({ error: { type: "over_payment_cap", message: expect.stringContaining("ceiling of $0.05") } });
        expect(ceiling.frames).toEqual([]);

        const spent = fake({ signer: signerOf(signerStatus({ spentTodayUsd: "4.95" })) });
        const full = await gatedPaidFetch(spent.deps, asked());
        expect(JSON.parse(full.body)).toMatchObject({ error: { type: "over_daily_cap", message: expect.stringContaining("$4.95 of the wallet's $5.00 daily cap") } });
        expect(spent.frames).toEqual([]);
    });

    it("a platform from before the route decides by the sandbox's policy, as before", async () => {
        const { deps, signed, frames } = fake({ guardrails: allowUpTo("0.25"), signer: signerOf({ kind: "old" }) });
        expect((await gatedPaidFetch(deps, asked())).status).toBe(200);
        expect(frames).toEqual([]);
        expect(signed).toHaveLength(1);
    });

    it("the card's yes carries the owner's approval to the signer", async () => {
        const { deps, frames, signed } = fake({ signer: signerOf(signerStatus()) });
        const pending = gatedPaidFetch(deps, asked());
        await answerCard(frames, true, "appr_card");
        expect((await pending).status).toBe(200);
        expect(signed).toEqual([expect.objectContaining({ approvalId: "appr_card", conversationId: "conv-1" })]);
    });

    it("the queued need's yes carries the owner's approval to the signer, given as approve or as release", async () => {
        const { deps, signed } = fake({ guardrails: allowUpTo("0.05"), signer: signerOf(signerStatus()) });
        expect((await gatedPaidFetch(deps, asked({ conversationId: "conv-need-yes" }))).status).toBe(409);
        const [need] = await queued.all();
        await queued.approve(need?.id ?? "", undefined, "appr_need");
        expect((await queued.all())[0]).toMatchObject({ status: "met", subject: { approvalId: "appr_need" } });
        expect((await gatedPaidFetch(deps, asked({ conversationId: "conv-need-yes" }))).status).toBe(200);
        expect(signed).toEqual([expect.objectContaining({ approvalId: "appr_need" })]);

        queued.reset();
        const released = fake({ guardrails: allowUpTo("0.05"), signer: signerOf(signerStatus()) });
        expect((await gatedPaidFetch(released.deps, asked({ conversationId: "conv-need-release" }))).status).toBe(409);
        const [waiting] = await queued.all();
        await queued.needs().answer(waiting?.id ?? "", { kind: "release", approvalId: "appr_release" }, { email: "owner@corp.com", maintainer: true });
        expect((await gatedPaidFetch(released.deps, asked({ conversationId: "conv-need-release" }))).status).toBe(200);
        expect(released.signed).toEqual([expect.objectContaining({ approvalId: "appr_release" })]);
    });

    it("an approved card the signer still wants an approval for is refused with its sentence, and nothing was spent", async () => {
        const signer = signerOf(signerStatus());
        const { deps, frames, paidHeaders, ledger, audited } = fake({
            signer,
            sign: async () => ({ status: 428, contentType: "application/json", body: JSON.stringify({ error: "approval_required: $0.10 to api.example.com needs the owner's approval on the platform" }) }),
        });
        const pending = gatedPaidFetch(deps, asked());
        await answerCard(frames, true);
        const answer = await pending;
        expect(answer.status).toBe(403);
        expect(JSON.parse(answer.body)).toMatchObject({
            error: {
                type: "approval_required",
                message: expect.stringContaining("their yes did not carry one: approval_required: $0.10 to api.example.com needs the owner's approval on the platform. Nothing was spent."),
            },
        });
        expect(paidHeaders).toEqual([null]);
        expect(ledger.rows.at(-1)).toMatchObject({ outcome: "refused" });
        expect(signer.invalidated).toBe(1);
        expect(audited.map((event) => event.action)).toEqual(["wallet.payment.approval_required"]);
    });

    it("a payment it would not sign unasked after all (its policy moved) is held for the owner, and their yes pays it with their approval", async () => {
        const signer = signerOf(signerStatus({ unaskedMaxUsd: "1.00" }));
        const signs: unknown[] = [];
        const { deps, frames, ledger } = fake({
            guardrails: allowUpTo("1.00"),
            signer,
            sign: async (request) => {
                signs.push(request);
                return request.approvalId === undefined
                    ? { status: 428, contentType: "text/plain", body: "approval_required: over the wallet's pay-without-asking ceiling" }
                    : SIGNED_WITH_ID;
            },
        });
        const answer = await gatedPaidFetch(deps, asked({ conversationId: "conv-drift" }));
        expect(answer.status).toBe(409);
        expect(JSON.parse(answer.body)).toMatchObject({ error: { type: "queued_for_owner" } });
        expect(answer.body).toContain("the wallet's signer asks the owner to approve this payment");
        expect(signer.invalidated).toBe(1);
        expect(frames).toEqual([]);
        expect(ledger.rows.at(-1)).toMatchObject({ outcome: "refused" });
        const [need] = await queued.all();
        await queued.approve(need?.id ?? "", undefined, "appr_drift");
        // The cached view no longer pays it unasked either way: the need's yes stands for the same request.
        signer.view = signerStatus({ unaskedMaxUsd: "0.05" });
        expect((await gatedPaidFetch(deps, asked({ conversationId: "conv-drift" }))).status).toBe(200);
        expect(signs.at(-1)).toMatchObject({ approvalId: "appr_drift" });
    });
});

describe("after the signature left", () => {
    it("a retry that dies is uncertain, never 'nothing spent': the row keeps what reconciling needs and the signer hears it unknown", async () => {
        const signer = signerOf(signerStatus());
        let kicked = 0;
        const { deps, frames, ledger, audited } = fake(
            { signer, sign: async () => SIGNED_WITH_ID, reconcile: () => void (kicked += 1) },
            { retryThrows: true },
        );
        const pending = gatedPaidFetch(deps, asked());
        await answerCard(frames, true);
        const answer = await pending;
        expect(answer.status).toBe(502);
        const said = JSON.parse(answer.body) as { error: { type: string; message: string } };
        expect(said.error.type).toBe("payment_uncertain");
        expect(said.error.message).toContain("The payment of $0.10 to api.example.com may have gone through: the endpoint stopped answering after the payment was sent (socket hang up)");
        expect(ledger.rows.at(-1)).toMatchObject({
            outcome: "uncertain",
            paymentId: "pay_1",
            from: ADDRESS,
            nonce: expect.stringMatching(/^0x[0-9a-f]{64}$/),
            validBefore: expect.stringMatching(/^\d+$/),
            conversationId: "conv-1",
        });
        expect(signer.reported).toEqual([{ paymentId: "pay_1", seen: "unknown" }]);
        expect(kicked).toBe(1);
        expect(frames.at(-1)).toMatchObject({ kind: "payment_receipt", outcome: "uncertain" });
        expect(audited.map((event) => event.action)).toEqual(["wallet.payment.signed", "wallet.payment.uncertain"]);
        expect(audited[1]).toMatchObject({ outcome: "failed", details: { paymentId: "pay_1", amountUsd: "0.10" } });
    });

    it("an uncertain payment counts against the day's cap until reconciled", async () => {
        const ledger = memoryLedger([
            { id: "u", at: Date.now(), url: "https://x", host: "x", payTo: PAY_TO, network: "eip155:8453", amountUsd: "4.95", outcome: "uncertain" },
        ]);
        const { deps, signed } = fake({ ledger });
        const answer = await gatedPaidFetch(deps, asked());
        expect(JSON.parse(answer.body)).toMatchObject({ error: { type: "over_daily_cap" } });
        expect(signed).toEqual([]);
    });

    it("records signed and paid on the audit trail, with the amount, host, recipient and the signer's id", async () => {
        const { deps, audited } = fake({ guardrails: allowUpTo("1.00"), sign: async () => SIGNED_WITH_ID });
        expect((await gatedPaidFetch(deps, asked())).status).toBe(200);
        expect(audited).toEqual([
            {
                actor: { kind: "agent", conversationId: "conv-1" },
                action: "wallet.payment.signed",
                target: "api.example.com",
                details: { network: "eip155:8453", amountUsd: "0.10", payTo: PAY_TO, paymentId: "pay_1", approval: "unasked" },
            },
            {
                actor: { kind: "agent", conversationId: "conv-1" },
                action: "wallet.payment.paid",
                target: "api.example.com",
                details: { network: "eip155:8453", amountUsd: "0.10", payTo: PAY_TO, paymentId: "pay_1", transaction: "0xdeadbeef" },
            },
        ]);
    });
});

// (2026-12-21) The wallet is a capability a conversation's reach may withhold (secrets/credential-reach.ts): a
// conversation whose people may not spend it is refused before anything is fetched.
it("refuses a conversation whose reach withholds the wallet, before the endpoint is even asked", async () => {
    const asks: (string | undefined)[] = [];
    const { deps, paidHeaders, signed, frames, audited } = fake({
        guardrails: allowUpTo("1.00"),
        withheld: async (conversationId) => {
            asks.push(conversationId);
            return '"wallet" is not available in this conversation: rin@example.com was not given it.';
        },
    });
    const answer = await gatedPaidFetch(deps, asked());
    expect(answer.status).toBe(403);
    expect(JSON.parse(answer.body)).toEqual({
        error: { type: "out_of_reach", message: '"wallet" is not available in this conversation: rin@example.com was not given it. Nothing was spent.' },
    });
    expect(asks).toEqual(["conv-1"]);
    expect(paidHeaders).toEqual([]);
    expect(signed).toEqual([]);
    expect(frames).toEqual([]);
    expect(audited).toEqual([expect.objectContaining({ action: "wallet.payment.refused", outcome: "refused", details: { network: "eip155:8453", reason: "out_of_reach" } })]);
});

// (2026-12-21) The guardrails' `paymentConversationCapUsd`: what one conversation spends in a UTC day, paid or in flight.
describe("the per-conversation cap", () => {
    const rowsFor = (conversationId: string, amountUsd: string, outcome: PaymentRow["outcome"]): PaymentRow => ({
        id: `${conversationId}-${amountUsd}-${outcome}`,
        at: Date.now(),
        url: "https://x",
        host: "x",
        payTo: PAY_TO,
        network: "eip155:8453",
        amountUsd,
        outcome,
        conversationId,
    });

    it("refuses once this conversation's paid, pending and uncertain payments today would pass it; other conversations' do not count", async () => {
        const ledger = memoryLedger([rowsFor("conv-1", "0.20", "paid"), rowsFor("conv-1", "0.10", "pending"), rowsFor("conv-1", "0.15", "uncertain"), rowsFor("conv-1", "1.00", "failed")]);
        const { deps, signed } = fake({ ledger, guardrails: guardrailsAt({ paymentCapUsd: "1.00", paymentConversationCapUsd: "0.50" }) });
        const answer = await gatedPaidFetch(deps, asked());
        expect(answer.status).toBe(403);
        expect(JSON.parse(answer.body)).toMatchObject({
            error: { type: "over_conversation_cap", message: expect.stringContaining("already spent or has in flight $0.45 of the $0.50 one conversation may spend in a day") },
        });
        expect(signed).toEqual([]);
        expect(ledger.rows.at(-1)).toMatchObject({ outcome: "refused", conversationId: "conv-1" });

        const other = memoryLedger([rowsFor("conv-2", "0.45", "paid")]);
        const elsewhere = fake({ ledger: other, guardrails: guardrailsAt({ paymentCapUsd: "1.00", paymentConversationCapUsd: "0.50" }) });
        expect((await gatedPaidFetch(elsewhere.deps, asked())).status).toBe(200);
    });
});

describe("on Solana (2026-12-21)", () => {
    const DEVNET = SOLANA_USDC_NETWORKS[1]!;
    const keyPair = () => {
        // allow(crypto-primitives): a Solana account is an Ed25519 key, which the fake platform signer holds
        const { publicKey, privateKey } = generateKeyPairSync("ed25519");
        const { x = "" } = publicKey.export({ format: "jwk" });
        return { address: base58Encode(Buffer.from(x, "base64url")), key: privateKey };
    };
    const OWNER = keyPair();
    const SPONSOR = keyPair().address;
    const MERCHANT = keyPair().address;
    const LATEST = base58Encode(Uint8Array.from({ length: 32 }, (_, index) => 100 + index));
    const SELLERS = base58Encode(Uint8Array.from({ length: 32 }, (_, index) => 200 - index));
    const LANDED = base58Encode(Uint8Array.from({ length: 64 }, (_, index) => index + 1));

    const solanaChallenge = (extra: Record<string, unknown> = { feePayer: SPONSOR }, over: Record<string, unknown> = {}): string =>
        base64({
            x402Version: 2,
            resource: { url: "https://api.example.com/premium" },
            accepts: [{ scheme: "exact", network: DEVNET.network, amount: "100000", asset: DEVNET.asset, payTo: MERCHANT, maxTimeoutSeconds: 60, extra, ...over }],
        });

    // The platform's half, as wallet-svm.ts does it: read the transaction back, check it is the payment stated, sign
    // it in this wallet's slot. `tamper` stands for a platform answering with other bytes than it was sent.
    const platform = (tamper?: (transaction: SvmTransaction) => Uint8Array) => {
        const requests: WalletSignSvmBody[] = [];
        const signSvm = async (request: WalletSignSvmBody) => {
            requests.push(request);
            const transaction = decodeSvmBase64(request.transaction);
            const check = checkSvmPayment(transaction, { owner: OWNER.address, payTo: request.payTo, mint: DEVNET.asset, decimals: DEVNET.decimals, amount: 100_000n });
            if (!check.ok) {
                return { status: 403, contentType: "application/json", body: JSON.stringify({ error: check.reason }) };
            }
            const messageBytes = tamper?.(transaction) ?? transaction.messageBytes;
            // allow(crypto-primitives): the fake signer's Ed25519 signature, made in the owner's slot as CDP makes it
            const signature = new Uint8Array(signEd25519(null, messageBytes, OWNER.key));
            const signed = toBase64(encodeSvmTransaction([new Uint8Array(64), signature], messageBytes));
            return { status: 200, contentType: "application/json", body: JSON.stringify({ transaction: signed, paymentId: "pay_s" }) };
        };
        return { requests, signSvm };
    };

    const chain = { latestBlockhash: async () => ({ blockhash: LATEST, lastValidBlockHeight: 5150n }), landingHeight: async () => 5300n };

    // `signs: false` is a daemon whose platform link has no Solana signer.
    const solanaFake = (over: Partial<PaymentGateDeps> = {}, endpoint: Parameters<typeof fake>[1] = {}, signs = true) => {
        const signer = signerOf({ kind: "old" });
        const fakePlatform = platform();
        const made = fake(
            {
                guardrails: allowUpTo("1.00"),
                wallet: async () => wallet({ network: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", address: OWNER.address }),
                signer,
                ...opt("signSvm", signs ? fakePlatform.signSvm : undefined),
                svmChain: chain,
                ...over,
            },
            { challenge: solanaChallenge(), settlement: { success: true, transaction: LANDED, network: DEVNET.network }, ...endpoint },
        );
        return { ...made, signer, platform: fakePlatform };
    };

    const PaymentPayloadSchema = z.object({ x402Version: z.literal(2), accepted: z.record(z.string(), z.unknown()), payload: z.object({ transaction: z.string() }) });
    const sentPayment = (header: string | null | undefined) => PaymentPayloadSchema.parse(JSON.parse(Buffer.from(header ?? "", "base64").toString("utf8")));

    it("builds the scheme's transaction, has the platform sign it, and relays it to the endpoint", async () => {
        const { deps, ledger, paidHeaders, signer, platform: signing, signed } = solanaFake();
        const answer = await gatedPaidFetch(deps, asked());
        expect(answer.status).toBe(200);
        expect(answer.paidUsd).toBe("0.10");
        expect(answer.transaction).toBe(LANDED);
        // The EVM signer is never asked, the Solana one once, with what the owner's approval binds to.
        expect(signed).toEqual([]);
        expect(signing.requests).toEqual([
            { network: DEVNET.network, transaction: expect.any(String), payTo: MERCHANT, amountUsd: "0.10", host: "api.example.com", conversationId: "conv-1" },
        ]);
        // What reached the endpoint is the platform's transaction, under the requirement echoed verbatim.
        const sent = sentPayment(paidHeaders[1]);
        expect(sent.accepted).toMatchObject({ network: DEVNET.network, payTo: MERCHANT, extra: { feePayer: SPONSOR } });
        const transaction = decodeSvmBase64(sent.payload.transaction);
        expect(transaction.message.accounts[0]).toBe(SPONSOR);
        expect(transaction.message.blockhash).toBe(LATEST);
        // No memo from the seller: the reference client's 16 random bytes, hex.
        const memo = transaction.message.instructions[3]!;
        expect(transaction.message.accounts[memo.programIdIndex]).toBe(MEMO_PROGRAM);
        expect(new TextDecoder().decode(memo.data)).toMatch(/^[0-9a-f]{32}$/);
        // It is the message the platform was sent and checked, signed. The row is named by that message's hash and
        // lapses with the blockhash; the platform hears what became of it.
        const unsigned = decodeSvmBase64(signing.requests[0]!.transaction);
        expect(transaction.messageBytes).toEqual(unsigned.messageBytes);
        const check = checkSvmPayment(unsigned, { owner: OWNER.address, payTo: MERCHANT, mint: DEVNET.asset, decimals: 6, amount: 100_000n });
        expect(check.ok).toBe(true);
        expect(ledger.rows.at(-1)).toMatchObject({
            outcome: "paid",
            transaction: LANDED,
            paymentId: "pay_s",
            from: OWNER.address,
            nonce: check.ok ? check.facts.messageHash : "",
            lastValidBlockHeight: "5150",
        });
        expect(signer.reported).toEqual([{ paymentId: "pay_s", seen: "settled", transaction: LANDED }]);
    });

    it("takes the seller's memo and blockhash where it offers them, bounded by this side's own height", async () => {
        const { deps, ledger, paidHeaders } = solanaFake({}, { challenge: solanaChallenge({ feePayer: SPONSOR, memo: "order-42", recentBlockhash: SELLERS }) });
        expect((await gatedPaidFetch(deps, asked())).status).toBe(200);
        const transaction = decodeSvmBase64(sentPayment(paidHeaders[1]).payload.transaction);
        expect(transaction.message.blockhash).toBe(SELLERS);
        expect(new TextDecoder().decode(transaction.message.instructions[3]!.data)).toBe("order-42");
        expect(ledger.rows.at(-1)).toMatchObject({ lastValidBlockHeight: "5300" });
    });

    it("never sends on a transaction the platform changed, though it carries this wallet's signature", async () => {
        const changed = platform((transaction) => {
            const bytes = Uint8Array.from(transaction.messageBytes);
            bytes[bytes.length - 1] = (bytes.at(-1)! + 1) % 256;
            return bytes;
        });
        const { deps, ledger, paidHeaders } = solanaFake({ signSvm: changed.signSvm });
        const answer = await gatedPaidFetch(deps, asked());
        expect(answer.status).toBe(502);
        expect(answer.body).toContain("signer_broken");
        expect(paidHeaders).toEqual([null]);
        expect(ledger.rows.at(-1)).toMatchObject({ outcome: "refused" });
    });

    it("refuses before anything is signed where no blockhash can be read, or the platform link signs no Solana", async () => {
        const down = solanaFake({ svmChain: { ...chain, latestBlockhash: async () => { throw new Error("429 Too Many Requests"); } } });
        const unread = await gatedPaidFetch(down.deps, asked());
        expect(unread.status).toBe(502);
        expect(unread.body).toContain("could not be prepared");
        expect(unread.body).toContain("429 Too Many Requests");
        expect(unread.body).toContain("Nothing was spent");
        expect(down.platform.requests).toEqual([]);
        expect(down.ledger.rows.map((row) => row.outcome)).toEqual(["refused"]);
        const old = solanaFake({}, {}, false);
        const unsigned = await gatedPaidFetch(old.deps, asked());
        expect(unsigned.status).toBe(409);
        expect(unsigned.body).toContain("no_solana_signer");
        expect(old.paidHeaders).toEqual([null]);
    });

    it("drops a Solana price that names no fee payer, and tells a Solana wallet facing a Base-only endpoint how to switch", async () => {
        const unnamed = solanaFake({}, { challenge: solanaChallenge({}) });
        const noPayer = await gatedPaidFetch(unnamed.deps, asked());
        expect(noPayer.status).toBe(502);
        expect(noPayer.body).toContain("offers no exact-scheme price");
        const baseOnly = solanaFake({}, { challenge: challengeFor("100000") });
        const answer = await gatedPaidFetch(baseOnly.deps, asked());
        expect(answer.status).toBe(409);
        expect(answer.body).toContain("no_matching_rail");
        expect(answer.body).toContain(`the wallet pays USDC on Solana Devnet (test) (${DEVNET.network}) only`);
        expect(answer.body).toContain("only the owner can switch it, on the wallet's card");
        expect(baseOnly.platform.requests).toEqual([]);
    });

    // (2026-12-21) MPP's `solana` method in pull mode, and `usdc`'s Solana profile, ask for the very transaction the
    // x402 SVM scheme does when the endpoint pays the fee: built, read back and signed the same, sent as a credential.
    it("pays an MPP `solana` or `usdc` charge the endpoint sponsors with the same transaction, in a `transaction` credential", async () => {
        const NOW = Date.parse("2026-12-21T12:00:00Z");
        const details = { network: "devnet", decimals: 6, tokenProgram: TOKEN_PROGRAM, feePayer: true, feePayerKey: SPONSOR };
        const requests = {
            solana: { amount: "100000", currency: DEVNET.asset, recipient: MERCHANT, externalId: "order-7", methodDetails: details },
            usdc: { amount: "100000", currency: DEVNET.asset, recipient: MERCHANT, externalId: "order-7", methodDetails: { type: "solana", solana: details } },
        };
        for (const [method, request] of Object.entries(requests)) {
            const endpoint = mppEndpoint(() => paymentChallenge(method, `ch_${method}`, request, "2026-12-21T12:05:00Z"), {
                receipt: { status: "success", method, reference: LANDED, timestamp: "2026-12-21T12:00:03Z" },
            });
            const { deps, ledger, platform: signing, audited } = solanaFake({ fetchFn: endpoint.fetchFn, now: () => NOW });
            const answer = await gatedPaidFetch(deps, asked());
            expect(answer.status).toBe(200);
            expect(answer.transaction).toBe(LANDED);
            expect(signing.requests).toEqual([
                { network: DEVNET.network, transaction: expect.any(String), payTo: MERCHANT, amountUsd: "0.10", host: "api.example.com", conversationId: "conv-1" },
            ]);
            const credential = credentialOf(endpoint.sent[1]?.authorization);
            expect(credential.challenge).toMatchObject({ id: `ch_${method}`, method, intent: "charge" });
            expect(credential.source).toBe(`did:pkh:${DEVNET.network}:${OWNER.address}`);
            expect(credential.payload["type"]).toBe("transaction");
            const transaction = decodeSvmBase64(z.string().parse(credential.payload["transaction"]));
            expect(transaction.message.accounts[0]).toBe(SPONSOR);
            // The merchant's order reference is the memo, as the method asks.
            expect(new TextDecoder().decode(transaction.message.instructions[3]!.data)).toBe("order-7");
            expect(transaction.messageBytes).toEqual(decodeSvmBase64(signing.requests[0]!.transaction).messageBytes);
            expect(ledger.rows.at(-1)).toMatchObject({ outcome: "paid", transaction: LANDED, paymentId: "pay_s", from: OWNER.address });
            expect(audited[0]).toMatchObject({ action: "wallet.payment.signed", details: { protocol: `mpp/${method}` } });
        }
    });

    it("refuses an MPP Solana charge that leaves the fee to this wallet, before anything is built", async () => {
        const request = { amount: "100000", currency: DEVNET.asset, recipient: MERCHANT, methodDetails: { network: "devnet", decimals: 6 } };
        const endpoint = mppEndpoint(() => paymentChallenge("solana", "ch_fee", request, "2026-12-21T12:05:00Z"));
        const { deps, platform: signing } = solanaFake({ fetchFn: endpoint.fetchFn, now: () => Date.parse("2026-12-21T12:00:00Z") });
        const answer = await gatedPaidFetch(deps, asked());
        expect(answer.status).toBe(502);
        expect(answer.body).toContain("unsupported_protocol");
        expect(answer.body).toContain("solana/charge: it leaves Solana's network fee to the payer");
        expect(signing.requests).toEqual([]);
        expect(endpoint.sent).toHaveLength(1);
    });
});

// (2026-12-21) MPP (https://paymentauth.org): the same gate, card, caps and signer, answering a `Payment` challenge.
describe("over MPP", () => {
    const NOW = Date.parse("2026-12-21T12:00:00Z");
    const atS = (iso: string): string => String(Date.parse(iso) / 1000);
    const usdcRequest = (over: Record<string, unknown> = {}) => ({
        amount: "100000",
        currency: USDC_BASE,
        recipient: PAY_TO,
        description: "Premium market data",
        methodDetails: { type: "evm", evm: { chainId: 8453, decimals: 6, credentialTypes: ["authorization"] } },
        ...over,
    });
    const usdcChallenge = (id: string, expires = "2026-12-21T12:05:00Z", more = "", request: unknown = usdcRequest()) => paymentChallenge("usdc", id, request, expires, more);
    const nonceOf = (id: string, request: unknown = usdcRequest()) => usdcEvmNonce({ id, realm: "api.example.com" }, Buffer.from(canonicalJson(request)));
    const HASH = `0x${"3c".repeat(32)}`;
    const RECEIPT = { status: "success", method: "usdc", reference: HASH, timestamp: "2026-12-21T12:00:04Z" };

    it("pays a `usdc` charge on Base after the click: the challenge-bound authorization the platform signs, in a Payment credential, receipted", async () => {
        const endpoint = mppEndpoint(() => usdcChallenge("ch_1"), { receipt: RECEIPT });
        const { deps, frames, signed, ledger, audited } = fake({ fetchFn: endpoint.fetchFn, now: () => NOW });
        const pending = gatedPaidFetch(deps, asked());
        await answerCard(frames, true);
        const answer = await pending;
        expect(answer.status).toBe(200);
        expect(answer.paidUsd).toBe("0.10");
        expect(answer.transaction).toBe(HASH);
        // The card is the one an x402 price raises: the challenge's numbers, never the model's.
        expect(frames[0]).toMatchObject({
            kind: "payment_offer",
            offer: { amountUsd: "0.10", payTo: PAY_TO, network: "eip155:8453", asset: USDC_BASE, description: "Premium market data", host: "api.example.com" },
        });
        const authorization = { from: ADDRESS, to: PAY_TO, value: "100000", validAfter: String(NOW / 1000 - 60), validBefore: atS("2026-12-21T12:05:00Z"), nonce: nonceOf("ch_1") };
        expect(signed).toEqual([
            { network: "eip155:8453", asset: USDC_BASE, domainName: "USD Coin", domainVersion: "2", authorization, amountUsd: "0.10", host: "api.example.com", conversationId: "conv-1" },
        ]);
        expect(endpoint.sent.map((carried) => carried.authorization === null)).toEqual([true, false]);
        expect(credentialOf(endpoint.sent[1]?.authorization)).toEqual({
            challenge: {
                id: "ch_1",
                realm: "api.example.com",
                method: "usdc",
                intent: "charge",
                request: requestParam(usdcRequest()),
                expires: "2026-12-21T12:05:00Z",
            },
            source: `did:pkh:eip155:8453:${ADDRESS}`,
            payload: { type: "authorization", ...authorization, signature: `0x${"ab".repeat(65)}` },
        });
        expect(ledger.rows.at(-1)).toMatchObject({ outcome: "paid", transaction: HASH, nonce: nonceOf("ch_1"), validBefore: atS("2026-12-21T12:05:00Z") });
        expect(frames.at(-1)).toMatchObject({ kind: "payment_receipt", outcome: "paid", transaction: HASH });
        expect(audited.map((event) => event.action)).toEqual(["wallet.payment.signed", "wallet.payment.paid"]);
        expect(audited[0]).toMatchObject({ details: { protocol: "mpp/usdc" } });
    });

    it("answers in Payment-Authorization where the challenge's `header` says, and refuses one asking for any other field", async () => {
        const named = mppEndpoint(() => usdcChallenge("ch_h", undefined, ', header="Payment-Authorization"'), { receipt: RECEIPT });
        const paying = fake({ fetchFn: named.fetchFn, now: () => NOW, guardrails: allowUpTo("1.00") });
        expect((await gatedPaidFetch(paying.deps, asked())).status).toBe(200);
        expect(named.sent[1]).toMatchObject({ authorization: null, paymentAuthorization: expect.stringMatching(/^Payment /) });
        const odd = mppEndpoint(() => usdcChallenge("ch_x", undefined, ', header="X-Pay"'));
        const refusing = fake({ fetchFn: odd.fetchFn, now: () => NOW, guardrails: allowUpTo("1.00") });
        const answer = await gatedPaidFetch(refusing.deps, asked());
        expect(answer.status).toBe(502);
        expect(answer.body).toContain("unsupported_protocol");
        expect(answer.body).toContain("a field the protocol does not allow (X-Pay)");
        expect(refusing.signed).toEqual([]);
        expect(odd.sent).toHaveLength(1);
    });

    it("pays x402 where the same 402 offers it too, sending no MPP credential", async () => {
        const v1Body = JSON.stringify({
            x402Version: 1,
            accepts: [{ scheme: "exact", network: "base", maxAmountRequired: "100000", asset: USDC_BASE, payTo: PAY_TO, resource: "https://api.example.com/premium" }],
        });
        const endpoint = mppEndpoint(() => usdcChallenge("ch_1"), { v1Body });
        const { deps, signed } = fake({ fetchFn: endpoint.fetchFn, now: () => NOW, guardrails: allowUpTo("1.00") });
        expect((await gatedPaidFetch(deps, asked())).status).toBe(200);
        expect(endpoint.sent[1]).toMatchObject({ authorization: null, paymentAuthorization: null, x402: expect.any(String) });
        // x402's own random nonce, not the challenge's.
        expect(signed).toEqual([expect.objectContaining({ authorization: expect.objectContaining({ nonce: expect.not.stringMatching(nonceOf("ch_1")) }) })]);
    });

    it("a credential the endpoint refused after it left is uncertain, with the endpoint's problem, never 'nothing spent'", async () => {
        const problem = JSON.stringify({ type: "https://paymentauth.org/problems/verification-failed", title: "Verification failed", detail: "authorization already used" });
        const endpoint = mppEndpoint(() => usdcChallenge("ch_1"), { status: 402, body: problem });
        const { deps, frames, ledger } = fake({ fetchFn: endpoint.fetchFn, now: () => NOW, guardrails: allowUpTo("1.00") });
        const answer = await gatedPaidFetch(deps, asked());
        expect(answer.status).toBe(502);
        const said = JSON.parse(answer.body) as { error: { type: string; message: string } };
        expect(said.error.type).toBe("payment_uncertain");
        expect(said.error.message).toContain("may have gone through: the endpoint answered 402 to the paid retry (verification-failed: authorization already used)");
        expect(said.error.message).not.toContain("nothing was spent");
        expect(ledger.rows.at(-1)).toMatchObject({ outcome: "uncertain", nonce: nonceOf("ch_1"), from: ADDRESS });
        expect(frames).toEqual([]);
    });

    it("a challenge that expired while the owner was asked is asked again, and the fresh one at the same price is paid", async () => {
        const clock = { ms: NOW };
        const endpoint = mppEndpoint((probe) => (probe === 1 ? usdcChallenge("ch_1", "2026-12-21T12:01:00Z") : usdcChallenge("ch_2", "2026-12-21T12:30:00Z")), {
            receipt: RECEIPT,
        });
        const { deps, frames, signed } = fake({ fetchFn: endpoint.fetchFn, now: () => clock.ms });
        const pending = gatedPaidFetch(deps, asked());
        while (frames.length === 0) {
            await new Promise((resolve) => setTimeout(resolve, 1));
        }
        clock.ms = NOW + 10 * 60_000;
        await answerCard(frames, true);
        expect((await pending).status).toBe(200);
        expect(endpoint.probes()).toBe(2);
        expect(signed).toEqual([expect.objectContaining({ authorization: expect.objectContaining({ nonce: nonceOf("ch_2"), validBefore: String(clock.ms / 1000 + 300) }) })]);
        expect(credentialOf(endpoint.sent[2]?.authorization).challenge["id"]).toBe("ch_2");
    });

    it("refuses unsigned where the fresh challenge no longer asks the price the owner approved", async () => {
        const clock = { ms: NOW };
        const dearer = usdcRequest({ amount: "200000" });
        const endpoint = mppEndpoint((probe) => (probe === 1 ? usdcChallenge("ch_1", "2026-12-21T12:01:00Z") : usdcChallenge("ch_2", "2026-12-21T12:30:00Z", "", dearer)));
        const { deps, frames, signed, ledger } = fake({ fetchFn: endpoint.fetchFn, now: () => clock.ms });
        const pending = gatedPaidFetch(deps, asked());
        while (frames.length === 0) {
            await new Promise((resolve) => setTimeout(resolve, 1));
        }
        clock.ms = NOW + 10 * 60_000;
        await answerCard(frames, true);
        const answer = await pending;
        expect(answer.status).toBe(409);
        expect(answer.body).toContain("challenge_expired");
        expect(answer.body).toContain("nothing was spent");
        expect(signed).toEqual([]);
        expect(endpoint.sent.every((carried) => carried.authorization === null)).toBe(true);
        expect(ledger.rows.at(-1)).toMatchObject({ outcome: "refused" });
        expect(frames.at(-1)).toMatchObject({ kind: "payment_receipt", outcome: "failed" });
    });

    it("refuses an endpoint whose every MPP method this wallet cannot pay, naming each, and signs nothing", async () => {
        const offers = [paymentChallenge("evm", "a", usdcRequest(), "2026-12-21T12:05:00Z"), paymentChallenge("stripe", "b", {}, "2026-12-21T12:05:00Z"), paymentChallenge("tempo", "c", {}, "2026-12-21T12:05:00Z")];
        const endpoint = mppEndpoint(() => offers.join(", "));
        const { deps, signed, frames } = fake({ fetchFn: endpoint.fetchFn, now: () => NOW });
        const answer = await gatedPaidFetch(deps, asked());
        expect(answer.status).toBe(502);
        expect(answer.body).toContain("unsupported_protocol");
        for (const named of ["evm/charge: its draft", "stripe/charge: it charges a Stripe Shared Payment Token", "tempo/charge: it settles in TIP-20 tokens", "nothing was spent"]) {
            expect(answer.body).toContain(named);
        }
        expect(signed).toEqual([]);
        expect(frames).toEqual([]);
    });

    it("names a `usdc` charge on another chain as a rail this wallet does not hold, and the methods it cannot pay beside it", async () => {
        const mainnet = usdcRequest({ currency: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", methodDetails: { type: "evm", evm: { chainId: 1, decimals: 6 } } });
        const endpoint = mppEndpoint(() => `${paymentChallenge("usdc", "a", mainnet, "2026-12-21T12:05:00Z")}, ${paymentChallenge("stripe", "b", {}, "2026-12-21T12:05:00Z")}`);
        const { deps, signed } = fake({ fetchFn: endpoint.fetchFn, now: () => NOW });
        const answer = await gatedPaidFetch(deps, asked());
        expect(answer.status).toBe(409);
        expect(answer.body).toContain("no_matching_rail");
        expect(answer.body).toContain("it accepts [eip155:1 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48]");
        expect(answer.body).toContain("Over MPP it also offers what this wallet cannot pay: stripe/charge");
        expect(signed).toEqual([]);
    });
});
