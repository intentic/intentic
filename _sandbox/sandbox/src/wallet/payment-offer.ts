import { errorMessage } from "@intentic/base/errors";
import { hostCovers, normalizeHost, normalizeHostPattern } from "@intentic/sandbox-contract/policy/secret-hosts";
import type { PaymentOffer } from "@intentic/sandbox-contract/events/requests";
import type { WalletConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { atomicToUsd, usdcNetworkOf, usdToAtomic } from "@intentic/sandbox-contract/x402";
import { stricter } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import type { GuardrailDecision } from "@intentic/sandbox-contract/schemas/guardrails";
import { type CardDeps, cardRun, type LiveCard, raiseRequest, type SettledCard, whyOf } from "../guard/card-offers.js";
import { type HeldAnswer, type HoldDeps, createHeldAsks } from "../guard/held-asks.js";
import { wakeWords } from "../guard/held-cards.js";
import { createQueuedAsks, queuedWords } from "../guard/queue/queued-asks.js";
import type { GuardrailsService } from "../guardrails/guardrails-service.js";
import { guardrailSourceWords } from "../guardrails/guardrail-gates.js";
import { type CliAnswer, refusalAnswer } from "../http/cli-answer.js";
import type { SignRequest } from "./wallet-signer.js";
import { type OpenedPayment, type PaymentRow, spentTodayAtomic, type WalletLedgerStore } from "./wallet-ledger.js";
import { mintAuthorization, parseChallenge, parseSettlement, paymentHeader, type PaymentQuote } from "./x402.js";

// Unpaid probe, parse the 402 challenge, check policy, raise an offer card whose numbers are the challenge's and the
// ledger's, never the model's (except `why`); only a click or the owner's guardrail releases a signature.
// The guardrail is `payments` (docs/architecture/guardrails.md): allow pays up to the owner's cap unasked and queues
// one above it; queue queues every payment; ask raises the card and waits; never refuses. A queued payment raises the
// same card but answers at once (guard/queue/queued-asks.ts): nothing is paid, and the owner's yes wakes the
// conversation to make the same request again. (2026-12-02) The wallet card's `autoApproveUnderUsd` is no longer read:
// the guardrails' cap replaced it.
// Raised outside the turn generator (the CLI call is HTTP while the turn sits in Bash): frames go to the live run's
// log, and the card is never journalled. It waits for the owner however long that takes (guard/held-asks.ts): a CLI
// whose connection goes leaves it up, held for the turn's close, and a yes given after that wakes the conversation to
// make the same request again, which pays once at the price the owner saw.
// An approval releases one EIP-3009 authorization, signed by the platform and settled by the merchant; a failure after
// signing spends nothing, since the authorization just expires unused.

// The unpaid probe's budget: long enough for a slow challenge, short enough not to hold the CLI hostage.
const PROBE_TIMEOUT_MS = 60_000;
// The paid retry's budget: the actual work runs now, plus onchain settlement.
const RETRY_TIMEOUT_MS = 300_000;

export interface PaidAnswer extends CliAnswer {
    // Present only when a payment settled with this answer; what the CLI's receipt line renders.
    readonly paidUsd?: string;
    readonly transaction?: string;
}

export interface PaymentGateDeps extends CardDeps {
    // The wallet capability's live config, read fresh per call so a policy edit applies to the next payment.
    readonly wallet: () => Promise<WalletConfig | undefined>;
    readonly ledger: WalletLedgerStore;
    // The platform signer relay (wallet-signer.ts), injected so tests drive the gate without a platform.
    readonly sign: (request: SignRequest) => Promise<CliAnswer>;
    readonly fetchFn?: typeof fetch;
    // Whether the turn has read outside content (guard/turn-taint.ts); the one non-policy input to paying unasked.
    readonly tainted: (conversationId: string) => boolean;
    // The owner's guardrails: `payments` and its cap.
    readonly guardrails: Pick<GuardrailsService, "rule">;
    readonly hold: HoldDeps;
    readonly now?: () => number;
    // The bound owner, the one person whose click releases a payment: the wallet that pays is theirs. Undefined on a
    // daemon nobody signs in to, where the one person at it answers.
    readonly ownerEmail?: () => Promise<string | undefined>;
}

export interface PaidFetchRequest {
    readonly url: string;
    readonly method: string;
    readonly body: string | undefined;
    readonly contentType: string | undefined;
    // The agent's own ceiling for this call; narrows the owner's bound, never raises it.
    readonly maxUsd: string | undefined;
    readonly why: string | undefined;
    // The turn asking, as it proved itself (seams/workload-stamp.ts); undefined is a payment no turn vouches for.
    readonly conversationId: string | undefined;
    readonly signal: AbortSignal;
}

// An allow or deny list as the owner typed it, one entry per line or comma, each read the way a secret's host list
// reads a pasted entry (normalizeHostPattern): `https://evil.com/x`, `Evil.com.` and `*.evil.com` all mean what they
// say. `entries` counts what was typed, so a list of nothing but unreadable entries still reads as a list.
const hostListOf = (list: string | undefined) => {
    const entries = (list ?? "")
        .split(/[\n,]/)
        .map((entry) => entry.trim())
        .filter((entry) => entry !== "");
    return { entries: entries.length, patterns: entries.flatMap((entry) => normalizeHostPattern(entry) ?? []) };
};

// Whether a list covers the host on dot boundaries (hostCovers): "example.com" covers "api.example.com", never
// "notexample.com". A host that cannot be read is covered by no list.
const covers = (patterns: readonly string[], host: string | undefined): boolean =>
    host !== undefined && patterns.some((entry) => hostCovers(entry, host));

// The open payment cards, by the exact request at the exact price, so a yes given after the CLI stopped waiting pays
// the same request once, and never one whose price moved since. Asked and queued cards each keep their own.
const offers = createHeldAsks<SettledCard<"payment_offer"> | "waiting">();
const queuedOffers = createQueuedAsks<SettledCard<"payment_offer"> | "queued">();

const USD_RE = /^\d+(\.\d{1,6})?$/;

// Raises the offer card and settles with the owner's answer, recording a skip or a card nobody answered as it settles,
// whether or not the call that raised it is still waiting; `ended` settles it unanswered.
const offerPayment = async (
    deps: PaymentGateDeps,
    run: LiveCard,
    offer: PaymentOffer,
    opened: OpenedPayment,
    queued: boolean,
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
        queued,
        signal: ended,
    });
    if (card.decision !== "approved") {
        await deps.ledger.record(opened, card.decision);
    }
    return { answer: card, outcome: { decision: card.decision } };
};

// What a priced request carries to its card: the challenge's quote, the policy it was checked against, the ledger's row.
interface Priced {
    readonly quote: PaymentQuote;
    readonly config: WalletConfig;
    readonly opened: OpenedPayment;
    readonly spentToday: bigint;
    readonly host: string;
    // The owner's guardrail for it, queue or ask by the time a card goes up (paymentRule).
    readonly decision: PaymentDecision;
}

// The owner's click on an offer card: the approved card, or what the call answers instead (still waiting, skipped, the
// turn over, nowhere to ask).
const ownersApproval = async (
    deps: PaymentGateDeps,
    request: PaidFetchRequest,
    priced: Priced,
): Promise<SettledCard<"payment_offer"> | PaidAnswer> => {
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
        ...(quote.description !== undefined ? { description: quote.description } : {}),
        payTo: quote.payTo,
        network: priced.config.network,
        asset: quote.asset,
        assetName: "USDC",
        amountUsd: priced.opened.amountUsd,
        spentTodayUsd: atomicToUsd(priced.spentToday),
        dailyCapUsd: priced.config.dailyCapUsd,
        ...whyOf(request.why),
    };
    const key = [request.method, request.url, request.body ?? "", quote.payTo, quote.network, quote.asset, quote.amountAtomic.toString()].join("\u0000");
    const asked = { conversationId: run.conversationId, key, waiting: () => "waiting" as const, signal: request.signal };
    const queuedCall = { conversationId: run.conversationId, key, queued: () => "queued" as const, signal: request.signal };
    const queued = priced.decision.rule === "queue";
    const toHold = {
        raise: (ended: AbortSignal) => offerPayment(deps, run, offer, priced.opened, queued, ended),
        told: wakeWords({
            doing: `paying $${offer.amountUsd} to ${priced.host}`,
            call: `wallet fetch ${request.method} ${request.url}`,
            notYet: "Nothing has been paid yet",
            again: "Make exactly the same request again now: the same method, URL and body. It pays once, at the price the owner saw.",
            declinedSo: "nothing was spent",
            refrain: "Continue without it.",
        }),
        held: deps.hold.held,
        finished: deps.hold.finished(run.conversationId),
    };
    // The same request at the same price, while its card is up or its answer uncollected: no second card.
    const answered = await (offers.reattach(asked) ??
        queuedOffers.reattach(queuedCall) ??
        (queued ? queuedOffers.queue(queuedCall, toHold) : offers.ask(asked, toHold)));
    if (answered === "queued") {
        return refusalAnswer(
            409,
            "queued_for_owner",
            queuedWords({
                because: priced.decision.because,
                waiting: `paying $${offer.amountUsd} to ${priced.host}`,
                notYet: "Nothing has been paid",
                another: "pay for it another way",
            }),
        );
    }
    if (answered === "waiting") {
        return refusalAnswer(
            409,
            "awaiting_owner",
            "Still waiting for the owner: a card asks them to approve this payment, and nothing has been paid yet. The card stays up until they answer. " +
                "Make exactly the same request again to collect their answer, or carry on with other work and end your turn: if they approve it after, you are woken to make the request again.",
        );
    }
    if (answered.decision === "unanswered") {
        return refusalAnswer(
            408,
            "unanswered",
            "The turn ended before the owner answered the payment offer: nothing was spent. Continue without it; offer again only if the owner shows up.",
        );
    }
    if (answered.decision === "declined") {
        return refusalAnswer(403, "declined", "The owner skipped this payment: nothing was spent. Continue without it.");
    }
    return answered;
};

// Whether paying unasked is off for this payment: its turn is tainted, or no live turn vouches for it.
// (2026-11-24) No conversation named counts as unvouched (every turn presents the same agent token, so one that dropped
// its stamp was spending unasked where its taint would have asked), and so does one with no live turn (a reserved
// owner, a process its finished turn left behind).
const unvouchedOrTainted = (deps: PaymentGateDeps, conversationId: string | undefined): boolean => {
    const vouching = conversationId === undefined ? undefined : cardRun(deps, conversationId);
    return vouching === undefined || vouching.conversationId !== conversationId || deps.tainted(vouching.conversationId);
};

// The owner's guardrail on one payment, and why a person is asked when one is: the clause a queued answer reads.
interface PaymentDecision {
    readonly rule: GuardrailDecision["rule"];
    readonly because: string;
}

/**
 * The guardrail a payment meets: `payments` for this amount (allow up to the owner's cap, queued above it), then an
 * allowed payment to a host off the wallet's allow list, or to one no list can name, queued; then a turn that took in
 * outside content, or one no live turn vouches for, asked at least, as before the guardrails (2026-12-02: the gate is
 * never looser than the auto-approve band it replaced was on such a turn).
 */
const paymentRule = (deps: PaymentGateDeps, request: PaidFetchRequest, amountUsd: string, onAllowList: boolean): PaymentDecision => {
    const decision = deps.guardrails.rule("payments", { amountUsd });
    let rule = decision.rule;
    let because =
        decision.source === "cap"
            ? `$${amountUsd} is above the owner's cap for payments made unasked`
            : `the owner's guardrails hold payments for them ${guardrailSourceWords(decision)}`;
    if (rule === "allow" && !onAllowList) {
        rule = "queue";
        because = "the host is not on the wallet's allow list";
    }
    const asked = unvouchedOrTainted(deps, request.conversationId) ? stricter(rule, "ask") : rule;
    return asked === rule ? { rule, because } : { rule: asked, because: "this turn took in outside content, or no live turn vouches for it" };
};

export const gatedPaidFetch = async (deps: PaymentGateDeps, request: PaidFetchRequest): Promise<PaidAnswer> => {
    const fetchFn = deps.fetchFn ?? fetch;
    const now = deps.now ?? Date.now;
    const config = await deps.wallet();
    if (config === undefined) {
        return refusalAnswer(
            409,
            "no_wallet",
            'This sandbox has no wallet. Ask the owner to connect one: `capabilities request wallet --why "..."`, nothing can be paid until they do.',
        );
    }
    if (config.address === undefined || config.address === "") {
        return refusalAnswer(
            409,
            "wallet_pending",
            "The wallet is added but not finished setting up: its address has not arrived from the platform yet.",
        );
    }
    const network = usdcNetworkOf(config.network);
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

    // The unpaid probe: the agent's request sent without payment. A non-402 answer passes through whole; a free
    // endpoint or the endpoint's own 4xx/5xx ends here.
    const requestInit = (extra?: Record<string, string>): RequestInit => ({
        method: request.method,
        headers: {
            ...(request.contentType !== undefined ? { "content-type": request.contentType } : {}),
            ...extra,
        },
        ...(request.body !== undefined ? { body: request.body } : {}),
    });
    let probe: Response;
    let probeBody: string;
    try {
        probe = await fetchFn(url, { ...requestInit(), signal: AbortSignal.any([request.signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]) });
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

    const challenge = parseChallenge(request.url, probe.headers, probeBody);
    if (challenge.kind === "unsupported") {
        return refusalAnswer(502, "unsupported_protocol", `${challenge.reason}: nothing was spent.`);
    }
    if (challenge.kind === "none") {
        // A 402 that isn't a machine-payable challenge is the endpoint's own refusal, relayed whole.
        return { status: 402, body: probeBody, contentType: probe.headers.get("content-type") ?? "application/json" };
    }
    const quote: PaymentQuote | undefined = challenge.quotes.find(
        (candidate) => candidate.network === config.network && candidate.asset.toLowerCase() === network.asset.toLowerCase(),
    );
    if (quote === undefined) {
        const offered = challenge.quotes.map((candidate) => `${candidate.network} ${candidate.asset}`).join(", ");
        return refusalAnswer(
            409,
            "no_matching_rail",
            `The endpoint charges on rails this wallet does not hold: it accepts [${offered}], the wallet pays USDC on ${network.label} (${config.network}). Nothing was spent.`,
        );
    }

    // Every ceiling here is the owner's own number from the capability card (or the agent's `--max`, which may only
    // narrow); amounts compare in atomic units. Refusals name the number that stopped them.
    const amountUsd = atomicToUsd(quote.amountAtomic);
    const opened: OpenedPayment = {
        url: request.url,
        host,
        payTo: quote.payTo,
        network: config.network,
        amountUsd,
        auto: false,
        why: request.why,
    };
    // Read before any refusal is recorded: a ledger that cannot be read cannot take a row either.
    let rows: readonly PaymentRow[];
    try {
        rows = await deps.ledger.all();
    } catch (error) {
        return refusalAnswer(
            500,
            "ledger_unreadable",
            `This payment cannot be checked against the daily cap, so nothing was spent: ${errorMessage(error)}. Tell the owner.`,
        );
    }
    const deny = hostListOf(config.deny);
    if (covers(deny.patterns, listedHost)) {
        await deps.ledger.record(opened, "refused");
        return refusalAnswer(403, "denied_host", `${host} is on the wallet's deny list: nothing was spent.`);
    }
    if (listedHost === undefined && deny.entries > 0) {
        await deps.ledger.record(opened, "refused");
        return refusalAnswer(403, "denied_host", `${host} cannot be checked against the wallet's deny list, so it was refused: nothing was spent.`);
    }
    if (quote.amountAtomic > usdToAtomic(config.perPaymentMaxUsd)) {
        await deps.ledger.record(opened, "refused");
        return refusalAnswer(
            403,
            "over_payment_cap",
            `This costs $${amountUsd}, over the wallet's per-payment ceiling of $${config.perPaymentMaxUsd}. Nothing was spent; the owner can raise the ceiling on the wallet card.`,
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
        await deps.ledger.record(opened, "refused");
        return refusalAnswer(
            403,
            "over_daily_cap",
            `This costs $${amountUsd}, and $${atomicToUsd(spentToday)} of the $${config.dailyCapUsd} daily cap is already spent or in flight. Nothing was spent; the cap resets at midnight UTC.`,
        );
    }

    // Allowed by the owner's guardrail (within their cap, and the allow list if any), the spend goes through and no card
    // goes up; otherwise it is queued or asked on a card, and no live conversation means no card can go up at all.
    // A tainted turn (outside content replaces the agent's own judgment) asks first, and so does one no live turn
    // vouches for (paymentRule).
    const allow = hostListOf(config.allow);
    const decision = paymentRule(deps, request, amountUsd, listedHost !== undefined && (allow.entries === 0 || covers(allow.patterns, listedHost)));
    if (decision.rule === "never") {
        await deps.ledger.record(opened, "refused");
        return refusalAnswer(403, "refused_by_guardrails", `The owner's guardrails refuse payments from this sandbox's wallet: nothing was spent. Do not look for another way to pay.`);
    }
    const auto = decision.rule === "allow";
    let card: SettledCard<"payment_offer"> | undefined;
    if (!auto) {
        const approval = await ownersApproval(deps, request, { quote, config, opened, spentToday, host, decision });
        if (!("requestId" in approval)) {
            return approval;
        }
        card = approval;
    }

    // Opens a pending row first (an unwritable ledger fails closed; the row holds the amount against the cap while in
    // flight), then signs, then retries with payment. A failure after signing spends nothing: the authorization expires
    // unused.
    let rowId: string;
    try {
        rowId = await deps.ledger.open({ ...opened, auto });
    } catch {
        return refusalAnswer(
            500,
            "ledger_unwritable",
            "The wallet ledger could not be written, so the payment was refused: no spend without a record.",
        );
    }
    const receipt = (outcome: "paid" | "failed", transaction?: string): void => {
        if (card === undefined) {
            return;
        }
        card.say({
            kind: "payment_receipt",
            requestId: card.requestId,
            outcome,
            amountUsd,
            ...(transaction !== undefined ? { transaction } : {}),
            network: config.network,
        });
    };
    const authorization = mintAuthorization(quote, config.address, now());
    const signed = await deps.sign({
        network: config.network,
        asset: quote.asset,
        domainName: quote.domainName,
        domainVersion: quote.domainVersion,
        authorization,
        amountUsd,
        host,
    });
    if (signed.status !== 200) {
        await deps.ledger.settle(rowId, "refused");
        receipt("failed");
        return {
            ...refusalAnswer(
                signed.status === 502 ? 502 : 403,
                "signer_refused",
                `The platform declined to sign: ${signed.body.slice(0, 300)}, nothing was spent.`,
            ),
        };
    }
    let signature: string;
    try {
        const parsed = JSON.parse(signed.body) as { signature?: unknown };
        if (typeof parsed.signature !== "string" || !/^0x[0-9a-fA-F]+$/.test(parsed.signature)) {
            throw new Error("no signature");
        }
        signature = parsed.signature;
    } catch {
        await deps.ledger.settle(rowId, "refused");
        receipt("failed");
        return refusalAnswer(502, "signer_broken", "The platform's signing answer was unreadable: nothing was spent.");
    }
    const header = paymentHeader(quote, authorization, signature);
    let paid: Response;
    let paidBody: string;
    try {
        paid = await fetchFn(url, {
            ...requestInit({ [header.name]: header.value }),
            signal: AbortSignal.any([request.signal, AbortSignal.timeout(RETRY_TIMEOUT_MS)]),
        });
        paidBody = await paid.text();
    } catch (error) {
        // The retry died before an answer arrived; the row stays pending until the authorization ages out on its own.
        receipt("failed");
        return refusalAnswer(
            502,
            "settlement_unknown",
            `The endpoint stopped answering after the payment was sent (${error instanceof Error ? error.message : "network error"}). The authorization expires within minutes if unsettled; check \`wallet history\` and the owner's balance before retrying.`,
        );
    }
    const settlement = parseSettlement(paid.headers);
    const served = paid.status >= 200 && paid.status < 300 && settlement?.success !== false;
    if (!served) {
        await deps.ledger.settle(rowId, "failed");
        receipt("failed");
        const reason = settlement?.errorReason ?? `the endpoint answered ${paid.status} to the paid retry`;
        return refusalAnswer(
            502,
            "payment_failed",
            `Payment failed: ${reason}, the authorization expires unused, nothing was spent. Response: ${paidBody.slice(0, 300)}`,
        );
    }
    await deps.ledger.settle(rowId, "paid", settlement?.transaction);
    receipt("paid", settlement?.transaction);
    return {
        status: paid.status,
        body: paidBody,
        contentType: paid.headers.get("content-type") ?? "application/json",
        paidUsd: amountUsd,
        ...(settlement?.transaction !== undefined ? { transaction: settlement.transaction } : {}),
    };
};
