import type { WalletConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { atomicToUsd, usdToAtomic, walletUsdcOf } from "@intentic/sandbox-contract/x402";
import { documentRule } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import type { GuardrailDecision } from "@intentic/sandbox-contract/schemas/guardrails";
import type { WalletSignerStatus } from "@intentic/api-contract/ingress";
import type { Context } from "hono";
import type { Services } from "../composition.js";
import type { AppEnv } from "../app-env.js";
import { answerResponse, cliBody } from "../http/cli-answer.js";
import { conversationTainted } from "../guard/turn-taint.js";
import { askDepsOf } from "../conversations/asks/ask-calls.js";
import { opt } from "../opt.js";
import { outOfReachReason, reachAllows } from "../secrets/credential-reach.js";
import { gatedPaidFetch, type PaymentGateDeps } from "./payment-offer.js";
import type { PaidFetchRequest } from "./wallet-pay.js";
import type { SignerView } from "./wallet-signer.js";
import { isOpen, spentTodayAtomic } from "./wallet-ledger.js";
import { usdcBalance } from "./x402.js";
import { defineRawRoutes } from "../http/raw-route-server.js";
import { turnClaimOf, unprovenTurnWords } from "../seams/workload-stamp.js";

/* Wallet routes are scoped to the agent token. */

// The wallet capability: its id (what a conversation's reach names) and its config.
export interface WalletEntry {
    readonly id: string;
    readonly config: WalletConfig;
}

export const walletEntry = async (services: Services): Promise<WalletEntry | undefined> => {
    const entry = (await services.capabilities.list()).find((capability) => capability.kind === "wallet");
    return entry?.kind === "wallet" ? { id: entry.id, config: entry.config } : undefined;
};

// How long a read waits on reconciling the open rows before it answers with what the ledger holds: the pass goes on.
const RECONCILE_WAIT_MS = 8_000;

export const reconciled = async (run: () => Promise<unknown>, failed: (error: Error) => void): Promise<void> => {
    let timer: NodeJS.Timeout | undefined;
    const waited = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, RECONCILE_WAIT_MS);
    });
    try {
        await Promise.race([run().catch(failed), waited]);
    } finally {
        clearTimeout(timer);
    }
};

const paymentsReconciled = (services: Services): Promise<void> =>
    reconciled(services.walletReconcile.run, (error) =>
        services.logger.warn({ err: error }, "wallet: reconciling open payments failed; the read answers from the ledger as it stands"),
    );

// Why this conversation may not spend the wallet: a capability its reach may withhold, what everyone it acts for may
// spend, read live, as every credential exit reads it.
export const walletWithheld =
    (services: Services, entry: WalletEntry | undefined) =>
    async (conversationId: string | undefined): Promise<string | undefined> => {
        if (entry === undefined) {
            return undefined;
        }
        const reach = await services.credentialReach(conversationId);
        return reach.kind === "some" && !reachAllows(reach, "capability", entry.id) ? outOfReachReason(reach, entry.id) : undefined;
    };

// The signer's numbers as `wallet status` prints them: null where it could not say, with why.
const signerSummary = (view: SignerView) => {
    if (view.kind !== "known") {
        return { signer: null, signerNote: view.kind === "old" ? "the platform does not report its signer's numbers" : view.reason };
    }
    const { unaskedMaxUsd, perPaymentMaxUsd, dailyCapUsd, spentTodayUsd, allowHosts, denyHosts, requirePasskey } = view.status;
    return { signer: { unaskedMaxUsd, perPaymentMaxUsd, dailyCapUsd, spentTodayUsd, allowHosts, denyHosts, requirePasskey } };
};

// What goes through with nobody asked: up to the owner's cap while the guardrail allows, and never above what the
// signer releases without their approval.
const unaskedUpTo = (rule: GuardrailDecision["rule"], paymentCapUsd: string, signer: WalletSignerStatus | undefined): string | undefined => {
    if (rule !== "allow") {
        return undefined;
    }
    return signer !== undefined && usdToAtomic(signer.unaskedMaxUsd) < usdToAtomic(paymentCapUsd) ? signer.unaskedMaxUsd : paymentCapUsd;
};

// The balance: the signer's, else the chain's where the wallet has an address on a network this daemon reads.
const balanceOf = async (config: WalletConfig, signer: WalletSignerStatus | undefined): Promise<string | undefined> => {
    if (signer?.balanceUsd !== undefined) {
        return signer.balanceUsd;
    }
    const network = walletUsdcOf(config.network);
    if (network === undefined || config.address === undefined || config.address === "") {
        return undefined;
    }
    const balance = await usdcBalance(network, config.address);
    return balance === undefined ? undefined : atomicToUsd(balance);
};

// `wallet status` for a connected wallet: its policy, the guardrail and the signer that bound it, and today's meter.
const statusOf = async (services: Services, config: WalletConfig) => {
    await paymentsReconciled(services);
    const { guardrails } = await services.guardrails.read();
    const rows = await services.walletLedger.all();
    const spent = spentTodayAtomic(rows, Date.now(), usdToAtomic);
    const cap = usdToAtomic(config.dailyCapUsd);
    // The signer's own numbers, which bound what this sandbox's copy says (payment-offer.ts).
    const view = await services.walletSigner.status(config.network);
    const signer = view.kind === "known" ? view.status : undefined;
    const rule = documentRule(guardrails, "payments").rule;
    const summary = signerSummary(view);
    return {
        connected: true,
        address: config.address ?? null,
        network: config.network,
        networkLabel: walletUsdcOf(config.network)?.label ?? config.network,
        ...opt("balanceUsd", await balanceOf(config, signer)),
        policy: {
            perPaymentMaxUsd: config.perPaymentMaxUsd,
            dailyCapUsd: config.dailyCapUsd,
            ...opt("allow", config.allow),
            ...opt("deny", config.deny),
        },
        // What decides a payment within those ceilings: the owner's guardrail for `payments` as a whole, the cap up to
        // which an allowed payment goes through unasked, and what one conversation may spend in a day.
        guardrail: { rule, paymentCapUsd: guardrails.paymentCapUsd, ...opt("paymentConversationCapUsd", guardrails.paymentConversationCapUsd) },
        // The platform's signer, which holds the key and has the last word: null where it could not say (a platform
        // from before 2026-12-21, or one not reached now), with why.
        signer: summary.signer,
        ...opt("signerNote", summary.signerNote),
        ...opt("unaskedUpToUsd", unaskedUpTo(rule, guardrails.paymentCapUsd, signer)),
        spentTodayUsd: atomicToUsd(spent),
        remainingTodayUsd: atomicToUsd(spent >= cap ? 0n : cap - spent),
        openPayments: rows.filter((row) => isOpen(row.outcome)).length,
    };
};

// What the payment gate is handed for one `wallet fetch`.
const paymentDeps = (services: Services, entry: WalletEntry | undefined): PaymentGateDeps => ({
    wallet: async () => entry?.config,
    ledger: services.walletLedger,
    sign: (request) => services.walletSigner.sign(request),
    signSvm: (request) => services.walletSigner.signSvm(request),
    signer: services.walletSigner,
    ...askDepsOf(() => services),
    tainted: conversationTainted,
    guardrails: services.guardrails,
    // Only where people sign in: a loopback daemon's replies carry nobody, and its one person answers.
    ...(services.auth !== undefined ? { ownerEmail: services.ownerEmail } : {}),
    withheld: walletWithheld(services, entry),
    audit: (event) => services.audit.record(event),
    reconcile: () => services.walletReconcile.kick(),
    warn: (message, error) => services.logger.warn({ err: error }, message),
});

// The body as cliBody parsed it: still the CLI's words, every field read and checked below.
type CliBody = Exclude<Awaited<ReturnType<typeof cliBody>>, Response>;

// What a CLI's `fetch` asks for, its optional fields read loosely (one of the wrong type is one not given), or the
// refusal to answer with. The conversation the card goes to and whose taint is read is believed only with its turn's
// proof: a name without it is refused rather than spend as that conversation, and naming none asks the owner
// (payment-offer.ts).
const paidFetchRequestOf = (c: Context<AppEnv>, body: CliBody): PaidFetchRequest | Response => {
    const { url, method, body: payload, contentType, maxUsd, why } = body;
    if (typeof url !== "string" || url === "") {
        return c.json({ error: { type: "invalid_request", message: "`url` names the endpoint to fetch (and pay, if it asks)" } }, 400);
    }
    const claim = turnClaimOf((name) => c.req.header(name));
    if (claim.kind === "unproven") {
        return c.json({ error: { type: "unproven", message: unprovenTurnWords(claim.named) } }, 403);
    }
    return {
        url,
        method: typeof method === "string" && method !== "" ? method.toUpperCase() : "GET",
        body: typeof payload === "string" ? payload : undefined,
        contentType: typeof contentType === "string" ? contentType : undefined,
        maxUsd: typeof maxUsd === "string" && maxUsd !== "" ? maxUsd : undefined,
        why: typeof why === "string" && why !== "" ? why : undefined,
        conversationId: claim.kind === "proven" ? claim.conversationId : undefined,
        signal: c.req.raw.signal,
    };
};

const createWalletRoutes = (services: Services) => ({
    status: async (c: Context<AppEnv>): Promise<Response> => {
        const entry = await walletEntry(services);
        if (entry === undefined) {
            return c.json({
                connected: false,
                hint: 'No wallet is connected. Only the owner can connect one: `capabilities request wallet --why "..."` asks them.',
            });
        }
        return c.json(await statusOf(services, entry.config));
    },
    fetch: async (c: Context<AppEnv>): Promise<Response> => {
        const body = await cliBody(c, "fetch", '{"url":"https://…", …}');
        if (body instanceof Response) {
            return body;
        }
        const asked = paidFetchRequestOf(c, body);
        if (asked instanceof Response) {
            return asked;
        }
        const answer = await gatedPaidFetch(paymentDeps(services, await walletEntry(services)), asked);
        // The receipt facts ride headers so the CLI can print data on stdout and the receipt on stderr.
        return answerResponse(c, answer, {
            ...opt("x-intentic-paid-usd", answer.paidUsd),
            ...opt("x-intentic-paid-tx", answer.transaction),
        });
    },
    history: async (c: Context<AppEnv>): Promise<Response> => {
        await paymentsReconciled(services);
        const rows = await services.walletLedger.all();
        return c.json({ payments: rows.slice(-50).toReversed() });
    },
});

// The wallet surface: `status`/`history` are reads, `fetch` is the one door money leaves through.
// It parses the endpoint's x402 or MPP challenge, checks the owner's policy and the signer's, parks non-standing spend on an
// approval card, and has the platform sign; the key never enters this container. Both reads first close what they can
// of the payments still open (wallet-reconcile.ts).
export const walletRawRoutes = defineRawRoutes((services: Services) => {
    const walletRoutes = createWalletRoutes(services);
    return {
        "GET /wallet/status": walletRoutes.status,
        "POST /wallet/fetch": walletRoutes.fetch,
        "GET /wallet/history": walletRoutes.history,
    };
});
