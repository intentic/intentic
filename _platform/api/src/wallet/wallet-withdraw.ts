import type { WalletPaymentRow } from "@intentic/api-contract/ingress";
import type { PrismaClient } from "@intentic/prisma";
import { assembleSvm, buildSvmWithdrawal, isWalletKey, signatureOf } from "@intentic/sandbox-contract/protocol/solana/svm-withdraw";
import { base58Encode, type BuiltSvmTransfer, isSolanaAddress } from "@intentic/sandbox-contract/protocol/solana/x402-svm";
import { type SvmSimulationFailure, usdcAccountOf } from "@intentic/sandbox-contract/protocol/solana/x402-svm-chain";
import { walletApprovalDigest } from "@intentic/sandbox-contract/protocol/wallet/wallet-approval";
import { atomicToUsd, normalizeUsd, type SolanaUsdcNetwork, solanaUsdcNetworkOf, usdcNetworkOf, usdToAtomic } from "@intentic/sandbox-contract/x402";
import { ORPCError } from "@orpc/server";
import { randomBytes } from "node:crypto";
import type { Logger } from "pino";
import type { ChainReader } from "./wallet-chain.js";
import { type CustodyGateway, type TransferAuthorization, transferTypedData } from "./wallet-custody.js";
import { paymentRowOf, paymentSelect } from "./wallet-ledger.js";
import { type Minted, mintPayment, SignRefused, unmint } from "./wallet-mint.js";
import { type WalletRow, walletSelect } from "./wallet-store.js";
import { LANDING_ESTIMATE_MS } from "./wallet-svm.js";

/* MONEY LEAVING THE WALLET FOR AN ADDRESS OF THE OWNER'S (2026-12-21). Released only by an approval of exactly this
 * withdrawal (network, address, amount), made over the owner's session and, where the wallet asks, their pinned passkey.
 * The member's account signs an EIP-3009 transferWithAuthorization to the address, the same instrument an x402 payment
 * is, and the custody provider's relayer puts it on chain paying the gas (wallet-cdp.ts); a provider with no relayer
 * refuses. The row is a `withdraw`-kind payment the chain settles like any other, and it never counts against the day's
 * agent cap: it is the owner's own money, moved by the owner.
 *
 * (2026-12-21) ON SOLANA the same approval releases it and the same row records it. The member's account holds no SOL,
 * so the platform's Solana relayer (CDP_SOLANA_RELAYER_NAME) pays: the platform builds one TransferChecked from the
 * wallet's USDC account to the address's, making that account first where it has none (the relayer paying its rent;
 * sandbox-contract protocol/solana/svm-withdraw.ts), on a blockhash of its own RPC's, and tries it unsigned. Then the
 * member's account signs as the transfer's authority and the relayer as its fee payer, each through the custody
 * provider, and the platform sends it through its own RPC. CDP's send signs and sends in one, choosing the blockhash
 * itself, so the message that lands might not be the one approved and recorded; it is not used (wallet-cdp.ts). The row
 * is keyed by the message's hash and ends at the blockhash's last valid height, as an x402 payment on Solana is
 * (wallet-svm.ts), so the same catch-up settles or expires it. */

const HEX_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const VALIDITY_S = 600;

export interface WithdrawRequest {
    readonly network: string;
    readonly to: string;
    readonly amountUsd: string;
    readonly approvalId: string;
}

export interface WithdrawDeps {
    readonly prisma: PrismaClient;
    readonly custody: CustodyGateway;
    readonly chain: ChainReader;
    readonly logger: Logger;
    readonly now: Date;
}

const mintOrRefuse = async (deps: WithdrawDeps, request: Parameters<typeof mintPayment>[1]): Promise<Minted> => {
    try {
        return await mintPayment(deps.prisma, request);
    } catch (error) {
        if (error instanceof SignRefused) {
            throw new ORPCError(error.status === 409 ? `CONFLICT` : `FORBIDDEN`, { message: error.message });
        }
        deps.logger.error({ err: error }, `wallet withdraw: the payment row could not be written`);
        throw new ORPCError(`SERVICE_UNAVAILABLE`, { message: `the withdrawal could not be recorded; nothing moved, try again` });
    }
};

// What the wallet holds, refusing a withdrawal of more; a chain that cannot be read refuses too, rather than spend gas
// on a transfer that would revert.
const assertHeld = async (deps: WithdrawDeps, network: string, address: string, value: bigint): Promise<void> => {
    const held = await deps.chain.balance(network, address).catch((error: Error) => {
        deps.logger.warn({ err: error }, `wallet withdraw: the balance could not be read`);
        throw new ORPCError(`SERVICE_UNAVAILABLE`, { message: `the wallet's balance could not be read off the chain; nothing moved, try again` });
    });
    if (held < value) {
        throw new ORPCError(`BAD_REQUEST`, { message: `the wallet holds $${atomicToUsd(held)}, less than the $${atomicToUsd(value)} asked` });
    }
};

// Why `to` is no address of the owner's to send this wallet's USDC to, or undefined where it is one.
const destinationProblem = (known: SolanaUsdcNetwork, wallet: string, to: string): string | undefined => {
    if (!isSolanaAddress(to)) {
        return `${to} is not a Solana address (base58 of a 32-byte key)`;
    }
    if (to === wallet) {
        return `that is the wallet's own address`;
    }
    if (to === usdcAccountOf(known, wallet)) {
        return `that is the wallet's own USDC account`;
    }
    if (!isWalletKey(to)) {
        // USDC sent "to" a token account would land in an account owned by that token account, which no key signs for.
        return `${to} is an address a program derived (a token account is one), not a wallet's: give the address of the wallet the USDC should reach`;
    }
    return undefined;
};

// The chain's answer to the unsigned withdrawal, as the refusal it is: the relayer's SOL is the operator's to fix.
const refuseTrial = (failure: SvmSimulationFailure, feePayer: string): never => {
    if (failure.feePayer) {
        throw new ORPCError(`PRECONDITION_FAILED`, {
            message: `the platform's Solana relayer (${feePayer}) holds too little SOL to pay this withdrawal's fee and the recipient's USDC account (${failure.error}); the operator tops it up, and nothing moved`,
        });
    }
    throw new ORPCError(`BAD_REQUEST`, { message: `Solana would refuse this withdrawal (${failure.error}${failure.log === undefined ? `` : `: ${failure.log}`}); nothing moved` });
};

interface PlannedWithdrawal {
    readonly built: BuiltSvmTransfer;
    readonly lastValidBlockHeight: bigint;
}

// The withdrawal built on a blockhash of the platform's own RPC and tried unsigned, so a transfer the chain would refuse
// is refused before anything is signed or any approval spent.
const planOnSolana = async (deps: WithdrawDeps, known: SolanaUsdcNetwork, plan: { owner: string; feePayer: string; to: string; amount: bigint }): Promise<PlannedWithdrawal> => {
    const unreadable = (error: Error): never => {
        deps.logger.warn({ err: error }, `wallet withdraw: the Solana chain could not be read`);
        throw new ORPCError(`SERVICE_UNAVAILABLE`, { message: `the Solana chain could not be read to build the withdrawal; nothing moved, try again` });
    };
    const recent = await deps.chain.svmBlockhash(known.network).catch(unreadable);
    const built = buildSvmWithdrawal({ ...plan, mint: known.asset, decimals: known.decimals, blockhash: recent.blockhash });
    const failure = await deps.chain.svmSimulate(known.network, built.transaction).catch(unreadable);
    if (failure !== undefined) {
        refuseTrial(failure, plan.feePayer);
    }
    return { built, lastValidBlockHeight: recent.lastValidBlockHeight };
};

interface SignedWithdrawal {
    // The wire transaction, base64, both signatures in place.
    readonly wire: string;
    // Its id on chain: the fee payer's signature, base58.
    readonly id: string;
}

// The member's account signs as the transfer's authority, then the relayer as its fee payer, each answer held to the
// built message and that signer's key; throws where either is not.
const signOnSolana = async (
    sign: NonNullable<CustodyGateway["signSolanaTransaction"]>,
    wallet: WalletRow,
    feePayer: string,
    built: BuiltSvmTransfer,
    paymentId: string,
): Promise<SignedWithdrawal> => {
    const member = signatureOf(await sign(wallet.providerWalletId, wallet.network, built.transaction, paymentId), built.messageBytes, wallet.address);
    if (member === undefined) {
        throw new Error(`its answer does not sign the built withdrawal with the wallet's key`);
    }
    const relayer = signatureOf(await sign(feePayer, wallet.network, built.transaction, `${paymentId}:fee-payer`), built.messageBytes, feePayer);
    if (relayer === undefined) {
        throw new Error(`its answer does not sign the built withdrawal with the relayer's key`);
    }
    return { wire: assembleSvm(built.messageBytes, [relayer, member]), id: base58Encode(relayer) };
};

const withdrawOnSolana = async (deps: WithdrawDeps, userId: string, request: WithdrawRequest, known: SolanaUsdcNetwork): Promise<WalletPaymentRow> => {
    const { signSolanaTransaction: sign, solanaFeePayer } = deps.custody;
    if (sign === undefined || solanaFeePayer === undefined) {
        throw new ORPCError(`PRECONDITION_FAILED`, {
            message: `withdrawals from a Solana wallet are not supported on this platform: it has no Solana account of its own to pay their fees (WALLET_CUSTODY_PROVIDER=cdp with CDP_SOLANA_RELAYER_NAME set has)`,
        });
    }
    const wallet = await deps.prisma.wallet.findUnique({ where: { userId_network: { userId, network: request.network } }, select: walletSelect });
    if (wallet === null) {
        throw new ORPCError(`NOT_FOUND`, { message: `this account has no wallet on ${request.network}` });
    }
    const problem = destinationProblem(known, wallet.address, request.to);
    if (problem !== undefined) {
        throw new ORPCError(`BAD_REQUEST`, { message: problem });
    }
    const amountUsd = normalizeUsd(request.amountUsd);
    const value = usdToAtomic(amountUsd);
    if (value <= 0n) {
        throw new ORPCError(`BAD_REQUEST`, { message: `nothing to withdraw: the amount is zero` });
    }
    await assertHeld(deps, wallet.network, wallet.address, value);
    const feePayer = await solanaFeePayer().catch((error: Error) => {
        throw new ORPCError(`BAD_GATEWAY`, { message: `the platform's Solana relayer could not be found at the custody provider; nothing moved: ${error.message}` });
    });
    if (request.to === feePayer) {
        throw new ORPCError(`BAD_REQUEST`, { message: `that is the platform's own Solana relayer, not an address of the owner's` });
    }
    const { built, lastValidBlockHeight } = await planOnSolana(deps, known, { owner: wallet.address, feePayer, to: request.to, amount: value });

    const minted = await mintOrRefuse(deps, {
        wallet,
        userId,
        kind: `withdraw`,
        amountUsd,
        host: ``,
        authorization: { to: request.to, nonce: built.messageHash, validBefore: String(Math.floor((deps.now.getTime() + LANDING_ESTIMATE_MS) / 1000)) },
        lastValidBlockHeight,
        approvalNeeded: `a withdrawal always needs the owner's approval`,
        approvalId: request.approvalId,
        digest: walletApprovalDigest({ kind: `withdraw`, network: request.network, to: request.to, amountUsd }),
        capped: false,
        now: deps.now,
    });
    let signed: SignedWithdrawal;
    try {
        signed = await signOnSolana(sign, wallet, feePayer, built, minted.paymentId);
    } catch (error) {
        // Without both signatures the transaction cannot land, so nothing holds the row or the approval.
        await unmint(deps.prisma, minted, deps.logger);
        throw new ORPCError(`BAD_GATEWAY`, { message: `the custody provider did not sign the withdrawal; nothing moved: ${error instanceof Error ? error.message : `no reason given`}` });
    }
    try {
        const sent = await deps.chain.svmSend(wallet.network, signed.wire);
        if (sent !== signed.id) {
            deps.logger.warn({ paymentId: minted.paymentId, sent, id: signed.id }, `wallet withdraw: the RPC named another signature than the fee payer's`);
        }
        await deps.prisma.walletPayment.update({ where: { id: minted.paymentId }, data: { transaction: signed.id } });
    } catch (error) {
        // Left `signed`, as on Base: the catch-up finds it in the wallet's history if it landed, and expires it once its
        // blockhash has lapsed if it did not.
        deps.logger.warn({ err: error, paymentId: minted.paymentId }, `wallet withdraw: the signed Solana transfer could not be sent`);
        throw new ORPCError(`BAD_GATEWAY`, {
            message: `the withdrawal was signed but could not be sent (${error instanceof Error ? error.message : `no reason given`}); the history shows whether it landed, and it lapses unsent within about two minutes`,
        });
    }
    return paymentRowOf(await deps.prisma.walletPayment.findUniqueOrThrow({ where: { id: minted.paymentId }, select: paymentSelect }));
};

export const withdraw = async (deps: WithdrawDeps, userId: string, request: WithdrawRequest): Promise<WalletPaymentRow> => {
    const solana = solanaUsdcNetworkOf(request.network);
    if (solana !== undefined) {
        return withdrawOnSolana(deps, userId, request, solana);
    }
    const known = usdcNetworkOf(request.network);
    if (known === undefined) {
        throw new ORPCError(`BAD_REQUEST`, { message: `this platform moves USDC on Base, Base Sepolia, Solana and Solana Devnet only` });
    }
    if (!HEX_ADDRESS.test(request.to)) {
        throw new ORPCError(`BAD_REQUEST`, { message: `${request.to} is not an EVM address (0x and 40 hex digits)` });
    }
    const submit = deps.custody.submitAuthorization;
    if (submit === undefined) {
        throw new ORPCError(`PRECONDITION_FAILED`, {
            message: `withdrawals are not supported with this platform's custody provider: it cannot put a transfer on chain (WALLET_CUSTODY_PROVIDER=cdp can)`,
        });
    }
    const wallet = await deps.prisma.wallet.findUnique({ where: { userId_network: { userId, network: request.network } }, select: walletSelect });
    if (wallet === null) {
        throw new ORPCError(`NOT_FOUND`, { message: `this account has no wallet on ${request.network}` });
    }
    if (request.to.toLowerCase() === wallet.address.toLowerCase()) {
        throw new ORPCError(`BAD_REQUEST`, { message: `that is the wallet's own address` });
    }
    const amountUsd = normalizeUsd(request.amountUsd);
    const value = usdToAtomic(amountUsd);
    if (value <= 0n) {
        throw new ORPCError(`BAD_REQUEST`, { message: `nothing to withdraw: the amount is zero` });
    }
    await assertHeld(deps, wallet.network, wallet.address, value);

    const at = Math.floor(deps.now.getTime() / 1000);
    const authorization: TransferAuthorization = {
        from: wallet.address,
        to: request.to,
        value: value.toString(),
        validAfter: String(at - 60),
        validBefore: String(at + VALIDITY_S),
        nonce: `0x${randomBytes(32).toString(`hex`)}`,
    };
    const minted = await mintOrRefuse(deps, {
        wallet,
        userId,
        kind: `withdraw`,
        amountUsd,
        host: ``,
        authorization,
        approvalNeeded: `a withdrawal always needs the owner's approval`,
        approvalId: request.approvalId,
        digest: walletApprovalDigest({ kind: `withdraw`, network: request.network, to: request.to, amountUsd }),
        capped: false,
        now: deps.now,
    });

    let signature: string;
    try {
        signature = await deps.custody.signTypedData(
            wallet.providerWalletId,
            transferTypedData(known, { name: known.domainName, version: known.domainVersion }, authorization),
            minted.paymentId,
        );
    } catch (error) {
        await unmint(deps.prisma, minted, deps.logger);
        throw new ORPCError(`BAD_GATEWAY`, { message: `the custody provider did not sign the withdrawal; nothing moved: ${error instanceof Error ? error.message : `no reason given`}` });
    }
    try {
        const transaction = await submit(known, authorization, signature, minted.paymentId);
        await deps.prisma.walletPayment.update({ where: { id: minted.paymentId }, data: { transaction: transaction.toLowerCase() } });
    } catch (error) {
        // Left `signed`: a send that timed out may still have landed, and the wallet's next read asks the chain either way; one
        // that never left expires with its window. The approval stays spent, since the signature exists.
        deps.logger.warn({ err: error, paymentId: minted.paymentId }, `wallet withdraw: the signed transfer could not be sent`);
        throw new ORPCError(`BAD_GATEWAY`, {
            message: `the withdrawal was signed but could not be sent (${error instanceof Error ? error.message : `no reason given`}); the history shows whether it landed, and it lapses unsent in ten minutes`,
        });
    }
    return paymentRowOf(await deps.prisma.walletPayment.findUniqueOrThrow({ where: { id: minted.paymentId }, select: paymentSelect }));
};
