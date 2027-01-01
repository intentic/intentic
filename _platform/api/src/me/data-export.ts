import type { Prisma, PrismaClient } from "@intentic/prisma";
import type { SessionUser } from "../context.js";
import { storedPreferences } from "./preferences.js";

/* THE ACCOUNT'S DATA EXPORT (GDPR access and portability): every row the platform holds about the caller, keyed by the
 * account or by its address, as one JSON document. Credentials stay out: session and OAuth tokens, a sandbox's connect
 * token, its setup and fix codes and setup payload, an API token's digest, a push device's token and secret, a build's
 * secret. Each is a key to something rather than a fact about the person, and an export is a file people mail around.
 * (2026-11-24) It once named identity, sessions, sandboxes and the hosted lane only, and left out the rest it held: the
 * address's organisations, trash, builds and migrations, trial and Repair usage, API tokens, wallets, payments, approvers and approvals, push
 * devices, project claims, and most of a sandbox's own columns. A new table that names a user or an address belongs here. */

// A sandbox as its owner's export shows it: what it is, where it answers, and what its machines reported of themselves.
const SANDBOX_FIELDS = {
    id: true,
    name: true,
    image: true,
    color: true,
    tunnelId: true,
    daemonUrl: true,
    daemonVersion: true,
    lastSeenAt: true,
    firstAnnouncedAt: true,
    firstTurnAt: true,
    firstModelAt: true,
    firstMessageAt: true,
    personSeenAt: true,
    setupCodeClaimedAt: true,
    setupClaimedBy: true,
    setupReport: true,
    setupFailureEmailedAt: true,
    bootReport: true,
    hostReport: true,
    announceRefusal: true,
    seenInstances: true,
    duplicateSince: true,
    activeHost: true,
    removedAt: true,
    removedBy: true,
    orgId: true,
    installComputer: true,
    createdAt: true,
    updatedAt: true,
    hosted: {
        select: {
            appName: true,
            region: true,
            tier: true,
            cpuKind: true,
            cpus: true,
            memoryMb: true,
            volumeGb: true,
            image: true,
            wokeAt: true,
            createdAt: true,
        },
    },
} as const;

// The hosted lane's rows about the account, as queries not yet awaited: the plan, the awake minutes (by owner, since a
// released machine's minutes stay on the account), where each machine was asked for from, the abuse watch's verdicts
// (each kept as long as it counts, retention.ts), and what happened to its machines: builds, moves, out-of-memory kills.
const hostedQueries = (prisma: PrismaClient, userId: string) => {
    const onOwnMachine = { machine: { sandbox: { ownerId: userId } } };
    return {
        hostedPlan: prisma.hostedPlan.findUnique({
            where: { userId },
            select: {
                status: true,
                currentPeriodEnd: true,
                cancelAtPeriodEnd: true,
                createdAt: true,
                items: { select: { tier: true, quantity: true } },
            },
        }),
        hostedUsage: prisma.hostedUsage.findMany({ where: { ownerId: userId }, select: { month: true, tier: true, minutes: true } }),
        hostedProvisions: prisma.hostedProvision.findMany({ where: { userId }, select: { ip: true, domain: true, appName: true, createdAt: true } }),
        hostedStrikes: prisma.hostedStrike.findMany({
            where: { userId },
            select: { appName: true, kind: true, measure: true, windowMinutes: true, action: true, createdAt: true },
        }),
        builds: prisma.hostedBuild.findMany({
            where: onOwnMachine,
            select: {
                id: true,
                machine: { select: { sandboxId: true } },
                state: true,
                baseImage: true,
                content: true,
                image: true,
                digest: true,
                exitCode: true,
                log: true,
                error: true,
                minutes: true,
                requestedBy: true,
                createdAt: true,
                finishedAt: true,
            },
        }),
        migrations: prisma.hostedMigration.findMany({
            where: onOwnMachine,
            select: {
                sandboxId: true,
                kind: true,
                fromTier: true,
                toTier: true,
                state: true,
                requestedBy: true,
                error: true,
                startedAt: true,
                finishedAt: true,
            },
        }),
        outOfMemory: prisma.hostedOom.findMany({ where: onOwnMachine, select: { sandboxId: true, tier: true, memoryMb: true, at: true } }),
    };
};

// Awaits every query of a record at once, each answer under its query's name.
const allOf = async <T extends Record<string, PromiseLike<unknown>>>(queries: T): Promise<{ [K in keyof T]: Awaited<T[K]> }> => {
    const answers = await Promise.all(Object.entries(queries).map(async ([name, query]) => [name, await query] as const));
    // SAFETY: each entry is the awaited answer of the query under the same name, which is what the mapped type states.
    return Object.fromEntries(answers) as { [K in keyof T]: Awaited<T[K]> };
};

// A yes given on the wallet: what it was for (a payment's network, payee and USD; a card's rail, minor units and
// currency), where and how it was given, and whether it was spent.
const APPROVAL_COLUMNS = {
    kind: true,
    network: true,
    payTo: true,
    amountUsd: true,
    host: true,
    rail: true,
    amountMinor: true,
    currency: true,
    sandboxId: true,
    item: true,
    method: true,
    expiresAt: true,
    spentAt: true,
    createdAt: true,
} satisfies Prisma.WalletApprovalSelect;

// (2026-12-21) A card made for one purchase. Never its number or CVC: no row holds them.
const CARD_COLUMNS = {
    rail: true,
    status: true,
    merchantHost: true,
    merchantUrl: true,
    amountMinor: true,
    limitMinor: true,
    currency: true,
    last4: true,
    brand: true,
    expMonth: true,
    expYear: true,
    expiresAt: true,
    purchaseId: true,
    approved: true,
    sandboxId: true,
    conversationId: true,
    authorizedMinor: true,
    spentMinor: true,
    merchantName: true,
    reason: true,
    usedAt: true,
    createdAt: true,
} satisfies Prisma.WalletCardSelect;

// What the card rails hold for the account: its Issuing cardholder's id and its Link wallet's email. Never the Link
// tokens or a device code in progress.
const CARD_ACCOUNT_COLUMNS = { stripeCardholderId: true, linkEmail: true, linkTokenExpiresAt: true, createdAt: true, updatedAt: true } satisfies Prisma.WalletCardAccountSelect;

export const dataExportOf = async (prisma: PrismaClient, user: SessionUser) => {
    const userId = user.id;
    // Grants, invites and organisation seats are stored under the address, lowercased (invite.routes.ts, org.routes.ts).
    const email = user.email.toLowerCase();
    const { standing, ...rows } = await allOf({
        standing: prisma.user.findUnique({
            where: { id: userId },
            select: { hostedSuspendedAt: true, hostedSuspendedReason: true, preferences: true, termsAcceptedAt: true, termsVersion: true },
        }),
        sessions: prisma.session.findMany({ where: { userId }, select: { createdAt: true, expiresAt: true, ipAddress: true, userAgent: true } }),
        accounts: prisma.account.findMany({ where: { userId }, select: { providerId: true, accountId: true, scope: true, createdAt: true } }),
        sandboxes: prisma.sandbox.findMany({ where: { ownerId: userId }, select: SANDBOX_FIELDS }),
        // What the address holds in other people's sandboxes: grants, and invites not yet taken.
        memberships: prisma.sandboxMember.findMany({
            where: { email },
            select: { sandboxId: true, tier: true, manages: true, acceptedAt: true, inviteExpiresAt: true, createdAt: true },
        }),
        invitesSent: prisma.sandboxMember.findMany({
            where: { sandbox: { ownerId: userId } },
            select: { sandboxId: true, email: true, tier: true, acceptedAt: true, createdAt: true },
        }),
        organisations: prisma.orgMember.findMany({
            where: { email },
            select: { role: true, createdAt: true, org: { select: { id: true, name: true } } },
        }),
        ...hostedQueries(prisma, userId),
        trash: prisma.sandboxTrash.findMany({
            where: { ownerId: userId },
            select: { name: true, image: true, color: true, appName: true, region: true, tier: true, deletedAt: true, purgeAfter: true },
        }),
        // The retired free trial's days (2026-12-21), for as long as its table holds any.
        trialUsage: prisma.trialUsage.findMany({
            where: { userId },
            select: { day: true, messages: true, lastModel: true, graceSteps: true, updatedAt: true },
        }),
        repairUsage: prisma.repairUsage.findMany({ where: { userId }, select: { day: true, turns: true, updatedAt: true } }),
        apiTokens: prisma.apiToken.findMany({
            where: { userId },
            select: { id: true, label: true, scope: true, createdAt: true, lastUsedAt: true, revokedAt: true },
        }),
        orgInstallKeys: prisma.orgInstallKey.findMany({ where: { userId }, select: { id: true, orgId: true, createdAt: true, lastUsedAt: true } }),
        wallets: prisma.wallet.findMany({
            where: { userId },
            select: {
                network: true,
                address: true,
                providerWalletId: true,
                perPaymentMaxUsd: true,
                dailyCapUsd: true,
                unaskedMaxUsd: true,
                allowHosts: true,
                denyHosts: true,
                requirePasskey: true,
                createdAt: true,
            },
        }),
        walletPayments: prisma.walletPayment.findMany({
            where: { userId },
            select: {
                day: true,
                kind: true,
                amountUsd: true,
                host: true,
                payTo: true,
                status: true,
                transaction: true,
                approved: true,
                sandboxId: true,
                conversationId: true,
                createdAt: true,
                settledAt: true,
            },
        }),
        // (2026-12-21) The passkeys pinned as wallet approvers (their public keys) and every yes given on the wallet.
        walletApprovers: prisma.walletApprover.findMany({ where: { userId }, select: { credentialId: true, publicKey: true, rpId: true, label: true, createdAt: true } }),
        walletApprovals: prisma.walletApproval.findMany({ where: { userId }, select: APPROVAL_COLUMNS }),
        // (2026-12-21) The cards made for one purchase each, and what the card rails hold for the account.
        walletCards: prisma.walletCard.findMany({ where: { userId }, select: CARD_COLUMNS }),
        walletCardAccounts: prisma.walletCardAccount.findMany({ where: { userId }, select: CARD_ACCOUNT_COLUMNS }),
        pushDevices: prisma.pushDevice.findMany({
            where: { userId },
            select: { platform: true, app: true, sandbox: true, createdAt: true, updatedAt: true },
        }),
        // (2027-01-01) What went wrong in the account's sandboxes, as their daemons reported it (people/troubles.ts).
        troubles: prisma.trouble.findMany({
            where: { ownerId: userId },
            select: { sandboxId: true, kind: true, code: true, words: true, version: true, provider: true, runtime: true, count: true, firstAt: true, lastAt: true, pastAt: true },
        }),
        projectClaims: prisma.projectClaim.findMany({ where: { ownerId: userId }, select: { project: true, sandboxId: true, createdAt: true } }),
    });
    return {
        user,
        terms: { acceptedAt: standing?.termsAcceptedAt ?? null, version: standing?.termsVersion ?? null },
        hostedSuspended: standing?.hostedSuspendedAt ? { at: standing.hostedSuspendedAt, reason: standing.hostedSuspendedReason } : null,
        // The look and reading preferences kept with the account (preferences.ts).
        preferences: storedPreferences(standing?.preferences),
        ...rows,
    };
};
