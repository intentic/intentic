import type { WalletConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { atomicToUsd, isWalletAddress, walletUsdcOf } from "@intentic/sandbox-contract/x402";
import { opt } from "../../opt.js";
import { usdcBalance } from "../../wallet/x402.js";
import type { CapabilityHandler } from "../capability.js";

/* THE SANDBOX WALLET's handler, the entry half of a feature whose money half lives elsewhere on purpose. */

export const walletHandler: CapabilityHandler = {
    // No secret: the config is an address and the owner's own policy numbers, all printable.
    echo: (config) => {
        const wallet = config as WalletConfig;
        return {
            network: wallet.network,
            address: wallet.address ?? "",
            perPaymentMaxUsd: wallet.perPaymentMaxUsd,
            dailyCapUsd: wallet.dailyCapUsd,
            ...(wallet.allow !== undefined ? { allow: wallet.allow } : {}),
            ...(wallet.deny !== undefined ? { deny: wallet.deny } : {}),
            // (2026-12-21) The platform's numbers the owner's browser copies in: printable too, so echoed, never vaulted.
            ...opt("unaskedMaxUsd", wallet.unaskedMaxUsd),
            requirePasskey: wallet.requirePasskey,
        };
    },
    // Nothing is keyed by the name (the CLI takes no id); a re-apply re-asks the platform for the same address.
    rename: {},
    async *apply(ctx, id, config) {
        const wallet = config as WalletConfig;
        const network = walletUsdcOf(wallet.network);
        yield { kind: "log", message: `Asking the platform for this owner's wallet on ${network?.label ?? wallet.network}…` };
        const answer = await ctx.walletEnsure(wallet.network);
        if (answer.status !== 200) {
            yield {
                kind: "log",
                message: `The platform could not provide a wallet yet (${answer.body.slice(0, 200)}). The entry stays pending, edit or re-add it to retry.`,
            };
            return;
        }
        let address: string | undefined;
        try {
            const parsed = JSON.parse(answer.body) as { address?: unknown };
            // (2026-12-21) The address its network spells: 0x hex on Base, base58 on Solana.
            address = typeof parsed.address === "string" && network !== undefined && isWalletAddress(network, parsed.address) ? parsed.address : undefined;
        } catch {
            address = undefined;
        }
        if (address === undefined) {
            yield { kind: "log", message: "The platform's wallet answer was unreadable. The entry stays pending, re-add it to retry." };
            return;
        }
        if (wallet.address !== address) {
            await ctx.capabilities.upsert({ id, kind: "wallet", config: { ...wallet, address } });
        }
        yield { kind: "log", message: `Wallet ready: ${address} on ${network?.label ?? wallet.network}.` };
        yield {
            kind: "log",
            message: `Fund it by sending USDC (on ${network?.label ?? wallet.network}, the network matters) to that address. The agent pays with \`wallet fetch\`, under the entry's caps; the owner's guardrail for payments decides which go through unasked (up to their cap) and which wait for a yes in chat.`,
        };
    },
    status: async (_ctx, _id, config) => {
        const wallet = config as WalletConfig;
        if (wallet.address === undefined || wallet.address === "") {
            return { state: "pending", detail: "waiting for the platform's wallet, edit or re-add the entry to retry" };
        }
        const network = walletUsdcOf(wallet.network);
        if (network === undefined) {
            return { state: "error", detail: `unsupported network ${wallet.network}` };
        }
        const balance = await usdcBalance(network, wallet.address);
        return balance === undefined
            ? { state: "active", detail: `${network.label} · balance unavailable right now` }
            : { state: "active", detail: `$${atomicToUsd(balance)} USDC on ${network.label}` };
    },
    remove: async () => {},
};
