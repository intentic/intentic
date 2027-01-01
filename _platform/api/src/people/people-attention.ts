import type { AdminAttentionItem } from "@intentic/api-contract";
import type { PrismaClient } from "@intentic/prisma";
import { internalAccountMatcher } from "../me/internal-accounts.js";
import { journeyAccounts, journeyAttention, journeysOf, LISTED_MS } from "./journey.js";
import { troubleAttention, troublesStanding } from "./troubles.js";

/** Who it was, for the admin panel: everybody something went wrong for, and everybody new who stopped, by the step they stopped at. */
export const peopleAttention = async (prisma: PrismaClient, config: Parameters<typeof internalAccountMatcher>[0], now: number = Date.now()): Promise<AdminAttentionItem[]> => {
    const internal = internalAccountMatcher(config);
    const [troubles, accounts] = await Promise.all([troublesStanding(prisma, internal, now), journeyAccounts(prisma, internal, new Date(now - LISTED_MS))]);
    return [...troubleAttention(troubles), ...journeyAttention(journeysOf(accounts, now))];
};
