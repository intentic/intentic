import type { PrismaClient } from "@intentic/prisma";
import { ORPCError } from "@orpc/server";
import { verifyListingStatement } from "@intentic/sandbox-contract/protocol/s2s/listing-statement";
import { keysOfDocument, normalizeAddress, speaksS2s, verifyIdentity } from "@intentic/sandbox-contract/s2s";
import type { SandboxIdentityV2 } from "@intentic/sandbox-contract/schemas/s2s-identity";
import type { S2sListingStatement } from "@intentic/sandbox-contract/schemas/s2s-listing";
import type { OrpcContext } from "../context.js";
import { requireUser } from "../guards.js";

/* LISTED HERE, HOME ELSEWHERE (sandbox-contract schemas/s2s-listing.ts): a row its owner attached by address, for a
 * sandbox whose connect token is another platform's, pinned to that sandbox's s2s identity on its signed consent
 * (api-contract sandbox.pinIdentity). The pin is the row's `listedSandbox` (the sandbox's own id) and `listedKey` (its
 * key's fingerprint); the directory then takes its card with no connect token (directory.routes.ts listedAnnounce),
 * held to that key, the row's address and the document's own rotation. This platform holds no secret of the sandbox's
 * and signs nothing for it. One row per key: a consent pinning another row moves the pin, and the card, there. */

// The row a pin is asked for, as requireOwnedSandbox reads it.
export interface PinnableRow {
    readonly id: string;
    readonly tunnelId: string;
    readonly daemonUrl: string | null;
}

export interface PinAsk {
    readonly identity: SandboxIdentityV2;
    readonly consent: S2sListingStatement;
    // This platform's api origin (API_URL), the session's email, and the clock, which the consent is held to.
    readonly platform: string;
    readonly account: string;
    readonly now: number;
    // Whether a row here holds the sandbox's connect token: its id is a row's tunnel id.
    readonly homeHere: boolean;
}

export interface PinRefusal {
    readonly code: `BAD_REQUEST` | `CONFLICT`;
    readonly message: string;
}

/* Why this row may not be pinned to this identity, in words the editor shows its owner, or undefined when it may: the
 * document verifies and speaks s2s/2, it is the sandbox at this row's address, the consent is its current key's for
 * this platform and this account, and this platform is not the sandbox's home (where it lists through its token). */
const pinRefusal = (row: PinnableRow, ask: PinAsk): PinRefusal | undefined => {
    const bad = (message: string): PinRefusal => ({ code: `BAD_REQUEST`, message });
    const { identity, consent } = ask;
    const identityCheck = verifyIdentity(identity);
    if (!identityCheck.ok) {
        return bad(`the sandbox's identity document does not verify: ${identityCheck.reason}`);
    }
    if (!speaksS2s(identity)) {
        return bad(`the sandbox's identity document does not speak s2s/2, so it can sign no consent; that sandbox needs an update`);
    }
    if (row.daemonUrl === null) {
        return bad(`this sandbox has no address here yet; attach it by its address first`);
    }
    const address = normalizeAddress(row.daemonUrl);
    if (address === undefined || normalizeAddress(identity.host) !== address) {
        return bad(`the identity document is for ${identity.host}, not this sandbox's address here (${address ?? row.daemonUrl})`);
    }
    const consentCheck = verifyListingStatement(consent, identity, { act: `consent`, platform: ask.platform, account: ask.account, now: ask.now });
    if (!consentCheck.ok) {
        return bad(`the sandbox's consent does not check out: ${consentCheck.reason}`);
    }
    if (identity.sandbox === row.tunnelId || ask.homeHere) {
        return {
            code: `CONFLICT`,
            message: `sandbox ${identity.sandbox}'s home is this platform: it lists here through its connect token, with no pin`,
        };
    }
    return undefined;
};

/* Pins the row to the identity, in one transaction: every other row pinned to its key, or to the key its document says it
 * rotated from, loses its pin and its card (the consent proves the key's holder moved it), and so does this row's own
 * card when it was pinned to another identity before. Each key's lock is taken first, so two pins of one key at the
 * same instant run one after the other, and the second moves the pin as it would a minute later. (2026-12-17) Both
 * used to read the key unheld, and the second write broke the unique `listedKey` and answered 500. */
export const pinRow = async (prisma: PrismaClient, rowId: string, identity: SandboxIdentityV2) =>
    prisma.$transaction(async (tx) => {
        const keys = [...keysOfDocument(identity)];
        // In one order, so two pins naming the same two keys never each hold one and wait for the other.
        for (const key of [...new Set(keys)].toSorted()) {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('listed-key'), hashtext(${key}))`;
        }
        const held = await tx.sandbox.findMany({ where: { listedKey: { in: keys } }, select: { id: true } });
        const others = held.map((row) => row.id).filter((id) => id !== rowId);
        const own = await tx.sandbox.findUniqueOrThrow({ where: { id: rowId }, select: { listedSandbox: true, listedKey: true } });
        const elsewhere = own.listedKey !== null && (own.listedSandbox !== identity.sandbox || !keys.includes(own.listedKey));
        if (others.length > 0) {
            await tx.sandbox.updateMany({ where: { id: { in: others } }, data: { listedSandbox: null, listedKey: null } });
        }
        const dropped = elsewhere ? [...others, rowId] : others;
        if (dropped.length > 0) {
            await tx.directoryListing.deleteMany({ where: { sandboxId: { in: dropped } } });
        }
        const row = await tx.sandbox.update({
            where: { id: rowId },
            data: { listedSandbox: identity.sandbox, listedKey: identity.fingerprint },
            include: { hosted: true },
        });
        return { row, unpinned: others };
    });

/* sandbox.pinIdentity past its owner check: the consent is held to this platform's api origin (API_URL, the one its editor
 * is given and asks the sandbox to consent for) and the session's email; BAD_REQUEST or CONFLICT with the reason, else
 * the pinned row. */
export const pinListedIdentity = async (
    context: OrpcContext,
    row: PinnableRow,
    input: { readonly identity: SandboxIdentityV2; readonly consent: S2sListingStatement },
) => {
    const user = requireUser(context);
    const { identity, consent } = input;
    const homeHere =
        identity.sandbox !== row.tunnelId &&
        (await context.prisma.sandbox.findUnique({ where: { tunnelId: identity.sandbox }, select: { id: true } })) !== null;
    const refusal = pinRefusal(row, { identity, consent, platform: context.config.api.url, account: user.email, now: Date.now(), homeHere });
    if (refusal !== undefined) {
        throw new ORPCError(refusal.code, { message: refusal.message });
    }
    const pinned = await pinRow(context.prisma, row.id, identity);
    context.logger.info({ sandboxId: row.id, listedSandbox: identity.sandbox, unpinned: pinned.unpinned }, `sandbox pinned to a listed identity`);
    return pinned.row;
};

export interface PinnedRow {
    readonly id: string;
    readonly listedSandbox: string;
    readonly listedKey: string;
    readonly daemonUrl: string | null;
}

/* The row pinned to the sandbox a document is about: its id is the pin's, and its key is the document's or the one the
 * document's `prev` says the sandbox rotated from. Read off the document as it came, before anything is verified, so
 * an identity nobody pinned costs one indexed read. The current key's row first, should a rotation leave two. */
export const pinnedRowOf = async (prisma: PrismaClient, identity: SandboxIdentityV2): Promise<PinnedRow | undefined> => {
    const rows = await prisma.sandbox.findMany({
        where: { listedKey: { in: [...keysOfDocument(identity)] }, listedSandbox: identity.sandbox },
        select: { id: true, listedSandbox: true, listedKey: true, daemonUrl: true },
    });
    const row = rows.find((held) => held.listedKey === identity.fingerprint) ?? rows[0];
    return row === undefined || row.listedSandbox === null || row.listedKey === null
        ? undefined
        : { id: row.id, listedSandbox: row.listedSandbox, listedKey: row.listedKey, daemonUrl: row.daemonUrl };
};
