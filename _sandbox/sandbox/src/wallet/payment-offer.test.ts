import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { type WalletConfig, WalletConfigSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { gatedPaidFetch, type PaidFetchRequest, type PaymentGateDeps } from "./payment-offer.js";
import type { PaymentRow, WalletLedgerStore } from "./wallet-ledger.js";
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
    ...over,
});

// An in-memory ledger with the real store's semantics: open/settle/record and the same spent-today rule (paid plus
// in-flight).
const memoryLedger = (seed: readonly PaymentRow[] = []): WalletLedgerStore & { readonly rows: PaymentRow[] } => {
    const rows: PaymentRow[] = [...seed];
    let next = 0;
    return {
        rows,
        open: async (payment) => {
            const id = `row-${(next += 1)}`;
            rows.push({ id, at: Date.now(), outcome: "pending", ...payment, ...(payment.why !== undefined ? { why: payment.why } : {}) });
            return id;
        },
        settle: async (id, outcome, transaction) => {
            const index = rows.findIndex((row) => row.id === id);
            if (index >= 0) {
                rows[index] = { ...rows[index]!, outcome, ...(transaction !== undefined ? { transaction } : {}) };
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
}

const fake = (
    over: Partial<PaymentGateDeps> = {},
    endpoint?: { readonly challenge?: string; readonly retryStatus?: number; readonly settlement?: unknown },
): Fake => {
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
        ...over,
    };
    const endTurn = (): void => {
        turn.resolve();
        turn = Promise.withResolvers<void>();
    };
    return { deps, frames, signed, ledger, paidHeaders, awaited, endTurn, held, woken };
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

const answerCard = async (frames: AgentEvent[], approve: boolean): Promise<void> => {
    while (frames.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 1));
    }
    const raised = frames[0]!;
    if (raised.kind !== "payment_offer") {
        throw new Error(`expected a payment_offer frame, got ${raised.kind}`);
    }
    cards.resolve({ kind: "payment_offer", requestId: raised.requestId, approve });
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
        offer: { amountUsd: "0.10", payTo: PAY_TO, network: "eip155:8453", dailyCapUsd: "5.00", why: "the free tier has no intraday data" },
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

it("a skip signs nothing and tells the agent to continue without it", async () => {
    const { deps, frames, signed, ledger } = fake();
    const pending = gatedPaidFetch(deps, asked());
    await answerCard(frames, false);
    const answer = await pending;
    expect(answer.status).toBe(403);
    expect(signed).toEqual([]);
    expect(answer.body).toContain("nothing was spent");
    expect(ledger.rows.at(-1)).toMatchObject({ outcome: "declined" });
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
                "This payment cannot be checked against the daily cap, so nothing was spent: the wallet ledger could not be read (the file is not valid JSON), so today's spending is unknown. Tell the owner.",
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

it("reports a settlement failure as spending nothing, and settles the ledger row failed", async () => {
    const { deps, frames, ledger } = fake({}, { retryStatus: 402, settlement: { success: false, errorReason: "insufficient_funds" } });
    const pending = gatedPaidFetch(deps, asked());
    await answerCard(frames, true);
    const answer = await pending;
    expect(answer.status).toBe(502);
    expect(answer.body).toContain("insufficient_funds");
    expect(answer.body).toContain("nothing was spent");
    expect(ledger.rows.at(-1)).toMatchObject({ outcome: "failed" });
    expect(frames.at(-1)).toMatchObject({ kind: "payment_receipt", outcome: "failed" });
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
