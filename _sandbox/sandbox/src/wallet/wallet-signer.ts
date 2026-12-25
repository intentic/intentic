import {
    type WalletPaymentRow,
    WalletPaymentsSchema,
    type WalletSettleBody,
    type WalletSignBody,
    type WalletSignSvmBody,
    type WalletSignerStatus,
    WalletSignerStatusSchema,
} from "@intentic/api-contract/ingress";
import { parseJsonOr } from "@intentic/base/json";
import { z } from "zod";
import type { Config } from "../env.config.js";
import type { CliAnswer } from "../http/cli-answer.js";
import { callPlatform } from "../system/platform-relay.js";

/* The signer relay exposes only the wallet address to the daemon. */

// POST /wallet/ensure, create-or-return the owner's wallet for `network`. Answers {address} or a refusal
// sentence (no platform, wallet signing not enabled there, secrets key unset).
export const relayWalletEnsure = (config: Config, network: string): Promise<CliAnswer> =>
    callPlatform(config, { route: "walletEnsure", input: { network }, unreached: "nothing was charged" });

// The platform's refusal in its own words: `{error: "..."}`, `{error: {message}}` or the body as it came, cut short.
const RefusalSchema = z.object({ error: z.union([z.string(), z.object({ message: z.string() }).transform((error) => error.message)]) });
export const platformRefusal = (body: string): string => RefusalSchema.safeParse(parseJsonOr(body, undefined)).data?.error ?? body.slice(0, 300);

// The EIP-712 domain off the challenge, relayed so the platform signs what the facilitator will check, and the amount
// and host for the platform's own ledger row: what this payment was, in the owner's terms. (2026-12-21) With the owner's
// approval of it where they made one, and the conversation asking, for their history.
export type SignRequest = WalletSignBody;

// POST /wallet/sign: one EIP-712 signature over one EIP-3009 transferWithAuthorization; answers `{signature, paymentId?}`
// or the platform's refusal, relayed verbatim: 428 `approval_required: …` where the owner's approval is needed and absent.
const relayWalletSign = (config: Config, request: SignRequest): Promise<CliAnswer> =>
    callPlatform(config, { route: "walletSign", input: request, unreached: "nothing was charged" });

// (2026-12-21) POST /wallet/sign-svm: one Solana payment transaction, built in this sandbox, which the platform reads
// back and signs as the wallet; answers `{transaction, paymentId}` (the transaction with the wallet's signature in) or
// the platform's refusal, as /wallet/sign does. 404 is a platform from before Solana.
const relayWalletSignSvm = (config: Config, request: WalletSignSvmBody): Promise<CliAnswer> =>
    callPlatform(config, { route: "walletSignSvm", input: request, unreached: "nothing was charged" });

/* THE PLATFORM'S WORD ON THE WALLET (2026-12-21). The wallet card in the workspace is agent-writable, so nothing a payment
 * decides may rest on it alone: what the signer will release unasked, and which hosts it allows or denies, are read from
 * the platform (ingress `walletStatus`), the one place the owner's numbers cannot be rewritten from inside the sandbox. */

// What the signer said of the wallet: its numbers, or that it predates the route (404: decide by the sandbox's own
// policy, as before), or that it could not be asked now.
export type SignerView =
    | { readonly kind: "known"; readonly status: WalletSignerStatus }
    | { readonly kind: "old" }
    | { readonly kind: "unknown"; readonly reason: string };

// What became of signatures, as the platform keeps them; undefined where it cannot say (a platform before the route,
// unreachable, an answer that does not parse).
export type SignerPayments = (network: string, ids: readonly string[]) => Promise<readonly WalletPaymentRow[] | undefined>;

export interface WalletSigner {
    // Read through a short cache, so a burst of payments asks once.
    readonly status: (network: string) => Promise<SignerView>;
    // Forgets the cached status: the signer just answered 428, so what it allows changed.
    readonly invalidate: () => void;
    readonly sign: (request: SignRequest) => Promise<CliAnswer>;
    readonly signSvm: (request: WalletSignSvmBody) => Promise<CliAnswer>;
    // What the daemon saw after its paid retry; never fails the caller.
    readonly settle: (body: WalletSettleBody) => Promise<void>;
    readonly payments: SignerPayments;
}

// Long enough that one turn's payments ask once, short enough that an owner's change on the platform holds within a
// minute even where no 428 tells the daemon first.
const SIGNER_STATUS_TTL_MS = 30_000;

// The platform's answer to a route this build added, read by its schema: the parsed value, `old` for a platform that
// does not have the route, or why it could not be read.
const answerOf = <T>(answer: CliAnswer, schema: z.ZodType<T>): { readonly value: T } | "old" | { readonly reason: string } => {
    if (answer.status === 404) {
        return "old";
    }
    if (answer.status !== 200) {
        return { reason: `the platform answered ${answer.status}: ${answer.body.slice(0, 200)}` };
    }
    const parsed = schema.safeParse(parseJsonOr(answer.body, undefined));
    return parsed.success ? { value: parsed.data } : { reason: "the platform's answer could not be read" };
};

export const createWalletSigner = (config: Config, now: () => number = Date.now): WalletSigner => {
    const cached = new Map<string, { readonly view: SignerView; readonly at: number }>();
    return {
        status: async (network) => {
            const kept = cached.get(network);
            if (kept !== undefined && now() - kept.at < SIGNER_STATUS_TTL_MS) {
                return kept.view;
            }
            const answer = await callPlatform(config, { route: "walletStatus", input: { network }, unreached: "nothing was charged" });
            const read = answerOf(answer, WalletSignerStatusSchema);
            const view: SignerView = read === "old" ? { kind: "old" } : "value" in read ? { kind: "known", status: read.value } : { kind: "unknown", reason: read.reason };
            // Only what the platform said is kept: a failed read is asked again on the next payment.
            if (view.kind !== "unknown") {
                cached.set(network, { view, at: now() });
            }
            return view;
        },
        invalidate: () => cached.clear(),
        sign: (request) => relayWalletSign(config, request),
        signSvm: (request) => relayWalletSignSvm(config, request),
        settle: async (body) => {
            await callPlatform(config, { route: "walletSettle", input: body, unreached: "nothing was reported" });
        },
        payments: async (network, ids) => {
            const answer = await callPlatform(config, { route: "walletPayments", input: { network, ids: [...ids] }, unreached: "nothing was read" });
            const read = answerOf(answer, WalletPaymentsSchema);
            return read !== "old" && "value" in read ? read.value.payments : undefined;
        },
    };
};
