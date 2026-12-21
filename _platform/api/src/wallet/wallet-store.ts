import type { WalletPolicyStored } from "@intentic/api-contract";
import { WalletNetworkSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { Prisma, type PrismaClient } from "@intentic/prisma";
import type { CustodyGateway } from "./wallet-custody.js";

/* The wallet row is shared by sandbox funding and owner signing. */

export const walletSelect = {
    id: true,
    network: true,
    address: true,
    providerWalletId: true,
    perPaymentMaxUsd: true,
    dailyCapUsd: true,
    unaskedMaxUsd: true,
    allowHosts: true,
    denyHosts: true,
    requirePasskey: true,
} as const;
export type WalletRow = Prisma.WalletGetPayload<{ select: typeof walletSelect }>;

/* ONE WALLET PER ACCOUNT AND NETWORK, created on first ask with the schema's own default caps. */
export const ensureWallet = async (prisma: PrismaClient, gateway: CustodyGateway, ownerId: string, network: string): Promise<WalletRow> => {
    const key = { userId_network: { userId: ownerId, network } };
    const existing = await prisma.wallet.findUnique({ where: key, select: walletSelect });
    if (existing !== null) {
        return existing;
    }
    const created = await gateway.wallet(`${ownerId}:${network}`, network);
    try {
        return await prisma.wallet.create({ data: { userId: ownerId, network, address: created.address, providerWalletId: created.id }, select: walletSelect });
    } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === `P2002`) {
            return prisma.wallet.findUniqueOrThrow({ where: key, select: walletSelect });
        }
        throw error;
    }
};

// The owner's policy as the platform holds it: the truth every sandbox's copy follows.
export const storedPolicyOf = (wallet: WalletRow): WalletPolicyStored => ({
    network: WalletNetworkSchema.parse(wallet.network),
    perPaymentMaxUsd: wallet.perPaymentMaxUsd,
    dailyCapUsd: wallet.dailyCapUsd,
    unaskedMaxUsd: wallet.unaskedMaxUsd,
    allowHosts: wallet.allowHosts,
    denyHosts: wallet.denyHosts,
    requirePasskey: wallet.requirePasskey,
});
