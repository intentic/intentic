import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import type { WalletConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { waitFor } from "@intentic/testing/bun";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { createHeldCards } from "../../guard/held-cards.js";
import { queuedNeedsHarness } from "../../guard/queue/queued-needs.testing.js";
import { guardrailsAt } from "../../guardrails/guardrails.testing.js";
import { opt } from "../../opt.js";
import { type CardGateDeps, type CardRequest, gatedCard } from "./card-gate.js";
import { reconcileCards } from "./card-reconcile.js";
import { createCardSecrets } from "../../secrets/cards/card-secrets.js";
import { CARD_DETAILS, fakePlatform, memoryCardStore, moveCard } from "./cards.testing.js";

// Drives `wallet card` end to end against a fake platform: the owner's yes (with the approval their editor made on the
// platform) is the only way to a card, and the agent is only ever answered names.

const cards = parkedCards(memoryFleet().conversations);
const queued = queuedNeedsHarness({ ownerEmail: "owner@corp.com" });
beforeEach(() => queued.reset());

const WALLET: WalletConfig = { network: "eip155:8453", address: "0x857b06519E91e3A54538791bDbb0E22373e36b66", perPaymentMaxUsd: "1.00", dailyCapUsd: "500.00", requirePasskey: "off" };
const ASKS = guardrailsAt({ useCases: { payments: "ask" } });

const fake = (over: Partial<CardGateDeps> = {}) => {
    const frames: AgentEvent[] = [];
    const audited: AuditEvent[] = [];
    const awaited: { readonly conversationId: string; readonly kind: string }[] = [];
    const platform = fakePlatform();
    const store = memoryCardStore();
    const secrets = createCardSecrets();
    const held = createHeldCards(async () => undefined);
    const deps: CardGateDeps = {
        cards,
        hold: { held, finished: () => new Promise(() => undefined), queue: queued.queue },
        liveRun: (conversationId) => ({ conversationId: conversationId ?? "sole-conv", push: (event) => frames.push(event) }),
        observe: () => {},
        awaiting: (conversationId, kind) => awaited.push({ conversationId, kind }),
        wallet: async () => WALLET,
        guardrails: ASKS,
        payments: async () => [],
        platform,
        store,
        secrets,
        audit: (event) => void audited.push(event),
        warn: () => {},
        settledWithout: async (purchase, status) => store.record(purchase, status),
        linkWaitMs: 200,
        linkPollMs: 5,
        ...over,
    };
    return { deps, frames, audited, awaited, platform, store, secrets };
};

const asked = (over: Partial<CardRequest> = {}): CardRequest => ({
    merchantUrl: "https://shop.example/checkout",
    amount: "23.4",
    currency: "EUR",
    why: "the owner asked for the blue kettle",
    conversationId: "conv-1",
    signal: new AbortController().signal,
    ...over,
});

const offerIn = (frames: AgentEvent[]): Extract<AgentEvent, { kind: "card_offer" }> => {
    const raised = frames.find((frame) => frame.kind === "card_offer");
    if (raised?.kind !== "card_offer") {
        throw new Error("no card_offer frame yet");
    }
    return raised;
};

const answerCard = async (frames: AgentEvent[], approve: boolean, approvalId?: string): Promise<void> => {
    const raised = await waitFor(() => offerIn(frames), { interval: 1 });
    cards.resolve({ kind: "card_offer", requestId: raised.requestId, approve, ...opt("approvalId", approvalId) });
};

it("makes a card only after the owner's yes, and answers the names to type, never a value", async () => {
    const { deps, frames, platform, store, secrets, awaited, audited } = fake();
    const pending = gatedCard(deps, asked());
    await answerCard(frames, true, "appr_1");
    const answer = await pending;
    expect(answer.status).toBe(200);
    // What the owner was shown: the merchant's host, the amount in its currency, the rail, the most the card may take.
    expect(frames[0]).toMatchObject({
        kind: "card_offer",
        offer: { merchantHost: "shop.example", amount: "23.40", amountMinor: 2340, currency: "eur", rail: "issuing", limit: "23.87", why: "the owner asked for the blue kettle" },
    });
    expect(frames.map((frame) => frame.kind)).toEqual(["card_offer", "resolved", "card_receipt"]);
    expect(frames[2]).toMatchObject({ kind: "card_receipt", outcome: "issued" });
    expect(awaited).toEqual([{ conversationId: "conv-1", kind: "card_offer" }]);
    // The platform was asked once, with the owner's approval and the sandbox's own name for the purchase.
    const [row] = store.rows;
    expect(platform.issued).toEqual([{ approvalId: "appr_1", purchaseId: row?.id ?? "",  rail: "issuing", merchantUrl: "https://shop.example/checkout", amountMinor: 2340, currency: "eur", why: "the owner asked for the blue kettle", conversationId: "conv-1" }]);
    expect(row).toMatchObject({ status: "live", last4: "4242", approval: "card", approvalId: "appr_1", cardId: "ic_1" });
    // Names and the last four digits, never the number, the CVC or the full expiry.
    for (const value of [CARD_DETAILS.number, CARD_DETAILS.cvc]) {
        expect(answer.body).not.toContain(value);
    }
    const body = JSON.parse(answer.body);
    expect(body).toMatchObject({ purchase: row?.id, status: "live", merchant: "shop.example", last4: "4242", secrets: { number: `CARD_${row?.id.toUpperCase()}_NUMBER`, cvc: `CARD_${row?.id.toUpperCase()}_CVC` } });
    expect(secrets.values()[body.secrets.number]).toBe(CARD_DETAILS.number);
    expect(audited.map((event) => event.action)).toEqual(["wallet.card.issued"]);
    expect(JSON.stringify(audited)).not.toContain(CARD_DETAILS.number);
});

it("makes nothing when the owner declines, and records the no", async () => {
    const { deps, frames, platform, store } = fake();
    const pending = gatedCard(deps, asked());
    await answerCard(frames, false);
    const answer = await pending;
    expect(answer.status).toBe(403);
    expect(answer.body).toContain("no card was made");
    expect(platform.issued).toEqual([]);
    expect(store.rows).toEqual([expect.objectContaining({ status: "declined", merchantHost: "shop.example" })]);
});

it("makes no card for a yes that carries no approval made on the platform", async () => {
    const { deps, frames, platform } = fake();
    const pending = gatedCard(deps, asked());
    await answerCard(frames, true);
    const answer = await pending;
    expect(answer.status).toBe(428);
    expect(JSON.parse(answer.body)).toMatchObject({ error: { type: "approval_required" } });
    expect(platform.issued).toEqual([]);
});

it("takes a purchase's approval from the owner alone", async () => {
    const { deps, frames, platform } = fake({ ownerEmail: async () => "ada@example.com" });
    const pending = gatedCard(deps, asked());
    const raised = await waitFor(() => offerIn(frames), { interval: 1 });
    const approve = { kind: "card_offer", requestId: raised.requestId, approve: true, approvalId: "appr_x" } as const;
    expect(cards.resolve(approve, { email: "eve@example.com", tier: "maintainer" })).toEqual({ refused: "Only the owner (ada@example.com) can approve a card purchase from this sandbox." });
    expect(platform.issued).toEqual([]);
    expect(cards.resolve(approve, { email: "Ada@example.com", tier: "owner" })).toBe("settled");
    expect((await pending).status).toBe(200);
});

describe("refuses before asking anyone", () => {
    const refusals: readonly [string, Partial<CardRequest>, (platform: ReturnType<typeof fakePlatform>) => void, number, string][] = [
        ["a merchant over plain http", { merchantUrl: "http://shop.example/" }, () => {}, 400, "invalid_merchant"],
        ["a merchant named by IP", { merchantUrl: "https://10.0.0.1/" }, () => {}, 400, "invalid_merchant"],
        ["an amount it would have to round", { amount: "23.405" }, () => {}, 400, "invalid_amount"],
        ["a currency that is not one", { currency: "euro" }, () => {}, 400, "invalid_currency"],
        ["an unknown rail", { rail: "paypal" }, () => {}, 400, "invalid_rail"],
        ["Issuing in another currency than its cards'", { currency: "usd", rail: "issuing" }, () => {}, 409, "wrong_currency"],
        ["Link not connected", { rail: "link" }, (platform) => void (platform.rails = { ...platform.rails, link: { available: true, ready: false } }), 409, "rail_not_ready"],
        ["no cardholder", {}, (platform) => void (platform.rails = { ...platform.rails, issuing: { available: true, ready: false, currency: "eur" }, link: { available: false, ready: false } }), 409, "rail_not_ready"],
        ["a platform that does not make cards", {}, (platform) => void (platform.cardsOff = true), 404, "cards_unavailable"],
        ["a platform that does not answer", {}, (platform) => void (platform.unreachable = true), 502, "platform_unreached"],
    ];
    for (const [named, request, setUp, status, type] of refusals) {
        it(`${named}`, async () => {
            const { deps, frames, platform } = fake();
            setUp(platform);
            const answer = await gatedCard(deps, asked(request));
            expect(answer.status).toBe(status);
            expect(JSON.parse(answer.body)).toMatchObject({ error: { type } });
            expect(answer.body).toContain("No card was made");
            expect(frames).toEqual([]);
            expect(platform.issued).toEqual([]);
        });
    }

    it("no wallet connected", async () => {
        const { deps, frames } = fake({ wallet: async () => undefined });
        const answer = await gatedCard(deps, asked());
        expect(JSON.parse(answer.body)).toMatchObject({ error: { type: "no_wallet" } });
        expect(frames).toEqual([]);
    });

    it("a conversation whose reach withholds the wallet, a denied merchant, the owner's never", async () => {
        const reach = fake({ withheld: async () => "This conversation acts for someone who may not spend the wallet." });
        expect(JSON.parse((await gatedCard(reach.deps, asked())).body)).toMatchObject({ error: { type: "out_of_reach" } });
        expect(reach.store.rows).toEqual([expect.objectContaining({ status: "refused", reason: "out_of_reach" })]);
        const denied = fake({ wallet: async () => ({ ...WALLET, deny: "shop.example" }) });
        expect(JSON.parse((await gatedCard(denied.deps, asked({ merchantUrl: "https://pay.shop.example/x" }))).body)).toMatchObject({ error: { type: "denied_host" } });
        const never = fake({ guardrails: guardrailsAt({ useCases: { payments: "never" } }) });
        expect(JSON.parse((await gatedCard(never.deps, asked())).body)).toMatchObject({ error: { type: "refused_by_guardrails" } });
        for (const { frames, platform } of [reach, denied, never]) {
            expect(frames).toEqual([]);
            expect(platform.issued).toEqual([]);
        }
    });

    it("a dollar purchase over the wallet's daily cap, counting today's x402 payments; another currency is not counted", async () => {
        const { deps, frames } = fake({
            wallet: async () => ({ ...WALLET, dailyCapUsd: "30.00" }),
            payments: async () => [{ id: "p1", at: Date.now(), url: "https://api.example.com", host: "api.example.com", payTo: "0x1", network: "eip155:8453", amountUsd: "10.00", outcome: "paid" }],
        });
        const answer = await gatedCard(deps, asked({ currency: "usd", amount: "25.00", rail: "link" }));
        expect(JSON.parse(answer.body)).toMatchObject({ error: { type: "over_cap" } });
        expect(answer.body).toContain("$10.00 of the wallet's $30.00 daily cap");
        expect(frames).toEqual([]);
        const euros = gatedCard(deps, asked({ amount: "250.00" }));
        await answerCard(frames, false);
        expect((await euros).status).toBe(403);
    });
});

it("a purchase the guardrails queue waits on a need only the owner answers, and their yes makes the card once", async () => {
    const { deps, frames, platform } = fake({ guardrails: guardrailsAt({ useCases: { payments: "queue" } }) });
    const first = await gatedCard(deps, asked());
    expect(first.status).toBe(409);
    expect(JSON.parse(first.body)).toMatchObject({ error: { type: "queued_for_owner" } });
    expect(frames).toEqual([]);
    const [need] = await queued.all();
    expect(need).toMatchObject({
        title: "A card for 23.40 EUR at shop.example?",
        subject: { kind: "queued", call: { gate: "card", rail: "issuing", merchantHost: "shop.example", amount: "23.40", amountMinor: 2340, currency: "eur", limit: "23.87" }, useCase: "payments" },
    });
    await expect(queued.approve(need?.id ?? "", { email: "eve@corp.com", maintainer: true })).rejects.toThrow("Only the owner (owner@corp.com)");
    await queued.approve(need?.id ?? "", undefined, "appr_need");
    expect(queued.woken[0]?.prompt).toContain("a one-purchase card for 23.40 EUR at shop.example");
    const made = await gatedCard(deps, asked());
    expect(made.status).toBe(200);
    expect(platform.issued).toEqual([expect.objectContaining({ approvalId: "appr_need" })]);
    // Its yes is spent: the same purchase again waits on a new need.
    expect((await gatedCard(deps, asked())).status).toBe(409);
    expect(platform.issued).toHaveLength(1);
});

it("an issue call that goes unanswered is uncertain: never asked again, and reconciled from the platform's record", async () => {
    const { deps, frames, platform, store, secrets, audited } = fake();
    platform.issueWith = { kind: "unreached" };
    const pending = gatedCard(deps, asked());
    await answerCard(frames, true, "appr_1");
    const answer = await pending;
    expect(answer.status).toBe(502);
    expect(JSON.parse(answer.body)).toMatchObject({ error: { type: "uncertain" } });
    expect(answer.body).toContain("Do not run the command again");
    expect(store.rows[0]).toMatchObject({ status: "uncertain" });
    expect(audited.map((event) => event.action)).toEqual(["wallet.card.uncertain"]);
    // The platform did make it; reconciling finds it by the purchase's id and takes its details, without a second issue.
    expect(await reconcileCards(deps)).toEqual({ closed: 0, open: 1 });
    expect(platform.issued).toHaveLength(1);
    expect(platform.asked).toContainEqual({ route: "cards", ids: [store.rows[0]?.id ?? ""] });
    expect(store.rows[0]).toMatchObject({ status: "live", cardId: "ic_1" });
    expect(secrets.holds(store.rows[0]?.id ?? "")).toBe(true);
});

it("the platform's refusal makes no card and says why", async () => {
    const { deps, frames, platform, store } = fake();
    platform.issueWith = { kind: "refused", status: 428, message: "approval_required: the approval was for another amount" };
    const pending = gatedCard(deps, asked());
    await answerCard(frames, true, "appr_1");
    const answer = await pending;
    expect(answer.status).toBe(428);
    expect(answer.body).toContain("approval_required: the approval was for another amount No card was made.");
    expect(store.rows[0]).toMatchObject({ status: "failed" });
    expect(frames.at(-1)).toMatchObject({ kind: "card_receipt", outcome: "failed" });
});

describe("a Link card", () => {
    it("waits for the owner's yes in Link, then answers its names", async () => {
        const { deps, frames, platform, store } = fake();
        platform.issueWith = { kind: "card", status: "pending" };
        const pending = gatedCard(deps, asked({ rail: "link" }));
        await answerCard(frames, true, "appr_1");
        await waitFor(() => expect(platform.made.size).toBeGreaterThan(0), { interval: 1 });
        moveCard(platform, "ic_1", "live");
        const answer = await pending;
        expect(answer.status).toBe(200);
        expect(store.rows[0]).toMatchObject({ status: "live", rail: "link" });
        expect(answer.body).not.toContain(CARD_DETAILS.number);
    });

    it("left waiting answers where it stands, with Link's approval link, and reconciling takes it once approved", async () => {
        const { deps, frames, platform, store, secrets } = fake({ linkWaitMs: 20 });
        platform.issueWith = { kind: "card", status: "pending" };
        const pending = gatedCard(deps, asked({ rail: "link" }));
        await answerCard(frames, true, "appr_1");
        const answer = await pending;
        expect(answer.status).toBe(202);
        expect(JSON.parse(answer.body)).toMatchObject({ status: "pending", approvalUrl: "https://app.link.com/approve/lsrq_1" });
        moveCard(platform, "ic_1", "live");
        await reconcileCards(deps);
        expect(store.rows[0]).toMatchObject({ status: "live" });
        expect(secrets.holds(store.rows[0]?.id ?? "")).toBe(true);
    });

    it("the owner's no in Link is a failed card with nothing to type", async () => {
        const { deps, frames, platform, store } = fake();
        platform.issueWith = { kind: "card", status: "pending" };
        const pending = gatedCard(deps, asked({ rail: "link" }));
        await answerCard(frames, true, "appr_1");
        await waitFor(() => expect(platform.made.size).toBeGreaterThan(0), { interval: 1 });
        moveCard(platform, "ic_1", "failed", { reason: "denied in Link" });
        const answer = await pending;
        expect(answer.status).toBe(409);
        expect(answer.body).toContain("could not be made (denied in Link)");
        expect(store.rows[0]).toMatchObject({ status: "failed" });
    });
});
