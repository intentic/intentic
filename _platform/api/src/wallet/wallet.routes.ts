import { errorMessage } from "@intentic/base/errors";
import type { IngressBody, IngressRouteName, WalletPaymentRow } from "@intentic/api-contract/ingress";
import type { PrismaClient } from "@intentic/prisma";
import { walletApprovalDigest } from "@intentic/sandbox-contract/protocol/wallet/wallet-approval";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { type UsdcNetwork, usdcNetworkOf, usdToAtomic, WALLET_USDC, walletUsdcOf } from "@intentic/sandbox-contract/x402";
import { type Context, type Env, Hono } from "hono";
import type { Logger } from "pino";
import type { Config } from "../config.js";
import { type IngressKit, ingressServer } from "../ingress.js";
import { type ChainReader, chainReader } from "./wallet-chain.js";
import { type CustodyGateway, custodyGateway, type TransferAuthorization, type TypedData, transferTypedData, walletEnabled } from "./wallet-custody.js";
import { paymentRowOf, paymentSelect, paymentsOf, pendingSelect, readPayment, signerStatusOf } from "./wallet-ledger.js";
import { type Minted, type MintRequest, mintPayment, SignRefused, unmint } from "./wallet-mint.js";
import { catchUpWallet } from "./wallet-reconcile.js";
import { gatePayment, policyHost } from "./wallet-rules.js";
import { signSvmPayment } from "./wallet-svm.js";
import { ensureWallet, type WalletRow, walletSelect } from "./wallet-store.js";

/* These routes enforce the wallet release policy for sandbox agents. Since 2026-12-21 the whole policy: the caps, the
 * deny and allow lists and the owner's approvals (wallet-rules.ts), each read from this database, never from the sandbox. */

// The chains this signer mints on, USDC only: every signature is a fixed-amount transfer of the token the caps are written in.
const SIGNED_NETWORKS = WALLET_USDC.map(({ network }) => network).join(`, `);

// Validity ceiling: a signature is a bearer instrument until it expires; too long is refused, never trimmed.
const MAX_VALIDITY_S = 600;

export interface WalletCaller {
    readonly ownerId: string;
    readonly sandboxId: string;
}

/* A route only a sandbox calls, handed who asks and its body as the route's schema reads it. 404, not 401, for an unknown
 * token, so neither a probe nor a disabled feature (`off`, why it is) learns which part was wrong; `shape` answers a body
 * that does not parse. */
export const walletDoor =
    <E extends Env>(app: Hono<E>, prisma: PrismaClient, off: string | undefined) =>
    <K extends IngressRouteName>(
        name: K,
        shape: string,
        handler: (c: Context<E>, kit: IngressKit<K>, caller: WalletCaller, body: IngressBody<K>) => Promise<Response>,
    ): void =>
        ingressServer(app, `/wallet`)(name, async (c, kit) => {
            if (off !== undefined) {
                return kit.refuse(404, off);
            }
            const token = kit.connectToken;
            const sandbox = token === undefined ? null : await prisma.sandbox.findUnique({ where: { tokenDigest: sha256Hex(token) }, select: { id: true, ownerId: true } });
            if (sandbox === null) {
                return kit.refuse(404, `unknown sandbox`);
            }
            const body = await kit.body();
            return body === undefined ? kit.refuse(400, shape) : handler(c, kit, { ownerId: sandbox.ownerId, sandboxId: sandbox.id }, body);
        });

export interface WalletDeps {
    readonly config: Config;
    readonly prisma: PrismaClient;
    // Injectable so tests drive ensure/sign without a real custody provider or chain.
    readonly custody?: CustodyGateway;
    readonly chain?: ChainReader;
    readonly now?: () => Date;
}

// Why this authorization is not one the wallet's owner would sign whatever their approvals, or undefined.
const authorizationRefusal = (
    body: { readonly asset: string; readonly amountUsd: string; readonly authorization: TransferAuthorization },
    known: UsdcNetwork,
    wallet: WalletRow,
    at: Date,
): { readonly status: 400 | 403; readonly message: string } | undefined => {
    const { amountUsd, authorization } = body;
    // Checked against this table, not the caller's claim; another contract is what a compromised sandbox wants.
    if (body.asset.toLowerCase() !== known.asset.toLowerCase()) {
        return { status: 400, message: `this platform signs USDC transfers only (${known.asset} on ${known.network})` };
    }
    // `from` is the only field deciding whose money moves; a mismatch means signing for somebody else.
    if (authorization.from.toLowerCase() !== wallet.address.toLowerCase()) {
        return { status: 403, message: `the authorization does not spend this account's wallet` };
    }
    // Stated amount and the authorization's actual value must agree: caps check the former, money follows the latter.
    const value = BigInt(authorization.value);
    if (value !== usdToAtomic(amountUsd)) {
        return { status: 400, message: `the stated amount and the authorization's value disagree` };
    }
    if (value <= 0n) {
        return { status: 400, message: `nothing to sign: the authorization moves no value` };
    }
    const validity = Number(authorization.validBefore) - Number(authorization.validAfter);
    if (validity <= 0 || validity > MAX_VALIDITY_S) {
        return { status: 400, message: `the authorization's validity window must be positive and at most ${MAX_VALIDITY_S}s` };
    }
    if (Number(authorization.validBefore) * 1000 <= at.getTime()) {
        return { status: 400, message: `the authorization has already expired` };
    }
    if (value > usdToAtomic(wallet.perPaymentMaxUsd)) {
        return { status: 403, message: `$${amountUsd} is over this wallet's per-payment ceiling of $${wallet.perPaymentMaxUsd}` };
    }
    return undefined;
};

// The custody provider's signature over a minted row; a refusal drops the row and gives its approval back.
const signMinted = async (
    prisma: PrismaClient,
    custody: CustodyGateway,
    signing: { readonly wallet: WalletRow; readonly typedData: TypedData; readonly minted: Minted },
    logger: Logger,
): Promise<{ readonly ok: true; readonly signature: string } | { readonly ok: false; readonly message: string }> => {
    try {
        return { ok: true, signature: await custody.signTypedData(signing.wallet.providerWalletId, signing.typedData, signing.minted.paymentId) };
    } catch (error) {
        await unmint(prisma, signing.minted, logger);
        logger.warn({ err: error }, `wallet sign failed`);
        return { ok: false, message: errorMessage(error) };
    }
};

// The payment's row, written under the policy in one transaction (wallet-mint.ts), or the refusal to answer instead. A
// signature past its window may still hold the day's cap, so the chain says first whether it settled or lapsed.
const mint = async (
    deps: { readonly prisma: PrismaClient; readonly chain: ChainReader },
    request: MintRequest,
    logger: Logger,
): Promise<Minted | { readonly status: 403 | 409 | 428 | 503; readonly message: string }> => {
    try {
        await catchUpWallet(deps.prisma, deps.chain, logger, request.wallet.id, `overdue`, request.now);
        return await mintPayment(deps.prisma, request);
    } catch (error) {
        if (error instanceof SignRefused) {
            return { status: error.status, message: error.message };
        }
        // A database that fails is not a cap that refused: the sandbox relays a 403 as policy, and nobody would look further.
        logger.error({ err: error, walletId: request.wallet.id }, `wallet sign: the daily cap could not be checked`);
        return { status: 503, message: `the daily cap could not be checked; nothing was signed, try again` };
    }
};

/* WHAT BECAME OF A SIGNATURE (2026-12-21). The daemon's report adds the transaction hash and hastens the read; only the
 * chain moves the row (wallet-ledger.ts readPayment). A chain that cannot be read leaves the row as it was, for the next
 * read of the wallet (wallet-reconcile.ts). Undefined for a payment that is not the account's. */
const settleReport = async (
    prisma: PrismaClient,
    chain: ChainReader,
    logger: Logger,
    ownerId: string,
    report: { readonly paymentId: string; readonly seen: string; readonly transaction?: string | undefined },
    now: Date,
): Promise<WalletPaymentRow | undefined> => {
    const row = await prisma.walletPayment.findFirst({ where: { id: report.paymentId, userId: ownerId }, select: { ...pendingSelect, status: true, transaction: true } });
    if (row === null) {
        return undefined;
    }
    // A hex hash in one case; a Solana signature as it came, its case being part of it.
    const reported = report.transaction?.startsWith(`0x`) === true ? report.transaction.toLowerCase() : report.transaction;
    if (report.seen === `settled` && reported !== undefined && row.transaction === null) {
        await prisma.walletPayment.update({ where: { id: row.id }, data: { transaction: reported } });
    }
    if (row.status === `signed`) {
        // A Solana row is looked up by the transaction just reported, which the chain then checks against its message.
        await readPayment(prisma, chain, { ...row, transaction: row.transaction ?? reported ?? null }, now).catch((error: Error) =>
            logger.info({ err: error, paymentId: row.id }, `wallet settle: the chain could not be read; the next read of the wallet asks again`),
        );
    }
    return paymentRowOf(await prisma.walletPayment.findUniqueOrThrow({ where: { id: row.id }, select: paymentSelect }));
};

type WalletEnv = { Variables: { logger: Logger } };

export const walletHttpRoutes = ({ config, prisma, custody, chain = chainReader(), now = () => new Date() }: WalletDeps) => {
    const app = new Hono<WalletEnv>();
    const door = walletDoor(app, prisma, walletEnabled(config) ? undefined : `wallet signing is not enabled on this platform`);
    const gateway = (): CustodyGateway => custody ?? custodyGateway(config);

    /* The ensure route returns an address and does not set spending caps. */
    door(`walletEnsure`, `the ensure body must be {"network":"eip155:…"}`, async (c, kit, caller, { network }) => {
        const usdc = walletUsdcOf(network);
        if (usdc === undefined) {
            return kit.refuse(400, `this platform signs USDC on ${SIGNED_NETWORKS} only`);
        }
        if (usdc.family === `svm` && gateway().signSolanaTransaction === undefined) {
            return kit.refuse(400, `this platform's custody provider holds no Solana accounts (WALLET_CUSTODY_PROVIDER=cdp does)`);
        }
        try {
            const wallet = await ensureWallet(prisma, gateway(), caller.ownerId, network);
            return kit.answer({ address: wallet.address });
        } catch (error) {
            c.get(`logger`).warn({ err: error }, `wallet ensure failed`);
            return kit.refuse(502, errorMessage(error));
        }
    });

    // One signature over one fully-specified transfer; everything is checked against this database, never against what
    // the caller asserted. The caller's numbers are only ever used to refuse.
    door(`walletSign`, `the sign body must carry a network, asset, EIP-712 domain, amount, host and authorization`, async (c, kit, caller, parsed) => {
        const { network, domainName, domainVersion, amountUsd, authorization } = parsed;
        const host = policyHost(parsed.host);
        const known = usdcNetworkOf(network);
        if (known === undefined) {
            const solana = walletUsdcOf(network)?.family === `svm`;
            return kit.refuse(400, solana ? `a Solana payment is a transaction, signed at /wallet/sign-svm` : `this platform signs USDC on ${SIGNED_NETWORKS} only`);
        }
        const wallet = await prisma.wallet.findUnique({ where: { userId_network: { userId: caller.ownerId, network } }, select: walletSelect });
        if (wallet === null) {
            return kit.refuse(404, `no wallet exists for this account on ${network}`);
        }
        const at = now();
        const refusal = authorizationRefusal(parsed, known, wallet, at);
        if (refusal !== undefined) {
            return kit.refuse(refusal.status, refusal.message);
        }
        const value = BigInt(authorization.value);
        const gate = gatePayment(wallet, host, value);
        if (gate.kind === `deny`) {
            return kit.refuse(403, gate.reason);
        }

        const minted = await mint(
            { prisma, chain },
            {
                wallet,
                userId: caller.ownerId,
                kind: `x402`,
                amountUsd,
                host,
                authorization,
                approvalNeeded: gate.kind === `approval` ? gate.reason : undefined,
                approvalId: parsed.approvalId,
                // The subject an approval of this payment names: what the card showed, recomputed from what is signed.
                digest: walletApprovalDigest({ kind: `payment`, network, payTo: authorization.to, amountUsd, host }),
                capped: true,
                sandboxId: caller.sandboxId,
                conversationId: parsed.conversationId,
                now: at,
            },
            c.get(`logger`),
        );
        if (!(`paymentId` in minted)) {
            return kit.refuse(minted.status, minted.message);
        }

        const typedData = transferTypedData(known, { name: domainName, version: domainVersion }, authorization);
        const signed = await signMinted(prisma, gateway(), { wallet, typedData, minted }, c.get(`logger`));
        return signed.ok ? kit.answer({ signature: signed.signature, paymentId: minted.paymentId }) : kit.refuse(502, signed.message);
    });

    // (2026-12-21) One Solana payment: its transaction checked against the stated payment, then the same rules (wallet-svm.ts).
    door(`walletSignSvm`, `the sign-svm body must carry a network, the unsigned transaction, the recipient, amount and host`, async (c, kit, caller, parsed) => {
        const logger = c.get(`logger`);
        const answer = await signSvmPayment(
            { prisma, custody: gateway(), chain, logger, now: now(), mint: (request) => mint({ prisma, chain }, request, logger) },
            caller,
            parsed,
        );
        return answer.ok ? kit.answer({ transaction: answer.transaction, paymentId: answer.paymentId }) : kit.refuse(answer.status, answer.message);
    });

    door(`walletSettle`, `the settle body must be {"paymentId", "seen": "settled"|"unknown", "transaction"?}`, async (c, kit, caller, report) => {
        const row = await settleReport(prisma, chain, c.get(`logger`), caller.ownerId, report, now());
        return row === undefined ? kit.refuse(404, `no payment ${report.paymentId} of this account`) : kit.answer(row);
    });

    door(`walletPayments`, `the payments body must be {"network", "ids"?, "limit"?}`, async (c, kit, caller, { network, ids, limit }) => {
        const wallet = await prisma.wallet.findUnique({ where: { userId_network: { userId: caller.ownerId, network } }, select: { id: true } });
        if (wallet === null) {
            return kit.answer({ payments: [] });
        }
        await catchUpWallet(prisma, chain, c.get(`logger`), wallet.id, `open`, now());
        return kit.answer({ payments: await paymentsOf(prisma, { userId: caller.ownerId, walletId: wallet.id, ids, limit }) });
    });

    door(`walletStatus`, `the status body must be {"network":"eip155:…"}`, async (c, kit, caller, { network }) => {
        const wallet = await prisma.wallet.findUnique({ where: { userId_network: { userId: caller.ownerId, network } }, select: walletSelect });
        if (wallet === null) {
            return kit.refuse(404, `no wallet exists for this account on ${network}`);
        }
        await catchUpWallet(prisma, chain, c.get(`logger`), wallet.id, `overdue`, now());
        return kit.answer(await signerStatusOf(prisma, chain, wallet, now()));
    });

    return app;
};
