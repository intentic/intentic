import type { PrismaClient } from "@intentic/prisma";
import { DAY_MS } from "../durations.js";

// How long a lapsed card is kept: a sandbox off for a while finds its listing (and any hiding) where it left it, and one
// gone for good is forgotten a month on. No search answers a lapsed card meanwhile.
const DIRECTORY_LAPSED_KEEP_MS = 30 * DAY_MS;

// The retention sweep's step (retention.ts): every listing whose card lapsed more than DIRECTORY_LAPSED_KEEP_MS ago.
export const sweepLapsedListings = (prisma: PrismaClient, now: Date): Promise<{ count: number }> =>
    prisma.directoryListing.deleteMany({ where: { validUntil: { lt: new Date(now.getTime() - DIRECTORY_LAPSED_KEEP_MS) } } });
