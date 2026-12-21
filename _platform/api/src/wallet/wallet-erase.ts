import type { Prisma } from "@intentic/prisma";
import { atomicToUsd } from "@intentic/sandbox-contract/x402";
import { type ChainReader, TEST_NETWORKS } from "./wallet-chain.js";

/* AN ACCOUNT IS NOT DELETED WITH MONEY IN ITS WALLET (2026-12-21). The custody provider keeps the key after the account
 * goes (Coinbase CDP has no call that closes an account), but nobody could ever sign for it again: the wallet row, the
 * only link from a person to it, cascades with the account. So the erase refuses while a wallet on a real-money network
 * holds USDC, and says to withdraw first (wallet.withdraw). Test money (Base Sepolia, Solana Devnet) never holds an
 * erase up. A chain that cannot be read refuses too, since what it would have said is the one thing that matters here.
 * USDC sent to the address after the account went is out of anyone's reach; the README's erase note says so. */

export interface HeldWallet {
    readonly network: string;
    readonly address: string;
    readonly usd: string;
}

export type WalletHoldings = { readonly ok: true; readonly held: readonly HeldWallet[] } | { readonly ok: false; readonly network: string; readonly error: unknown };

export const walletHoldings = async (prisma: Pick<Prisma.TransactionClient, "wallet">, chain: ChainReader, userId: string): Promise<WalletHoldings> => {
    const wallets = await prisma.wallet.findMany({ where: { userId }, select: { network: true, address: true } });
    const held: HeldWallet[] = [];
    for (const wallet of wallets.filter((row) => !TEST_NETWORKS.has(row.network))) {
        // one wallet per real-money network: a read or two
        let atomic: bigint;
        try {
            atomic = await chain.balance(wallet.network, wallet.address);
        } catch (error) {
            return { ok: false, network: wallet.network, error };
        }
        if (atomic > 0n) {
            held.push({ ...wallet, usd: atomicToUsd(atomic) });
        }
    }
    return { ok: true, held };
};
