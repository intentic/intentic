import type { WalletApproval, WalletApprover } from "@intentic/api-contract";
import type { Prisma, PrismaClient } from "@intentic/prisma";
import { merchantHostOf } from "@intentic/sandbox-contract/protocol/cards/card-purchase";
import { type PasskeyCosign, PasskeyCosignSchema, verifyPasskeyCosign } from "@intentic/sandbox-contract/protocol/s2s/passkey-cosign";
import { type WalletApprovalSubject, walletApprovalDigest } from "@intentic/sandbox-contract/protocol/wallet/wallet-approval";
import { normalizeUsd, walletUsdcOf } from "@intentic/sandbox-contract/x402";
import { ORPCError } from "@orpc/server";
import type { Config } from "../config.js";
import { cardsRequirePasskey } from "./cards/card-lifecycle.js";
import { railAvailable } from "./cards/card-rails.js";
import { APPROVAL_TTL_MS, policyHost, WALLET_APPROVERS_MAX } from "./wallet-rules.js";

/* THE OWNER'S YES, MADE ON THE PLATFORM (2026-12-21). An approval is written here, over the owner's session, and spent by
 * the signer (wallet.routes.ts) or a withdrawal (wallet-withdraw.ts) against the digest of exactly what it releases
 * (sandbox-contract protocol/wallet/wallet-approval.ts). A passkey co-signature is checked against a key the owner PINNED here
 * beforehand, never against a key the request carries, so a stolen session cannot bring its own passkey. The WebAuthn
 * challenge is the subject's digest rather than a nonce of ours, so one co-signature makes one approval: a second ask for
 * the same card and subject answers the first approval while it stands, and is refused once it was spent. */

// The passkey sandbox the co-signature names for a withdrawal and a pin: they are given on the platform, not in a sandbox.
const PLATFORM_ITEM_SCOPE = `platform`;

// A passkey is scoped to the site it was made on, and the editor this platform serves is WEB_ORIGIN.
const editorRpId = (config: Pick<Config, "webOrigin">): string => new URL(config.webOrigin).hostname;

// The approver's key column as stored: what the co-signature schema says a passkey's public key is.
const PublicKeyColumnSchema = PasskeyCosignSchema.pick({ publicKey: true });
type PasskeyPublicKey = PasskeyCosign["publicKey"];
const publicKeyOf = (column: Prisma.JsonValue): PasskeyPublicKey => PublicKeyColumnSchema.parse({ publicKey: column }).publicKey;

const approverRowOf = (row: { credentialId: string; publicKey: Prisma.JsonValue; rpId: string; label: string | null; createdAt: Date }): WalletApprover => ({
    credentialId: row.credentialId,
    publicKey: publicKeyOf(row.publicKey),
    rpId: row.rpId,
    label: row.label ?? undefined,
    createdAt: row.createdAt.toISOString(),
});

export const approversOf = async (prisma: Pick<PrismaClient, "walletApprover">, userId: string): Promise<WalletApprover[]> =>
    (
        await prisma.walletApprover.findMany({
            where: { userId },
            orderBy: { createdAt: `asc` },
            select: { credentialId: true, publicKey: true, rpId: true, label: true, createdAt: true },
        })
    ).map(approverRowOf);

const refuseCosign = (reason: string): never => {
    throw new ORPCError(`FORBIDDEN`, { message: `the passkey co-signature does not hold: ${reason}` });
};

// Verifies `cosign` under `publicKey` for `expected`, scoped to the editor's host; throws FORBIDDEN naming what failed.
const checkCosign = async (
    config: Pick<Config, "webOrigin">,
    cosign: PasskeyCosign,
    publicKey: PasskeyPublicKey,
    expected: { readonly sandbox: string; readonly digest: string; readonly item?: string },
): Promise<void> => {
    const rpId = editorRpId(config);
    if (cosign.rpId !== rpId) {
        refuseCosign(`it is scoped to ${cosign.rpId}, not to ${rpId}, the editor this platform serves`);
    }
    const check = await verifyPasskeyCosign({ ...cosign, publicKey }, expected);
    if (!check.ok) {
        refuseCosign(check.reason);
    }
};

export interface PinInput {
    readonly credentialId: string;
    readonly publicKey: PasskeyPublicKey;
    readonly rpId: string;
    readonly label?: string | undefined;
    readonly cosign: PasskeyCosign;
}

// Pins a passkey as an approver of the account's wallets, once it proved holding it: a co-signature over the `pin`
// subject, verified under the key being pinned. A second pin of the same credential replaces its key and label.
export const pinApprover = async (prisma: PrismaClient, config: Pick<Config, "webOrigin">, userId: string, input: PinInput): Promise<WalletApprover> => {
    const rpId = editorRpId(config);
    if (input.rpId !== rpId) {
        throw new ORPCError(`BAD_REQUEST`, { message: `a wallet approver is a passkey of ${rpId}, the editor this platform serves, not of ${input.rpId}` });
    }
    if (input.cosign.credentialId !== input.credentialId) {
        refuseCosign(`it was made by another passkey than the one being pinned`);
    }
    await checkCosign(config, input.cosign, input.publicKey, {
        sandbox: PLATFORM_ITEM_SCOPE,
        digest: walletApprovalDigest({ kind: `pin`, credentialId: input.credentialId }),
    });
    const held = await prisma.walletApprover.findMany({ where: { userId }, select: { credentialId: true } });
    if (!held.some((row) => row.credentialId === input.credentialId) && held.length >= WALLET_APPROVERS_MAX) {
        throw new ORPCError(`CONFLICT`, { message: `an account pins at most ${WALLET_APPROVERS_MAX} wallet approvers; unpin one first` });
    }
    const data = { publicKey: input.publicKey, rpId, label: input.label ?? null };
    const row = await prisma.walletApprover.upsert({
        where: { userId_credentialId: { userId, credentialId: input.credentialId } },
        create: { userId, credentialId: input.credentialId, ...data },
        update: data,
        select: { credentialId: true, publicKey: true, rpId: true, label: true, createdAt: true },
    });
    return approverRowOf(row);
};

type CardSubject = Extract<WalletApprovalSubject, { kind: `card` }>;
type ApproveConfig = Pick<Config, "webOrigin" | "walletCards" | "link">;

export interface ApproveInput {
    readonly sandboxId: string;
    readonly item: string;
    readonly subject: WalletApprovalSubject;
    readonly cosign?: PasskeyCosign | undefined;
}

// The subject's fields as the approval row keeps them, in the digest's own spelling.
const subjectColumns = (subject: Exclude<WalletApprovalSubject, { kind: `pin` | `card` }>) =>
    subject.kind === `payment`
        ? { kind: subject.kind, network: subject.network, payTo: subject.payTo, amountUsd: normalizeUsd(subject.amountUsd), host: policyHost(subject.host) }
        : { kind: subject.kind, network: subject.network, payTo: subject.to, amountUsd: normalizeUsd(subject.amountUsd), host: null };

// (2026-12-21) A card purchase's: its rail, its merchant's host, its amount in minor units and its currency.
const cardColumns = (subject: CardSubject) => ({
    kind: subject.kind,
    rail: subject.rail,
    host: policyHost(subject.merchantHost),
    amountMinor: subject.amountMinor,
    currency: subject.currency.toLowerCase(),
});

const approvalAnswer = (row: { id: string; expiresAt: Date; method: string }): WalletApproval => ({
    approvalId: row.id,
    expiresAt: row.expiresAt.toISOString(),
    method: row.method === `passkey` ? `passkey` : `session`,
});

// Whether `sandboxId` may be where this yes was given: one of the account's own sandboxes, or the platform itself for a
// withdrawal, which no sandbox asks for.
const assertPlace = async (prisma: Pick<PrismaClient, "sandbox">, userId: string, input: ApproveInput): Promise<void> => {
    if (input.sandboxId === PLATFORM_ITEM_SCOPE) {
        if (input.subject.kind !== `withdraw`) {
            throw new ORPCError(`BAD_REQUEST`, { message: `only a withdrawal is approved on the platform itself; a payment names the sandbox that asked` });
        }
        return;
    }
    const sandbox = await prisma.sandbox.findFirst({ where: { id: input.sandboxId, ownerId: userId }, select: { id: true } });
    if (sandbox === null) {
        throw new ORPCError(`NOT_FOUND`, { message: `no sandbox of this account is ${input.sandboxId}` });
    }
};

/* (2026-12-21) A card purchase is approved where its card offer was shown, one of the owner's own sandboxes, for a rail
 * this platform offers, a merchant host spelled as card-purchase.ts spells one, and (Issuing) the currency its cards are
 * made in. It asks for a passkey when any of the owner's wallets does. */
const cardPasskeyRule = async (prisma: PrismaClient, config: ApproveConfig, userId: string, input: ApproveInput & { readonly subject: CardSubject }): Promise<boolean> => {
    const { subject } = input;
    if (!railAvailable(config, subject.rail)) {
        throw new ORPCError(`NOT_FOUND`, { message: `the ${subject.rail} card rail is not offered on this platform` });
    }
    const merchant = merchantHostOf(`https://${subject.merchantHost}`);
    if (`refusal` in merchant || merchant.host !== subject.merchantHost.toLowerCase().replace(/\.$/, ``)) {
        throw new ORPCError(`BAD_REQUEST`, { message: `${subject.merchantHost.slice(0, 100)} is not a merchant's host name` });
    }
    if (subject.rail === `issuing` && subject.currency.toLowerCase() !== config.walletCards.currency) {
        throw new ORPCError(`BAD_REQUEST`, { message: `Issuing cards on this platform are made in ${config.walletCards.currency.toUpperCase()} only` });
    }
    await assertPlace(prisma, userId, input);
    return cardsRequirePasskey({ prisma }, userId);
};

/* Records the owner's yes on one payment, withdrawal or card purchase: good for ten minutes and one signature (or one
 * card). A co-signature, when given, must come from a pinned approver; with `requirePasskey` on the wallet it must be
 * given. */
export const approve = async (prisma: PrismaClient, config: ApproveConfig, userId: string, input: ApproveInput, now: Date): Promise<WalletApproval> => {
    const { subject } = input;
    if (subject.kind === `pin`) {
        throw new ORPCError(`BAD_REQUEST`, { message: `a pin is no payment to approve; pin a passkey with wallet.pinApprover` });
    }
    if (subject.kind === `card`) {
        return recordApproval(prisma, config, userId, { ...input, subject }, await cardPasskeyRule(prisma, config, userId, { ...input, subject }), now);
    }
    if (walletUsdcOf(subject.network) === undefined) {
        throw new ORPCError(`BAD_REQUEST`, { message: `this platform signs USDC on Base, Base Sepolia, Solana and Solana Devnet only, not on ${subject.network}` });
    }
    await assertPlace(prisma, userId, input);
    const wallet = await prisma.wallet.findUnique({ where: { userId_network: { userId, network: subject.network } }, select: { requirePasskey: true } });
    if (wallet === null) {
        throw new ORPCError(`NOT_FOUND`, { message: `this account has no wallet on ${subject.network}` });
    }
    return recordApproval(prisma, config, userId, { ...input, subject }, wallet.requirePasskey, now);
};

// The yes itself, once its subject's own rules passed: the co-signature checked, a standing one answered again, or a
// new approval written.
const recordApproval = async (
    prisma: PrismaClient,
    config: ApproveConfig,
    userId: string,
    input: ApproveInput & { readonly subject: Exclude<WalletApprovalSubject, { kind: `pin` }> },
    requirePasskey: boolean,
    now: Date,
): Promise<WalletApproval> => {
    const { subject } = input;
    const digest = walletApprovalDigest(subject);
    let credentialId: string | null = null;
    if (input.cosign !== undefined) {
        const approver = await prisma.walletApprover.findUnique({
            where: { userId_credentialId: { userId, credentialId: input.cosign.credentialId } },
            select: { publicKey: true },
        });
        if (approver === null) {
            refuseCosign(`its passkey is not one this account pinned as a wallet approver`);
        } else {
            await checkCosign(config, input.cosign, publicKeyOf(approver.publicKey), { sandbox: input.sandboxId, item: input.item, digest });
            credentialId = input.cosign.credentialId;
        }
    } else if (requirePasskey) {
        throw new ORPCError(`FORBIDDEN`, { message: `this wallet asks for a passkey on every approval; approve with one of the account's pinned passkeys` });
    }
    // One yes per card and subject: a repeated ask answers the standing approval. A co-signature's challenge carries no
    // time, so a spent or lapsed passkey approval is never made again from the same card and subject: these rows are what
    // refuse a replayed co-signature, and an approval is kept like a payment, until its account goes. A passkey yes asked
    // again names a fresh `item` (the editor suffixes the card's id), which is a fresh challenge. A session yes carries
    // nothing to replay, so a lapsed or spent one is simply made anew: a queued payment whose conversation woke after the
    // ten minutes is approved again rather than stuck.
    return prisma.$transaction(async (tx) => {
        // The same ask twice at once would otherwise find no prior approval in either, and make two of one yes.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('wallet-approval'), hashtext(${userId}))`;
        const prior = await tx.walletApproval.findFirst({
            where: { userId, digest, sandboxId: input.sandboxId, item: input.item },
            orderBy: { createdAt: `desc` },
            select: { id: true, expiresAt: true, method: true, spentAt: true },
        });
        if (prior !== null) {
            const standing = prior.spentAt === null && prior.expiresAt.getTime() > now.getTime();
            if (standing && (credentialId === null || prior.method === `passkey`)) {
                return approvalAnswer(prior);
            }
            if (credentialId !== null && prior.method === `passkey`) {
                throw new ORPCError(`CONFLICT`, {
                    message: `this passkey co-signature already made an approval that is spent or lapsed; approve again to sign a fresh one`,
                });
            }
        }
        const row = await tx.walletApproval.create({
            data: {
                userId,
                digest,
                ...(subject.kind === `card` ? cardColumns(subject) : subjectColumns(subject)),
                sandboxId: input.sandboxId,
                item: input.item,
                method: credentialId === null ? `session` : `passkey`,
                credentialId,
                expiresAt: new Date(now.getTime() + APPROVAL_TTL_MS),
            },
            select: { id: true, expiresAt: true, method: true },
        });
        return approvalAnswer(row);
    });
};
