import { errorMessage } from "@intentic/base/errors";
import type { z } from "zod";
import type { WalletFundSchema } from "@intentic/api-contract";
import { walletUsdcOf } from "@intentic/sandbox-contract/x402";
import { ORPCError } from "@orpc/server";
import type { Config } from "../config.js";
import { TEST_NETWORKS } from "./wallet-chain.js";

/* WHERE THE OWNER ADDS MONEY (2026-12-21). Base Sepolia and Solana devnet: Circle's faucet, which hands out test USDC per address with no
 * account. Base mainnet: a Coinbase Onramp page buying USDC into the wallet's address, a one-use session minted with the
 * platform's CDP API key (wallet-cdp.ts cdpOnrampUrl); only where WALLET_ONRAMP is on and the key is set, since the
 * onramp is a Coinbase product the operator signs up for. Otherwise, and on Solana mainnet, the answer says where to send
 * USDC instead. */

const CIRCLE_FAUCET_URL = `https://faucet.circle.com/`;

type WalletFund = z.infer<typeof WalletFundSchema>;

const onrampEnabled = (config: Config): boolean => config.wallet.onramp && config.cdp.apiKeyId !== `` && config.cdp.apiKeySecret !== ``;

export const fundingOf = async (
    config: Config,
    wallet: { readonly network: string; readonly address: string },
    onramp: (address: string) => Promise<string>,
): Promise<WalletFund> => {
    if (TEST_NETWORKS.has(wallet.network)) {
        return { url: CIRCLE_FAUCET_URL, kind: `faucet` };
    }
    // (2026-12-21) The onramp session buys on Base; a Solana wallet is funded by sending to it.
    const usdc = walletUsdcOf(wallet.network);
    if (!onrampEnabled(config) || usdc?.family === `svm`) {
        throw new ORPCError(`PRECONDITION_FAILED`, {
            message: `this platform offers no card or bank onramp${usdc?.family === `svm` ? ` for Solana` : ``}; send USDC on ${usdc?.label ?? wallet.network} to ${wallet.address} from an exchange or another wallet`,
        });
    }
    try {
        return { url: await onramp(wallet.address), kind: `onramp` };
    } catch (error) {
        throw new ORPCError(`BAD_GATEWAY`, { message: `Coinbase did not open an onramp session: ${errorMessage(error)}` });
    }
};
