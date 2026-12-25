import { type WalletSignSvmBody, WalletSignatureSchema, WalletSvmSignatureSchema } from "@intentic/api-contract/ingress";
import { parseJsonOr } from "@intentic/base/json";
import { isSignedAs, isSolanaSignature } from "@intentic/sandbox-contract/protocol/solana/x402-svm";
import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import type { WalletConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { type SolanaUsdcNetwork, solanaUsdcNetworkOf } from "@intentic/sandbox-contract/x402";
import type { GuardrailDecision } from "@intentic/sandbox-contract/schemas/guardrails";
import type { QueuedNeed } from "@intentic/sandbox-contract/schemas/needs";
import type { DrawnCard } from "../guard/card-offers.js";
import { type CliAnswer, refusalAnswer } from "../http/cli-answer.js";
import { opt } from "../opt.js";
import { walletActor, walletAuditEvent, type WalletAuditFacts, type WalletAuditKind } from "./wallet-audit.js";
import type { OpenedPayment, PaymentOutcome, PaymentRow, SettledFacts, SignedAuthorization, WalletLedgerStore } from "./wallet-ledger.js";
import { buildSvmPayment, publicSvmChain, type SvmChain, SVM_LANDS_WITHIN_S } from "./wallet-pay-svm.js";
import { platformRefusal, type SignRequest, type WalletSigner } from "./wallet-signer.js";
import { mintAuthorization, parseChallenge, type PaymentHeader, paymentHeader, type PaymentQuote, settlementOf, svmPaymentHeader } from "./x402.js";

/* PAYING ONE PRICED REQUEST, once payment-offer.ts has decided it may be paid and who let it. Opens a pending row first
 * (an unwritable ledger fails closed; the row holds the amount against the cap while in flight), then has the platform
 * sign, then retries with payment. Before the signature leaves nothing can be spent; after it, only the platform or the
 * chain can say nothing was (wallet-reconcile.ts), so a retry that fails or never answers leaves the row `uncertain`
 * (2026-12-21: it used to say "nothing was spent"). (2026-12-21) The same steps pay on Base and on Solana; what differs
 * is what is signed (an EIP-3009 authorization, or a transaction built in wallet-pay-svm.ts), which `Instrument` holds.
 * (2026-12-21) And the same steps pay an MPP challenge (mpp.ts): the same signature in its own credential, with the
 * authorization's nonce bound to the challenge, and the challenge asked again first where it expired while the owner was
 * asked, since the protocol forbids answering one past its `expires`. */

// The paid retry's budget: the actual work runs now, plus onchain settlement.
const RETRY_TIMEOUT_MS = 300_000;
// Asking an expired MPP challenge again: as long as the first unpaid probe may take.
const RENEW_TIMEOUT_MS = 60_000;
// An MPP challenge this close to its expiry is asked again before it is answered, so the credential is not refused as late.
const RENEW_MARGIN_MS = 15_000;
const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;

export interface PaidAnswer extends CliAnswer {
    // Present only when a payment settled with this answer; what the CLI's receipt line renders.
    readonly paidUsd?: string;
    readonly transaction?: string;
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

// The owner's guardrail on one payment, and why a person is asked when one is: the clause a queued answer reads, and
// where the answer came from, as a queued payment's need says it.
export interface PaymentDecision {
    readonly rule: GuardrailDecision["rule"];
    readonly because: string;
    readonly source: QueuedNeed["source"];
}

// A cap the payment would pass, as its refusal says it.
export interface OverCap {
    readonly type: string;
    readonly message: string;
}

// What a priced request carries through the gate: the challenge's quote, the policy it was checked against, the
// ledger's row, and the conversation it is paid for.
export interface Priced {
    readonly url: URL;
    readonly quote: PaymentQuote;
    readonly config: WalletConfig;
    readonly address: string;
    readonly opened: OpenedPayment;
    readonly spentToday: bigint;
    // The cap this price would pass beside the ledger's rows as they stand; undefined where it fits.
    readonly overLedgerCaps: (rows: readonly PaymentRow[]) => OverCap | undefined;
    readonly host: string;
    // The owner's guardrail for it, queue or ask by the time a card goes up (payment-offer.ts `paymentRule`).
    readonly decision: PaymentDecision;
}

// What lets a payment go on to be paid: the owner's guardrail (unasked), their click on its card, or their yes on its
// need (no card, so no receipt); with their approval of it on the platform where their editor made one.
export type Approved =
    | { readonly by: "unasked" }
    | { readonly by: "card"; readonly card: DrawnCard; readonly approvalId?: string | undefined }
    | { readonly by: "need"; readonly approvalId?: string | undefined };

export const isApproved = (answer: Approved | PaidAnswer): answer is Approved => "by" in answer;

// Held for the owner after all, when the signer wants their approval of a payment the daemon judged unasked.
export type AskOwner = (priced: Priced) => Promise<Approved | PaidAnswer>;

export interface PayDeps {
    readonly ledger: WalletLedgerStore;
    // The platform signer relay (wallet-signer.ts), injected so tests drive the gate without a platform.
    readonly sign: (request: SignRequest) => Promise<CliAnswer>;
    // (2026-12-21) The platform's Solana signer, and the chain reads a Solana payment is built on (the network's public
    // RPC when absent). No `signSvm`: this daemon's platform link cannot sign Solana, and such a payment is refused.
    readonly signSvm?: (request: WalletSignSvmBody) => Promise<CliAnswer>;
    readonly svmChain?: SvmChain;
    // The signer's own view of the wallet, and the report of what a signature became. Absent: a platform from before
    // 2026-12-21, decided by the sandbox's policy alone.
    readonly signer?: Pick<WalletSigner, "status" | "invalidate" | "settle">;
    readonly fetchFn?: typeof fetch;
    readonly now?: () => number;
    readonly audit?: (event: AuditEvent) => void;
    // Told a row was left open (pending or uncertain), so the reconcile timer runs.
    readonly reconcile?: () => void;
    // A write after the signature left that failed: the answer to the agent goes on, and the daemon's log says so.
    readonly warn?: (message: string, error: Error) => void;
}

// The request as the agent asked it, with the payment header where there is one.
export const requestInitOf = (request: PaidFetchRequest, extra?: Record<string, string>): RequestInit => ({
    method: request.method,
    headers: { ...opt("content-type", request.contentType), ...extra },
    ...opt("body", request.body),
});

// One payment's audit record, named by the conversation it is for.
export const told = (deps: Pick<PayDeps, "audit">, kind: WalletAuditKind, conversationId: string | undefined, facts: WalletAuditFacts): void => {
    deps.audit?.(walletAuditEvent(kind, walletActor(conversationId), facts));
};

export const factsOf = (priced: Pick<Priced, "opened">, more: Partial<WalletAuditFacts> = {}): WalletAuditFacts => ({
    host: priced.opened.host,
    network: priced.opened.network,
    amountUsd: priced.opened.amountUsd,
    payTo: priced.opened.payTo,
    ...more,
});

const signerWords = (body: string): string => platformRefusal(body).slice(0, 300);

// One payment past its ledger row: what every step after it needs.
interface Paying {
    readonly deps: PayDeps;
    readonly request: PaidFetchRequest;
    readonly priced: Priced;
    readonly approved: Approved;
    readonly approvalId: string | undefined;
    readonly payer: string | undefined;
    readonly settle: (outcome: PaymentOutcome, facts?: SettledFacts) => Promise<void>;
    readonly receipt: (outcome: "paid" | "failed" | "uncertain", transaction?: string) => void;
}

// The receipt on the card that approved the payment, where a card did.
const receiptOf =
    (priced: Priced, approved: Approved): Paying["receipt"] =>
    (outcome, transaction) => {
        const card = approved.by === "card" ? approved.card : undefined;
        card?.say({
            kind: "payment_receipt",
            requestId: card.requestId,
            outcome,
            amountUsd: priced.opened.amountUsd,
            ...opt("transaction", transaction),
            network: priced.config.network,
        });
    };

const payingOf = (deps: PayDeps, request: PaidFetchRequest, priced: Priced, approved: Approved, rowId: string): Paying => {
    return {
        deps,
        request,
        priced,
        approved,
        approvalId: approved.by === "unasked" ? undefined : approved.approvalId,
        payer: priced.opened.conversationId,
        // After the signature left, a row that cannot be moved on stays pending, which holds against the caps as
        // uncertain does: the answer to the agent is never lost to a ledger write.
        settle: async (outcome, facts) => {
            await deps.ledger
                .settle(rowId, outcome, facts)
                .catch((error: Error) => deps.warn?.(`wallet: ledger row ${rowId} could not be moved to ${outcome}; it stays as it was`, error));
        },
        receipt: receiptOf(priced, approved),
    };
};

// The signer's 428: it wants the owner's approval made on the platform. Its policy is read again next time. A payment
// the daemon judged unasked is held for the owner as one above the cap is, since the platform's policy moved under it.
const approvalRequired = async (paying: Paying, body: string, askOwner: AskOwner): Promise<PaidAnswer> => {
    const { deps, priced, approvalId } = paying;
    deps.signer?.invalidate();
    await paying.settle("refused");
    const words = signerWords(body);
    told(deps, "approvalRequired", paying.payer, factsOf(priced, { reason: words, ...opt("approvalId", approvalId) }));
    if (paying.approved.by === "unasked") {
        const held = await askOwner({
            ...priced,
            decision: { rule: "queue", because: `the wallet's signer asks the owner to approve this payment (${words})`, source: "cap" },
        });
        return isApproved(held) ? pay(deps, paying.request, priced, held, askOwner) : held;
    }
    paying.receipt("failed");
    return refusalAnswer(
        403,
        "approval_required",
        `The wallet's signer needs the owner's approval of this payment, made on the platform, and ${approvalId === undefined ? "their yes did not carry one" : "did not take the one their yes carried"}: ${words}. Nothing was spent.`,
    );
};

// What the platform's signature makes: the retry's header, and the platform's id for the payment where it gave one.
interface SignedPayment {
    readonly header: PaymentHeader;
    readonly paymentId: string | undefined;
}

// How one payment is signed, by its network's family: what its ledger row keeps for reconciling, the ask to the
// platform, and the header the platform's answer makes, undefined where that answer is nothing this sandbox can send.
interface Instrument {
    readonly authorization: SignedAuthorization;
    readonly sign: () => Promise<CliAnswer>;
    readonly signed: (body: string) => SignedPayment | undefined;
}

// Who a signature is asked for: the owner's approval where they made one, and the conversation paying.
interface AskedFor {
    readonly approvalId: string | undefined;
    readonly conversationId: string | undefined;
}

// Base: an EIP-3009 authorization minted here, signed by the platform over its EIP-712 digest.
const evmInstrument = (deps: PayDeps, priced: Priced, asked: AskedFor): Instrument => {
    const { quote, config, opened } = priced;
    const authorization = mintAuthorization(quote, priced.address, (deps.now ?? Date.now)());
    return {
        authorization: { from: authorization.from, nonce: authorization.nonce, validBefore: authorization.validBefore },
        sign: () =>
            deps.sign({
                network: config.network,
                asset: quote.asset,
                domainName: quote.domainName,
                domainVersion: quote.domainVersion,
                authorization,
                amountUsd: opened.amountUsd,
                host: opened.host,
                ...opt("approvalId", asked.approvalId),
                ...opt("conversationId", asked.conversationId),
            }),
        signed: (body) => {
            const signature = WalletSignatureSchema.safeParse(parseJsonOr(body, undefined));
            return signature.success && /^0x[0-9a-fA-F]+$/.test(signature.data.signature)
                ? { header: paymentHeader(quote, authorization, signature.data.signature), paymentId: signature.data.paymentId }
                : undefined;
        },
    };
};

// Solana: the transaction built here, signed by the platform once it has read it back; sent on only where the platform
// signed exactly these bytes. Its row is named by the message's hash, since the transaction's own signature is the
// fee payer's, made after it leaves. A refusal where no transaction can be built: nothing was signed.
const svmInstrument = async (deps: PayDeps, priced: Priced, asked: AskedFor, network: SolanaUsdcNetwork): Promise<Instrument | PaidAnswer> => {
    const { quote, config, opened } = priced;
    const signSvm = deps.signSvm;
    if (signSvm === undefined) {
        return refusalAnswer(409, "no_solana_signer", "This sandbox's link to the platform does not sign Solana payments. Nothing was spent.");
    }
    const transfer = await buildSvmPayment(deps.svmChain ?? publicSvmChain, network, quote, priced.address);
    if ("refusal" in transfer) {
        return refusalAnswer(502, "unpayable", `This Solana payment could not be prepared: ${transfer.refusal}. Nothing was spent.`);
    }
    const { built, lastValidBlockHeight } = transfer;
    const nowS = Math.floor((deps.now ?? Date.now)() / 1000);
    return {
        authorization: { from: priced.address, nonce: built.messageHash, validBefore: String(nowS + SVM_LANDS_WITHIN_S), lastValidBlockHeight: lastValidBlockHeight.toString() },
        sign: () =>
            signSvm({
                network: config.network,
                transaction: built.transaction,
                payTo: quote.payTo,
                amountUsd: opened.amountUsd,
                host: opened.host,
                ...opt("approvalId", asked.approvalId),
                ...opt("conversationId", asked.conversationId),
            }),
        signed: (body) => {
            const signed = WalletSvmSignatureSchema.safeParse(parseJsonOr(body, undefined));
            return signed.success && isSignedAs(signed.data.transaction, built.messageBytes, priced.address)
                ? { header: svmPaymentHeader(quote, signed.data.transaction, priced.address), paymentId: signed.data.paymentId }
                : undefined;
        },
    };
};

// The header the platform's signature makes, or the answer when it gave none this sandbox can send.
const signatureOf = async (paying: Paying, signed: CliAnswer, instrument: Instrument, askOwner: AskOwner): Promise<PaidAnswer | SignedPayment> => {
    const { deps, priced } = paying;
    if (signed.status === 428) {
        return approvalRequired(paying, signed.body, askOwner);
    }
    if (signed.status !== 200) {
        await paying.settle("refused");
        paying.receipt("failed");
        told(deps, "refused", paying.payer, factsOf(priced, { reason: `signer_refused: ${signerWords(signed.body)}` }));
        return refusalAnswer(signed.status === 502 ? 502 : 403, "signer_refused", `The platform declined to sign: ${signed.body.slice(0, 300)}, nothing was spent.`);
    }
    const payment = instrument.signed(signed.body);
    if (payment === undefined) {
        // The signature never reached this sandbox in a form it could send, so nothing can settle it.
        await paying.settle("refused");
        paying.receipt("failed");
        told(deps, "refused", paying.payer, factsOf(priced, { reason: "signer_broken" }));
        return refusalAnswer(502, "signer_broken", "The platform's signing answer was unreadable: nothing was spent.");
    }
    return payment;
};

// What the signer is told of the outcome, where it named the signature (a platform from before names none).
const report = (paying: Paying, paymentId: string | undefined, seen: "settled" | "unknown", transaction?: string): void => {
    if (paymentId === undefined) {
        return;
    }
    const sent = transaction !== undefined && (TX_HASH_RE.test(transaction) || isSolanaSignature(transaction)) ? transaction : undefined;
    void paying.deps.signer
        ?.settle({ paymentId, seen, ...opt("transaction", sent) })
        .catch((error: Error) => paying.deps.warn?.(`wallet: the platform was not told what became of payment ${paymentId}`, error));
};

// The signature left, and the endpoint did not confirm: what became of it is the chain's to say.
const uncertain = async (paying: Paying, paymentId: string | undefined, reason: string, response?: string): Promise<PaidAnswer> => {
    const { opened } = paying.priced;
    await paying.settle("uncertain");
    paying.receipt("uncertain");
    told(paying.deps, "uncertain", paying.payer, factsOf(paying.priced, { paymentId, reason: reason.slice(0, 300) }));
    report(paying, paymentId, "unknown");
    paying.deps.reconcile?.();
    const answered = response === undefined ? "" : ` Response: ${response.slice(0, 300)}`;
    return refusalAnswer(
        502,
        "payment_uncertain",
        `The payment of $${opened.amountUsd} to ${opened.host} may have gone through: ${reason}. ` +
            `The signed payment left this sandbox, so the endpoint, or anyone holding it, can still settle it until it expires within minutes. ` +
            `Do not pay again for this request: it counts against today's caps until its outcome is known, and \`wallet history\` shows that outcome within minutes.${answered}`,
    );
};

// The request again, with the payment: the endpoint's work, and its word on settlement.
const retryPaid = async (paying: Paying, header: PaymentHeader, paymentId: string | undefined): Promise<PaidAnswer> => {
    const { deps, request, priced } = paying;
    let paid: Response;
    let paidBody: string;
    try {
        paid = await (deps.fetchFn ?? fetch)(priced.url, {
            ...requestInitOf(request, { [header.name]: header.value }),
            signal: AbortSignal.any([request.signal, AbortSignal.timeout(RETRY_TIMEOUT_MS)]),
        });
        paidBody = await paid.text();
    } catch (error) {
        return uncertain(paying, paymentId, `the endpoint stopped answering after the payment was sent (${error instanceof Error ? error.message : "network error"})`);
    }
    const settlement = settlementOf(priced.quote, paid.status, paid.headers, paidBody);
    const served = paid.status >= 200 && paid.status < 300 && settlement?.success !== false;
    if (!served) {
        return uncertain(paying, paymentId, settlement?.errorReason ?? `the endpoint answered ${paid.status} to the paid retry`, paidBody);
    }
    await paying.settle("paid", { ...opt("transaction", settlement?.transaction) });
    paying.receipt("paid", settlement?.transaction);
    told(deps, "paid", paying.payer, factsOf(priced, { paymentId, transaction: settlement?.transaction }));
    report(paying, paymentId, "settled", settlement?.transaction);
    return {
        status: paid.status,
        body: paidBody,
        contentType: paid.headers.get("content-type") ?? "application/json",
        paidUsd: priced.opened.amountUsd,
        ...opt("transaction", settlement?.transaction),
    };
};

// Refused before anything was signed: recorded as the gate's own refusals are.
const refusedUnsigned = async (deps: PayDeps, priced: Priced, approved: Approved, answer: PaidAnswer): Promise<PaidAnswer> => {
    await deps.ledger.record(priced.opened, "refused").catch((error: Error) => deps.warn?.("wallet: a refused payment could not be recorded", error));
    receiptOf(priced, approved)("failed");
    told(deps, "refused", priced.opened.conversationId, factsOf(priced, { reason: answer.body.slice(0, 300) }));
    return answer;
};

// The same price on a fresh challenge, where the MPP challenge priced has expired or is about to (the owner's yes can
// come long after the 402): the request asked again unpaid, and the payment goes on only where the endpoint still asks
// the same amount of the same token for the same recipient by the same method. Anything else is refused unsigned.
const unexpired = async (deps: PayDeps, request: PaidFetchRequest, priced: Priced): Promise<Priced | PaidAnswer> => {
    const { quote } = priced;
    const nowMs = (deps.now ?? Date.now)();
    if (quote.mpp?.expiresAtMs === undefined || quote.mpp.expiresAtMs - nowMs > RENEW_MARGIN_MS) {
        return priced;
    }
    const lapsed = "The endpoint's MPP price expired while this payment waited for its approval";
    let probe: Response;
    let probeBody: string;
    try {
        probe = await (deps.fetchFn ?? fetch)(priced.url, { ...requestInitOf(request), signal: AbortSignal.any([request.signal, AbortSignal.timeout(RENEW_TIMEOUT_MS)]) });
        probeBody = await probe.text();
    } catch (error) {
        return refusalAnswer(502, "challenge_expired", `${lapsed}, and it could not be asked again (${error instanceof Error ? error.message : "network error"}): nothing was spent.`);
    }
    const challenge = probe.status === 402 ? parseChallenge(request.url, probe.headers, probeBody, { body: request.body, nowMs }) : undefined;
    const method = quote.mpp.method;
    const fresh =
        challenge?.kind === "quotes"
            ? challenge.quotes.find(
                  (candidate) =>
                      candidate.mpp?.method === method &&
                      candidate.network === quote.network &&
                      candidate.asset === quote.asset &&
                      candidate.payTo === quote.payTo &&
                      candidate.amountAtomic === quote.amountAtomic &&
                      (candidate.mpp.expiresAtMs === undefined || candidate.mpp.expiresAtMs - nowMs > RENEW_MARGIN_MS),
              )
            : undefined;
    return fresh === undefined
        ? refusalAnswer(
              409,
              "challenge_expired",
              `${lapsed}, and asked again the endpoint no longer offers the price the owner approved (${probe.status}): nothing was spent. Make the request again to see its price now.`,
          )
        : { ...priced, quote: fresh };
};

/** Pays one priced request its approval released: row, signature, retry. */
export const pay = async (deps: PayDeps, request: PaidFetchRequest, offered: Priced, approved: Approved, askOwner: AskOwner): Promise<PaidAnswer> => {
    const priced = await unexpired(deps, request, offered);
    if (!("quote" in priced)) {
        return refusedUnsigned(deps, offered, approved, priced);
    }
    const { opened } = priced;
    const asked: AskedFor = { approvalId: approved.by === "unasked" ? undefined : approved.approvalId, conversationId: opened.conversationId };
    const solana = solanaUsdcNetworkOf(priced.config.network);
    const instrument = solana === undefined ? evmInstrument(deps, priced, asked) : await svmInstrument(deps, priced, asked, solana);
    if (!("sign" in instrument)) {
        return refusedUnsigned(deps, priced, approved, instrument);
    }
    // Checked again as the row is written: a payment made beside this one, or while the owner was asked, may have taken
    // what was left under a cap.
    const caps: { over?: OverCap | undefined } = {};
    let rowId: string | undefined;
    try {
        rowId = await deps.ledger.open({ ...opened, auto: approved.by === "unasked" }, instrument.authorization, (rows) => {
            caps.over = priced.overLedgerCaps(rows);
            return caps.over === undefined;
        });
    } catch {
        return refusalAnswer(500, "ledger_unwritable", "The wallet ledger could not be written, so the payment was refused: no spend without a record.");
    }
    if (rowId === undefined) {
        return refusedUnsigned(deps, priced, approved, refusalAnswer(403, caps.over?.type ?? "over_daily_cap", caps.over?.message ?? "Nothing was spent."));
    }
    const paying = payingOf(deps, request, priced, approved, rowId);
    const signed = await signatureOf(paying, await instrument.sign(), instrument, askOwner);
    if (!("header" in signed)) {
        return signed;
    }
    const { paymentId } = signed;
    if (paymentId !== undefined) {
        await paying.settle("pending", { paymentId });
    }
    const protocol = priced.quote.mpp === undefined ? undefined : `mpp/${priced.quote.mpp.method}`;
    told(deps, "signed", paying.payer, factsOf(priced, { paymentId, approval: approved.by, ...opt("approvalId", paying.approvalId), ...opt("protocol", protocol) }));
    return retryPaid(paying, signed.header, paymentId);
};
