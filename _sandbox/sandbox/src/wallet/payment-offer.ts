import { errorMessage } from "@intentic/base/errors";
import { hostCovers, normalizeHost, normalizeHostPattern } from "@intentic/sandbox-contract/policy/secret-hosts";
import type { PaymentOffer } from "@intentic/sandbox-contract/events/requests";
import type { WalletConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { atomicToUsd, usdToAtomic, type WalletUsdc, walletUsdcOf } from "@intentic/sandbox-contract/x402";
import { stricter } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import type { QueuedCall as ShownCall } from "@intentic/sandbox-contract/schemas/needs";
import { type CardDeps, cardRun, type LiveCard, raiseRequest, type SettledCard, whyOf } from "../guard/card-offers.js";
import { type HeldAnswer, type HoldDeps, createHeldAsks } from "../guard/held-asks.js";
import { wakeWords } from "../guard/held-cards.js";
import { createQueuedAsks, type QueuedCall } from "../guard/queue/queued-asks.js";
import { callWords } from "../guard/queue/queued-words.js";
import type { GuardrailsService } from "../guardrails/guardrails-service.js";
import { guardrailSourceWords } from "../guardrails/guardrail-gates.js";
import { refusalAnswer } from "../http/cli-answer.js";
import { opt } from "../opt.js";
import type { SignerView } from "./wallet-signer.js";
import { type OpenedPayment, type PaymentRow, spentTodayAtomic } from "./wallet-ledger.js";
import {
    type Approved,
    factsOf,
    isApproved,
    type PaidAnswer,
    type PaidFetchRequest,
    pay,
    type PayDeps,
    type PaymentDecision,
    type Priced,
    requestInitOf,
    told,
} from "./wallet-pay.js";
import { parseChallenge, type PaymentQuote } from "./x402.js";

// Unpaid probe, parse the 402 challenge, check policy, raise an offer card whose numbers are the challenge's and the
// ledger's, never the model's (except `why`); only a click or the owner's guardrail releases a signature.
// The guardrail is `payments` (docs/architecture/guardrails.md): allow pays up to the owner's cap unasked and queues
// one above it; queue queues every payment; ask raises the card and waits; never refuses. A queued payment answers at
// once and waits for the owner as a need (guard/queue/queued-asks.ts): nothing is paid, and the owner's yes wakes the
// conversation to make the same request again, which pays once at the price they saw. (2026-12-02) The wallet card's
// `autoApproveUnderUsd` is no longer read: the guardrails' cap replaced it.
// Raised outside the turn generator (the CLI call is HTTP while the turn sits in Bash): frames go to the live run's
// log, and the card is never journalled. It waits for the owner however long that takes (guard/held-asks.ts): a CLI
// whose connection goes leaves it up, held for the turn's close, and a yes given after that wakes the conversation to
// make the same request again, which pays once at the price the owner saw.
// An approval releases one EIP-3009 authorization, signed by the platform and settled by whoever holds it.
//
// (2026-12-21) THE PLATFORM DECIDES TOO, AND A SIGNATURE THAT LEFT IS NEVER "NOTHING SPENT".
// - The wallet card is agent-writable, so what pays unasked is also bounded by the signer's own numbers (ingress
//   `walletStatus`, wallet-signer.ts): its "pay without asking" ceiling and its host lists. Above that ceiling the signer
//   wants the owner's approval made on the platform (`approvalId`, carried by the card's yes or the queued need's yes),
//   and answers 428 without one. A 428 to a payment the daemon thought it could make unasked means the platform's policy
//   moved: it is held for the owner as one above the cap is.
// - Before 2026-12-21 a paid retry that failed or never answered said "nothing was spent". An endpoint holding the
//   authorization can settle it and still answer 500, so after the signature leaves the outcome is `uncertain`: it counts
//   against the caps until the platform or the chain says what became of it (wallet-reconcile.ts), and the agent is told
//   it may have gone through.
// - A conversation whose people may not spend the wallet (its reach, secrets/credential-reach.ts) is refused here, and
//   the guardrails' `paymentConversationCapUsd` bounds what one conversation spends in a day.
// - Every outcome is a record on the audit trail (wallet-audit.ts).

// The unpaid probe's budget: long enough for a slow challenge, short enough not to hold the CLI hostage.
const PROBE_TIMEOUT_MS = 60_000;
// The paying half (the row, the signature, the retry) is wallet-pay.ts.
export interface PaymentGateDeps extends CardDeps, PayDeps {
    // The wallet capability's live config, read fresh per call so a policy edit applies to the next payment.
    readonly wallet: () => Promise<WalletConfig | undefined>;
    // Whether the turn has read outside content (guard/turn-taint.ts); the one non-policy input to paying unasked.
    readonly tainted: (conversationId: string) => boolean;
    // The owner's guardrails: `payments`, its cap, and the per-conversation cap.
    readonly guardrails: Pick<GuardrailsService, "rule" | "read">;
    readonly hold: HoldDeps;
    // The bound owner, the one person whose click releases a payment: the wallet that pays is theirs. Undefined on a
    // daemon nobody signs in to, where the one person at it answers.
    readonly ownerEmail?: () => Promise<string | undefined>;
    // Why this conversation may not spend the wallet, where its reach withholds it; undefined where it may.
    readonly withheld?: (conversationId: string | undefined) => Promise<string | undefined>;
}

// An allow or deny list as the owner typed it, one entry per line or comma, each read the way a secret's host list
// reads a pasted entry (normalizeHostPattern): `https://evil.com/x`, `Evil.com.` and `*.evil.com` all mean what they
// say. `entries` counts what was typed, so a list of nothing but unreadable entries still reads as a list.
const hostListOf = (list: string | readonly string[] | undefined) => {
    const typed = typeof list === "string" || list === undefined ? (list ?? "").split(/[\n,]/) : list;
    const entries = typed.map((entry) => entry.trim()).filter((entry) => entry !== "");
    return { entries: entries.length, patterns: entries.flatMap((entry) => normalizeHostPattern(entry) ?? []) };
};

// Whether a list covers the host on dot boundaries (hostCovers): "example.com" covers "api.example.com", never
// "notexample.com". A host that cannot be read is covered by no list.
const covers = (patterns: readonly string[], host: string | undefined): boolean =>
    host !== undefined && patterns.some((entry) => hostCovers(entry, host));

// The open payment cards, by the exact request at the exact price, so a yes given after the CLI stopped waiting pays
// the same request once, and never one whose price moved since. A queued payment's need is keyed the same way.
const offers = createHeldAsks<SettledCard<"payment_offer"> | "waiting">();

// Whether a challenge's asset is this network's USDC: an EVM contract address in any case, a Solana mint exactly (base58
// is case-sensitive).
const isUsdcOf = (network: WalletUsdc, asset: string): boolean => (network.family === "evm" ? asset.toLowerCase() === network.asset.toLowerCase() : asset === network.asset);

const USD_RE = /^\d+(\.\d{1,6})?$/;

// Raises the offer card and settles with the owner's answer, recording a skip or a card nobody answered as it settles,
// whether or not the call that raised it is still waiting; `ended` settles it unanswered.
const offerPayment = async (
    deps: PaymentGateDeps,
    run: LiveCard,
    offer: PaymentOffer,
    opened: OpenedPayment,
    ended: AbortSignal,
): Promise<HeldAnswer<SettledCard<"payment_offer">>> => {
    const owner = await deps.ownerEmail?.();
    const card = await raiseRequest(deps, run, {
        kind: "payment_offer",
        onAbort: { kind: "payment_offer", requestId: "", approve: false },
        raised: (requestId) => ({ kind: "payment_offer", requestId, offer }),
        // Checked against the identity verified on the reply, so another member's click (or a program's) leaves the
        // card waiting for the owner instead of spending their money.
        mayAnswer: (caller) =>
            owner === undefined || caller?.email.toLowerCase() === owner.toLowerCase()
                ? undefined
                : `Only the owner (${owner}) can approve a payment from this sandbox's wallet.`,
        approves: (reply) => reply.approve,
        signal: ended,
    });
    if (card.decision !== "approved") {
        await deps.ledger.record(opened, card.decision);
        if (card.decision === "declined") {
            told(deps, "declined", run.conversationId, factsOf({ opened }, { approval: "card" }));
        }
    }
    return { answer: card, outcome: { decision: card.decision } };
};

// The request as a queued need shows it, and as its words are built (guard/queue/queued-words.ts). `host` with payTo,
// network and amount is the subject the owner's approval on the platform binds to (protocol/wallet/wallet-approval.ts).
const paymentCall = (request: PaidFetchRequest, priced: Priced): ShownCall => ({
    gate: "payment",
    amountUsd: priced.opened.amountUsd,
    payTo: priced.quote.payTo,
    host: priced.host,
    network: priced.config.network,
    method: request.method,
    url: request.url,
});

// What stands for the same request at the same price on the needs (its need waiting, its yes unspent, which pays it now,
// or its decline), else, for a payment the guardrails queue, a new need: the call answers at once. Undefined where
// nothing stands and the payment is asked. Only the owner answers one, so no standing yes reaches it, as none reached
// its card.
const queuedPayment = async (deps: PaymentGateDeps, conversationId: string, key: string, request: PaidFetchRequest, priced: Priced): Promise<Approved | PaidAnswer | undefined> => {
    const queued = priced.decision.rule === "queue";
    if (deps.hold.queue === undefined) {
        return queued ? refusalAnswer(409, "no_queue", "This payment waits for the owner, and there is nowhere to queue it for them. Nothing was spent.") : undefined;
    }
    const queue = createQueuedAsks(deps.hold.queue);
    const call: QueuedCall<Approved | PaidAnswer> = {
        conversationId,
        gate: "payment",
        key,
        standing: "none",
        refuse: (text, why) => (why === "queued" ? refusalAnswer(409, "queued_for_owner", text) : refusalAnswer(403, "declined", text)),
        go: (yes) => ({ by: "need", ...opt("approvalId", yes.by === "owner" ? yes.approvalId : undefined) }),
    };
    const stands = await queue.reattach(call);
    if (stands !== undefined || !queued) {
        return stands?.answer;
    }
    return queue.queue(call, () => ({
        title: `Pay $${priced.opened.amountUsd} to ${priced.host}?`,
        why: request.why,
        subject: { call: paymentCall(request, priced), useCase: "payments", source: priced.decision.source, because: priced.decision.because },
    }));
};

// The owner's click on an offer card, or their yes on a queued payment's need: what lets it be paid, or what the call
// answers instead (queued, still waiting, skipped, the turn over, nowhere to ask).
const ownersApproval = async (deps: PaymentGateDeps, request: PaidFetchRequest, priced: Priced): Promise<Approved | PaidAnswer> => {
    const { quote } = priced;
    const run = cardRun(deps, request.conversationId);
    if (run === undefined) {
        return refusalAnswer(
            409,
            "no_conversation",
            "A payment needs a live conversation to raise its approval card in, and none could be found. Nothing was spent.",
        );
    }
    const offer: PaymentOffer = {
        url: request.url,
        ...opt("description", quote.description),
        payTo: quote.payTo,
        network: priced.config.network,
        asset: quote.asset,
        assetName: "USDC",
        amountUsd: priced.opened.amountUsd,
        spentTodayUsd: atomicToUsd(priced.spentToday),
        dailyCapUsd: priced.config.dailyCapUsd,
        ...whyOf(request.why),
        host: priced.host,
    };
    // One spelling per request at its price, so no URL or body the agent writes can read as another's (a NUL in it as a
    // separator).
    const key = JSON.stringify([request.method, request.url, request.body ?? null, request.contentType ?? null, quote.payTo, quote.network, quote.asset, quote.amountAtomic.toString()]);
    const asked = { conversationId: run.conversationId, key, waiting: () => "waiting" as const, signal: request.signal };
    // The same request at the same price, while its card is up or its answer uncollected, or while its need stands: no
    // second card, and no second need.
    const carded = offers.reattach(asked);
    const queued = carded === undefined ? await queuedPayment(deps, run.conversationId, key, request, priced) : undefined;
    if (queued !== undefined) {
        return queued;
    }
    const answered = await (carded ??
        offers.ask(asked, {
            raise: (ended: AbortSignal) => offerPayment(deps, run, offer, priced.opened, ended),
            told: wakeWords(callWords(paymentCall(request, priced))),
            held: deps.hold.held,
            finished: deps.hold.finished(run.conversationId),
        }));
    if (answered === "waiting") {
        return refusalAnswer(
            409,
            "awaiting_owner",
            "Still waiting for the owner: a card asks them to approve this payment, and nothing has been paid yet. The card stays up until they answer. " +
                "Exactly the same request made again collects their answer; if they approve it after this turn ends, you are woken to make the request again.",
        );
    }
    if (answered.decision === "unanswered") {
        return refusalAnswer(
            408,
            "unanswered",
            "The turn ended before the owner answered the payment offer: nothing was spent.",
        );
    }
    if (answered.decision === "declined") {
        return refusalAnswer(403, "declined", "The owner skipped this payment: nothing was spent.");
    }
    return { by: "card", card: answered, ...opt("approvalId", answered.reply.approvalId) };
};

// Whether paying unasked is off for this payment: its turn is tainted, or no live turn vouches for it.
// (2026-11-24) No conversation named counts as unvouched (every turn presents the same agent token, so one that dropped
// its stamp was spending unasked where its taint would have asked), and so does one with no live turn (a reserved
// owner, a process its finished turn left behind).
const unvouchedOrTainted = (deps: PaymentGateDeps, conversationId: string | undefined): boolean => {
    const vouching = conversationId === undefined ? undefined : cardRun(deps, conversationId);
    return vouching === undefined || vouching.conversationId !== conversationId || deps.tainted(vouching.conversationId);
};

// Where the payment stands against what may be paid unasked: the sandbox's allow list, and the signer's ceiling and
// allow list where the platform said them.
interface UnaskedBounds {
    readonly onAllowList: boolean;
    readonly onSignerAllowList: boolean;
    readonly signerMaxUsd: string | undefined;
}

/**
 * The guardrail a payment meets: `payments` for this amount (allow up to the owner's cap, queued above it), then an
 * allowed payment above what the signer releases without the owner's approval, or to a host off the wallet's allow list
 * (the sandbox's or the platform's), or to one no list can name, queued; then a turn that took in outside content, or
 * one no live turn vouches for, asked at least, as before the guardrails (2026-12-02: the gate is never looser than the
 * auto-approve band it replaced was on such a turn).
 */
const paymentRule = (deps: PaymentGateDeps, request: PaidFetchRequest, amountUsd: string, bounds: UnaskedBounds): PaymentDecision => {
    const decision = deps.guardrails.rule("payments", { amountUsd });
    const owners: PaymentDecision = {
        rule: decision.rule,
        because:
            decision.source === "cap"
                ? `$${amountUsd} is above the owner's cap for payments made unasked`
                : `the owner's guardrails hold payments for them ${guardrailSourceWords(decision)}`,
        source: decision.source,
    };
    const signerHolds = bounds.signerMaxUsd !== undefined && usdToAtomic(amountUsd) > usdToAtomic(bounds.signerMaxUsd);
    const held: PaymentDecision =
        decision.rule !== "allow"
            ? owners
            : signerHolds
              ? { rule: "queue", because: `$${amountUsd} is above what the wallet's signer pays without the owner's approval ($${bounds.signerMaxUsd ?? ""})`, source: "cap" }
              : !bounds.onAllowList
                ? { rule: "queue", because: "the host is not on the wallet's allow list", source: "allow-list" }
                : !bounds.onSignerAllowList
                  ? { rule: "queue", because: "the host is not on the wallet's allow list on the platform", source: "allow-list" }
                  : owners;
    const asked = unvouchedOrTainted(deps, request.conversationId) ? stricter(held.rule, "ask") : held.rule;
    return asked === held.rule ? held : { rule: asked, because: "this turn took in outside content, or no live turn vouches for it", source: "outside" };
};

// The conversation a payment is for: the one its turn proved, else the live run its card would go up in.
const payerOf = (deps: PaymentGateDeps, conversationId: string | undefined): string | undefined => conversationId ?? cardRun(deps, undefined)?.conversationId;

export const gatedPaidFetch = async (deps: PaymentGateDeps, request: PaidFetchRequest): Promise<PaidAnswer> => {
    const fetchFn = deps.fetchFn ?? fetch;
    const now = deps.now ?? Date.now;
    const config = await deps.wallet();
    if (config === undefined) {
        return refusalAnswer(
            409,
            "no_wallet",
            'This sandbox has no wallet, so nothing can be paid. Only the owner can connect one: `capabilities request wallet --why "..."` asks them.',
        );
    }
    const address = config.address;
    if (address === undefined || address === "") {
        return refusalAnswer(
            409,
            "wallet_pending",
            "The wallet is added but not finished setting up: its address has not arrived from the platform yet.",
        );
    }
    const network = walletUsdcOf(config.network);
    if (network === undefined) {
        return refusalAnswer(409, "wallet_misconfigured", `The wallet names an unsupported network (${config.network}).`);
    }
    let url: URL;
    try {
        url = new URL(request.url);
    } catch {
        return refusalAnswer(400, "invalid_request", `Not a URL: ${request.url.slice(0, 200)}`);
    }
    if (url.protocol !== "https:") {
        return refusalAnswer(400, "invalid_request", "Payments ride only https URLs: a challenge over plain http could be anyone's.");
    }
    if (request.maxUsd !== undefined && !USD_RE.test(request.maxUsd)) {
        return refusalAnswer(400, "invalid_request", `--max wants a USD amount like 0.50, got: ${request.maxUsd.slice(0, 40)}`);
    }
    // Read the way list entries are, so `evil.com.` is `evil.com`. Undefined for a host no list can name (an IPv6
    // literal): never paid unasked, and refused outright while a deny list stands, since it cannot be checked against it.
    const listedHost = normalizeHost(url.hostname);
    const host = listedHost ?? url.hostname.toLowerCase();
    // The conversation that pays: whose reach decides whether it may, and whose day the per-conversation cap counts.
    const payer = payerOf(deps, request.conversationId);
    const withheld = await deps.withheld?.(payer);
    if (withheld !== undefined) {
        told(deps, "refused", payer, { host, network: config.network, reason: "out_of_reach" });
        return refusalAnswer(403, "out_of_reach", `${withheld} Nothing was spent.`);
    }

    // The unpaid probe: the agent's request sent without payment. A non-402 answer passes through whole; a free
    // endpoint or the endpoint's own 4xx/5xx ends here.
    let probe: Response;
    let probeBody: string;
    try {
        probe = await fetchFn(url, { ...requestInitOf(request), signal: AbortSignal.any([request.signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]) });
        probeBody = await probe.text();
    } catch (error) {
        return refusalAnswer(
            502,
            "unreachable",
            `The endpoint could not be reached (${error instanceof Error ? error.message : "network error"}), nothing was spent.`,
        );
    }
    if (probe.status !== 402) {
        return { status: probe.status, body: probeBody, contentType: probe.headers.get("content-type") ?? "application/json" };
    }

    const challenge = parseChallenge(request.url, probe.headers, probeBody, { body: request.body, nowMs: now() });
    if (challenge.kind === "unsupported") {
        return refusalAnswer(502, "unsupported_protocol", `${challenge.reason}: nothing was spent.`);
    }
    if (challenge.kind === "none") {
        // A 402 that isn't a machine-payable challenge is the endpoint's own refusal, relayed whole.
        return { status: 402, body: probeBody, contentType: probe.headers.get("content-type") ?? "application/json" };
    }
    const quote: PaymentQuote | undefined = challenge.quotes.find((candidate) => candidate.network === config.network && isUsdcOf(network, candidate.asset));
    if (quote === undefined) {
        const offered = challenge.quotes.map((candidate) => `${candidate.network} ${candidate.asset}`).join(", ");
        const refusedMpp = challenge.refused === undefined || challenge.refused.length === 0 ? "" : `Over MPP it also offers what this wallet cannot pay: ${challenge.refused.join("; ").slice(0, 800)}. `;
        return refusalAnswer(
            409,
            "no_matching_rail",
            `The endpoint charges on rails this wallet does not hold: it accepts [${offered}], the wallet pays USDC on ${network.label} (${config.network}) only. ${refusedMpp}` +
                `Nothing was spent. A wallet pays on one network; where the endpoint takes USDC on another this wallet offers (Base or Solana), only the owner can switch it, on the wallet's card, and the switched wallet has its own address to fund.`,
        );
    }

    // Every ceiling here is the owner's own number, from the capability card, the guardrails or the platform's signer
    // (or the agent's `--max`, which may only narrow); amounts compare in atomic units. Refusals name the number that
    // stopped them.
    const amountUsd = atomicToUsd(quote.amountAtomic);
    const opened: OpenedPayment = {
        url: request.url,
        host,
        payTo: quote.payTo,
        network: config.network,
        amountUsd,
        auto: false,
        why: request.why,
        conversationId: payer,
    };
    // Read before any refusal is recorded: a ledger that cannot be read cannot take a row either.
    let rows: readonly PaymentRow[];
    try {
        rows = await deps.ledger.all();
    } catch (error) {
        return refusalAnswer(
            500,
            "ledger_unreadable",
            `This payment cannot be checked against the daily cap, so nothing was spent: ${errorMessage(error)}.`,
        );
    }
    const refused = async (type: string, message: string): Promise<PaidAnswer> => {
        await deps.ledger.record(opened, "refused");
        told(deps, "refused", payer, factsOf({ opened }, { reason: type }));
        return refusalAnswer(403, type, message);
    };
    // The signer's own numbers, where the platform has them (wallet-signer.ts): an older platform, or one that could not
    // be asked now, leaves the sandbox's policy to decide, and the signer still refuses what it would not sign.
    const view: SignerView = (await deps.signer?.status(config.network)) ?? { kind: "old" };
    const signer = view.kind === "known" ? view.status : undefined;
    const deny = hostListOf(config.deny);
    const signerDeny = hostListOf(signer?.denyHosts);
    if (covers(deny.patterns, listedHost) || covers(signerDeny.patterns, listedHost)) {
        return refused("denied_host", `${host} is on the wallet's deny list: nothing was spent.`);
    }
    if (listedHost === undefined && (deny.entries > 0 || signerDeny.entries > 0)) {
        return refused("denied_host", `${host} cannot be checked against the wallet's deny list, so it was refused: nothing was spent.`);
    }
    const perPaymentMax = signer !== undefined && usdToAtomic(signer.perPaymentMaxUsd) < usdToAtomic(config.perPaymentMaxUsd) ? signer.perPaymentMaxUsd : config.perPaymentMaxUsd;
    if (quote.amountAtomic > usdToAtomic(perPaymentMax)) {
        return refused(
            "over_payment_cap",
            `This costs $${amountUsd}, over the wallet's per-payment ceiling of $${perPaymentMax}. Nothing was spent; the owner can raise the ceiling on the wallet card.`,
        );
    }
    if (request.maxUsd !== undefined && quote.amountAtomic > usdToAtomic(request.maxUsd)) {
        return refusalAnswer(
            403,
            "over_own_max",
            `This costs $${amountUsd}, over the $${request.maxUsd} ceiling you passed with --max. Nothing was spent.`,
        );
    }
    const spentToday = spentTodayAtomic(rows, now(), usdToAtomic);
    const dailyCap = usdToAtomic(config.dailyCapUsd);
    if (spentToday + quote.amountAtomic > dailyCap) {
        return refused(
            "over_daily_cap",
            `This costs $${amountUsd}, and $${atomicToUsd(spentToday)} of the $${config.dailyCapUsd} daily cap is already spent or in flight. Nothing was spent; the cap resets at midnight UTC.`,
        );
    }
    if (signer !== undefined && usdToAtomic(signer.spentTodayUsd) + quote.amountAtomic > usdToAtomic(signer.dailyCapUsd)) {
        return refused(
            "over_daily_cap",
            `This costs $${amountUsd}, and $${signer.spentTodayUsd} of the wallet's $${signer.dailyCapUsd} daily cap is already spent or in flight, as its signer counts it. Nothing was spent; the cap resets at midnight UTC.`,
        );
    }
    const conversationCap = (await deps.guardrails.read()).guardrails.paymentConversationCapUsd;
    if (conversationCap !== undefined && payer !== undefined) {
        const spentHere = spentTodayAtomic(rows, now(), usdToAtomic, payer);
        if (spentHere + quote.amountAtomic > usdToAtomic(conversationCap)) {
            return refused(
                "over_conversation_cap",
                `This costs $${amountUsd}, and this conversation has already spent or has in flight $${atomicToUsd(spentHere)} of the $${conversationCap} one conversation may spend in a day. Nothing was spent; the cap resets at midnight UTC, and only the owner can change it, on Sandbox ▸ Guardrails.`,
            );
        }
    }

    // Allowed by the owner's guardrail (within their cap and the signer's, and the allow lists if any), the spend goes
    // through and no card goes up; otherwise it is queued or asked on a card, and no live conversation means no card can
    // go up at all. A tainted turn (outside content replaces the agent's own judgment) asks first, and so does one no
    // live turn vouches for (paymentRule).
    const allow = hostListOf(config.allow);
    const signerAllow = hostListOf(signer?.allowHosts);
    const decision = paymentRule(deps, request, amountUsd, {
        onAllowList: listedHost !== undefined && (allow.entries === 0 || covers(allow.patterns, listedHost)),
        onSignerAllowList: signerAllow.entries === 0 || covers(signerAllow.patterns, listedHost),
        signerMaxUsd: signer?.unaskedMaxUsd,
    });
    if (decision.rule === "never") {
        return refused("refused_by_guardrails", `The owner's guardrails refuse payments from this sandbox's wallet: nothing was spent. Do not look for another way to pay.`);
    }
    const priced: Priced = { url, quote, config, address, opened, spentToday, host, decision };
    const askOwner = (held: Priced): Promise<Approved | PaidAnswer> => ownersApproval(deps, request, held);
    if (decision.rule === "allow") {
        return pay(deps, request, priced, { by: "unasked" }, askOwner);
    }
    const approval = await askOwner(priced);
    return isApproved(approval) ? pay(deps, request, priced, approval, askOwner) : approval;
};
