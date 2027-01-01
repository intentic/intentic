import { GOOGLE_REQUIRED_REASON } from "@intentic/api-contract";
import { FREE_TIER, type HostedTierId, PAID_TIERS } from "@intentic/constants";
import type { PrismaClient } from "@intentic/prisma";
import { ORPCError } from "@orpc/server";
import type { Config } from "../../../config.js";
import { hasGoogleAccount } from "../../../sign-in.js";
import { canonicalEmail } from "./carried-standing.js";
import { hostedSlotUse } from "../plan/hosted-plan.js";

/* THE FREE LANES NEED A GOOGLE ACCOUNT: the free hosted machine and Repair spend intentic's own money on an account, and
 * their per-account limits are worth only what an account costs to make. A Google account costs a phone number and
 * Google's own abuse checks; an address that signs in with a mailed code costs a domain with a catch-all, or one of a
 * thousand throwaway inboxes. So an account that signs in only by email reaches these once it links Google, and can
 * otherwise buy a hosted machine or run its sandbox on its own computer. (2026-10-12) Chosen over keying the free
 * limits by a canonical address with a list of throwaway domains, which would have to be kept up and still leaves
 * catch-all domains open.
 * (2026-12-21) A CODE MAILED TO A GMAIL INBOX PROVES THE SAME ACCOUNT, so it opens the lane without the link. Of the 23
 * accounts that had signed up by email alone, 5 ever had a sandbox running, against 94 of 117 with Google; eight were
 * Gmail addresses, and none of those got one: they had pressed "Start in your browser", typed the code, and met a form
 * with the cloud taken out of it. One inbox is one lane however its address is spelled (dots and +tags reach the same
 * mail), and it is the earliest account's: a later spelling links Google like anyone else.
 * (2027-01-01) Asked again for other addresses, as one free machine per domain, and left as it is: a throwaway-inbox service
 * answers for thousands of domains, so that limit hands out thousands of machines. Only a domain whose mail a paid office
 * suite holds could be told from one, and of the 21 accounts that had signed in by code alone from elsewhere, two were on
 * such a domain, both Google's, who can link it. */

const GMAIL_ENDINGS = [`@gmail.com`, `@googlemail.com`] as const;

// Whether this account signs in as a Gmail inbox no earlier account holds. The earlier ones are read by the one letter
// every spelling of an inbox shares, its first, and compared as inboxes here.
const holdsGmailInbox = async (prisma: Pick<PrismaClient, "user">, userId: string): Promise<boolean> => {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, emailVerified: true, createdAt: true } });
    if (user === null || !user.emailVerified) {
        return false;
    }
    const inbox = canonicalEmail(user.email);
    if (!inbox.endsWith(GMAIL_ENDINGS[0])) {
        return false;
    }
    const earlier = await prisma.user.findMany({
        where: {
            createdAt: { lt: user.createdAt },
            AND: [{ email: { startsWith: inbox.slice(0, 1), mode: `insensitive` } }, { OR: GMAIL_ENDINGS.map((ending) => ({ email: { endsWith: ending, mode: `insensitive` as const } })) }],
        },
        select: { email: true },
    });
    return !earlier.some((other) => canonicalEmail(other.email) === inbox);
};

type LaneReads = Pick<PrismaClient, "account" | "user">;

/** Whether this account may spend a free lane: a Google account linked to it, or a Gmail inbox it signs in with. */
export const freeLaneOpen = async (prisma: LaneReads, userId: string): Promise<boolean> =>
    (await hasGoogleAccount(prisma, userId)) || (await holdsGmailInbox(prisma, userId));

// Where an account's next hosted machine arrives: on the free rung where its free lane is open; otherwise straight onto a
// paid rung it holds an unused slot at, or nowhere until it links Google or buys one.
export type HostedArrival = { readonly lane: `free` } | { readonly lane: `slot`; readonly tier: HostedTierId } | { readonly lane: `needs-google` };

export const hostedArrivalFor = async (
    prisma: Pick<PrismaClient, "account" | "hostedPlan" | "hostedMachine" | "user">,
    config: Config,
    userId: string,
    requestedTier?: HostedTierId,
): Promise<HostedArrival> => {
    // Buying an additional machine must use the paid tier the reader chose, even with Google linked and the free
    // allocation occupied. The offer counts this tier's slots; provisioning checks them atomically before writing.
    if (requestedTier !== undefined && requestedTier !== FREE_TIER.id) {
        return { lane: `slot`, tier: requestedTier };
    }
    if (await freeLaneOpen(prisma, userId)) {
        return { lane: `free` };
    }
    // An explicit free choice must never consume a paid allocation instead.
    if (requestedTier === FREE_TIER.id) {
        return { lane: `needs-google` };
    }
    // Cheapest rung first, so a machine never lands on a bigger slot than it has to.
    const uses = await Promise.all(PAID_TIERS.map((tier) => hostedSlotUse(prisma, config, userId, tier.id)));
    const open = PAID_TIERS.find((_tier, index) => (uses[index]?.left ?? 0) > 0);
    return open === undefined ? { lane: `needs-google` } : { lane: `slot`, tier: open.id };
};

// An arrival the gate let through: on the free rung, or onto a paid slot.
export type AdmittedArrival = Exclude<HostedArrival, { readonly lane: `needs-google` }>;

// The rung a machine arriving this way is built at.
export const arrivalTier = (arrival: AdmittedArrival): HostedTierId => (arrival.lane === `slot` ? arrival.tier : FREE_TIER.id);

// How many machines the hosted card offers: none to a suspended account or one that must link Google first, the one
// paid slot an email-only account arrives on, and otherwise what the free rung has left.
export const offeredMachines = (arrival: HostedArrival, suspended: boolean, freeLeft: number): number => {
    if (suspended || arrival.lane === `needs-google`) {
        return 0;
    }
    return Math.max(0, freeLeft);
};

// The refusal a free lane answers an account it is closed to with, its reason machine-readable so the editor offers the ways on.
export const googleRequired = (lane: string): ORPCError<`FORBIDDEN`, { reason: string }> =>
    new ORPCError(`FORBIDDEN`, {
        message: `${lane} needs a Google sign-in linked to this account: link Google in Settings, buy a hosted machine, or run the sandbox on your own computer`,
        data: { reason: GOOGLE_REQUIRED_REASON },
    });
