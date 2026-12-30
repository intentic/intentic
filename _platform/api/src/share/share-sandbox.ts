import { SHARE_FILES_MAX, type ShareAccess, type ShareCommitBody, type ShareCreateBody, type ShareSettingsBody, type ShareStatus } from "@intentic/api-contract/ingress";
import { accessChangeRekeys, accessColumnsOf, blobVersionOf, shareStateAt, type ShareStatusRow, shareStatusOf } from "@intentic/api-contract/share-host";
import { Prisma, type Share } from "@intentic/prisma";
import { ishareManifestBlobId } from "@intentic/sandbox-contract/crypto";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { ShareDeps } from "./share-context.js";
import { endShare, expireDueShares, letBlobsGo, runSharePurges } from "./share-lifecycle.js";
import { shareLimitsOf } from "./share-rules.js";
import { uploadKeyOf } from "./share-store.js";

/* WHAT THE SHARING SANDBOX'S ROUTES DO (share-sandbox.routes.ts serves them): each operation takes the caller's own
 * share, already found, and answers what it became or the refusal, in the status the ingress table names. */

export interface Caller {
    readonly id: string;
    readonly ownerId: string;
}

export interface Refusal {
    readonly status: ContentfulStatusCode;
    readonly error: string;
}

export type Outcome<T> = { readonly ok: T } | Refusal;

const refuse = (status: ContentfulStatusCode, error: string): Refusal => ({ status, error });

// What an access is kept as in a share's row.
const accessData = (access: ShareAccess) => ({ ...accessColumnsOf(access), invitees: [...accessColumnsOf(access).invitees] });

const HOLDING_STATES = [`draft`, `live`];
const STORAGE_REFUSAL = `this blob would take the share or the account past its storage`;

// What the account's shares hold in the store now, every sandbox of it and every version held.
export const accountBytes = async (deps: { prisma: Pick<ShareDeps["prisma"], "shareBlob"> }, ownerId: string): Promise<number> => {
    const sum = await deps.prisma.shareBlob.aggregate({ where: { share: { ownerId } }, _sum: { size: true } });
    return Number(sum._sum.size ?? 0n);
};

const statusesOf = async (deps: ShareDeps, rows: readonly ShareStatusRow[]): Promise<ShareStatus[]> => {
    const invites = rows.filter((row) => row.accessKind === `invite`).map((row) => row.id);
    const viewers =
        invites.length === 0
            ? []
            : await deps.prisma.shareViewer.findMany({ where: { shareId: { in: invites }, email: { not: null } }, orderBy: { lastAt: `desc` } });
    const at = deps.now();
    return rows.map((row) => shareStatusOf(row, viewers.filter((viewer) => viewer.shareId === row.id), at));
};

const statusOf = async (deps: ShareDeps, id: string): Promise<ShareStatus> => {
    const [status] = await statusesOf(deps, [await deps.prisma.share.findUniqueOrThrow({ where: { id } })]);
    if (status === undefined) {
        throw new Error(`share ${id} has no status`);
    }
    return status;
};

// Empties the store of what a commit or an ending let go, after the answer.
const purgeLater = (deps: ShareDeps, shareId: string): void =>
    deps.later(`purge`, async () => void (await runSharePurges(deps.prisma, deps.store, deps.logger, { shareId })));

// Why a share cannot take new content: ended (410) or held by an operator (409). Expires one found past its expiry.
export const closedRefusalOf = async (deps: ShareDeps, share: Pick<Share, "id" | "state" | "expiresAt">): Promise<Refusal | undefined> => {
    const state = shareStateAt(share, deps.now());
    if (state === `expired` && share.state !== `expired`) {
        await expireDueShares(deps.prisma, deps.now(), [share.id]);
        purgeLater(deps, share.id);
    }
    switch (state) {
        case `expired`:
            return refuse(410, `this share has expired`);
        case `removed`:
            return refuse(410, `this share was taken down`);
        case `held`:
            return refuse(409, `held`);
        default:
            return undefined;
    }
};

export const createShare = async (deps: ShareDeps, caller: Caller, body: ShareCreateBody): Promise<Outcome<true>> => {
    if (body.expiresAt !== null && body.expiresAt <= deps.now().getTime()) {
        return refuse(400, `expiresAt is past`);
    }
    if ((await accountBytes(deps, caller.ownerId)) >= shareLimitsOf(deps.config).accountMaxBytes) {
        return refuse(413, `this account's shared links hold all the storage it has`);
    }
    // Bytes a share of this id once held go before the id is used again.
    await runSharePurges(deps.prisma, deps.store, deps.logger, { shareId: body.id });
    try {
        await deps.prisma.share.create({
            data: {
                id: body.id,
                sandboxId: caller.id,
                ownerId: caller.ownerId,
                ...accessData(body.access),
                expiresAt: body.expiresAt === null ? null : new Date(body.expiresAt),
                notifyLabel: body.notifyLabel,
            },
        });
    } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === `P2002`) {
            return refuse(409, `that share id is taken`);
        }
        throw error;
    }
    return { ok: true };
};

/* Blobs. */

const writable = (share: Share, now: Date) => ({
    id: share.id,
    sandboxId: share.sandboxId,
    ownerId: share.ownerId,
    version: share.version,
    state: { in: HOLDING_STATES },
    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
});

export interface BlobUpload {
    readonly blobId: string;
    // What content-length declared, when it did.
    readonly declared: number | undefined;
    readonly body: ReadableStream<Uint8Array>;
}

// Charge the account and the pending version before streaming, under the same lock for all its sandboxes. An upload
// without a declared length reserves all it can use. Neither lock lasts through the stream.
const reserveBlob = (deps: ShareDeps, caller: Caller, share: Share, upload: BlobUpload, version: number, storageKey: string): Promise<Outcome<number>> =>
    deps.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('share-upload'), hashtext(${caller.ownerId}))`;
        await tx.$executeRaw`SELECT id FROM "share" WHERE id = ${share.id} FOR UPDATE`;
        if (version <= share.version || !(await tx.share.findUnique({ where: writable(share, deps.now()), select: { id: true } }))) {
            return refuse(409, `the share changed or that version is already committed`);
        }
        const limits = shareLimitsOf(deps.config);
        const shareId = share.id;
        // A sandbox sends a version only once the one before was committed or given up on, and never sends one again: what
        // a given-up version left goes now, or it would be held against the retry, which needs the same room.
        await letBlobsGo(tx, shareId, { live: false, version: { lt: version } });
        const pending = await tx.shareBlob.aggregate({ where: { shareId, live: false }, _sum: { size: true } });
        const used = await accountBytes({ prisma: tx }, caller.ownerId);
        const room = Math.min(limits.blobMaxBytes, limits.shareMaxBytes - Number(pending._sum.size ?? 0n), limits.accountMaxBytes - used);
        const size = upload.declared ?? room;
        if (!Number.isSafeInteger(size) || size <= 0 || size > room || (await tx.shareBlob.count({ where: { shareId, version } })) >= SHARE_FILES_MAX + 1) {
            return refuse(413, STORAGE_REFUSAL);
        }
        await tx.shareBlob.create({ data: { shareId, blobId: upload.blobId, version, storageKey, size: BigInt(size) } });
        return { ok: size };
    });

// Writes the bytes under a reserved row, and lets both go when they ran past `room`; answers the bytes written.
const writeReserved = async (deps: ShareDeps, shareId: string, blobId: string, key: string, upload: BlobUpload, room: number): Promise<number | undefined> => {
    const forget = async () => {
        await deps.store.remove(key);
        await deps.prisma.shareBlob.deleteMany({ where: { shareId, blobId, complete: false } });
    };
    try {
        const bytes = await deps.store.put(key, upload.body, room);
        if (bytes === undefined || bytes === 0 || (upload.declared !== undefined && bytes !== upload.declared)) {
            await forget();
            return undefined;
        }
        return bytes;
    } catch (error) {
        await forget();
        throw error;
    }
};

export const uploadBlob = async (deps: ShareDeps, caller: Caller, share: Share, upload: BlobUpload): Promise<Outcome<true>> => {
    const { blobId } = upload;
    const version = blobVersionOf(blobId);
    if (version === undefined) {
        return refuse(400, `a blob id is f<version>-<index> or manifest-<version>`);
    }
    const key = uploadKeyOf(share.id, blobId);
    // A purge of everything under this id, which a share that had it before left, would take what is about to be written.
    await runSharePurges(deps.prisma, deps.store, deps.logger, { shareId: share.id });
    let reserved: Outcome<number>;
    try {
        reserved = await reserveBlob(deps, caller, share, upload, version, key);
    } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === `P2002`) {
            return refuse(409, `that blob was already written`);
        }
        throw error;
    }
    if (!(`ok` in reserved)) {
        return reserved;
    }
    const bytes = await writeReserved(deps, share.id, blobId, key, upload, reserved.ok);
    if (bytes === undefined) {
        return refuse(413, STORAGE_REFUSAL);
    }
    const finished = await deps.prisma.shareBlob.updateMany({ where: { shareId: share.id, blobId, complete: false }, data: { size: BigInt(bytes), complete: true } });
    if (finished.count === 0) {
        // A commit or a removal let it go while it arrived.
        await deps.store.remove(key);
        return refuse(409, `the share changed while this blob arrived`);
    }
    return { ok: true };
};

/* Commits. */

// The blobs a commit names, with their sizes, or the refusal: a manifest that is not its version's, a blob of a later
// version, one not uploaded, or more than a share may hold.
const namedBlobs = async (tx: Prisma.TransactionClient, deps: ShareDeps, share: Share, body: ShareCommitBody): Promise<Outcome<{ named: string[]; bytes: bigint }>> => {
    if (body.version <= share.version) {
        return refuse(409, `version ${body.version} is not newer than ${share.version}`);
    }
    if (body.manifest !== ishareManifestBlobId(body.version)) {
        return refuse(400, `version ${body.version}'s manifest is ${ishareManifestBlobId(body.version)}`);
    }
    const named = [...new Set([...body.blobs, body.manifest])];
    if (named.some((blobId) => (blobVersionOf(blobId) ?? Number.POSITIVE_INFINITY) > body.version)) {
        return refuse(400, `a version names only blobs of itself or of a version before it`);
    }
    const rows = await tx.shareBlob.findMany({ where: { shareId: share.id, blobId: { in: named }, complete: true }, select: { blobId: true, size: true } });
    const uploaded = new Map(rows.map((row) => [row.blobId, row.size]));
    const missing = named.filter((blobId) => !uploaded.has(blobId));
    if (missing.length > 0) {
        return refuse(409, `not uploaded: ${missing.slice(0, 5).join(`, `)}${missing.length > 5 ? ` and ${missing.length - 5} more` : ``}`);
    }
    const bytes = [...uploaded.values()].reduce((sum, size) => sum + size, 0n);
    if (Number(bytes) > shareLimitsOf(deps.config).shareMaxBytes) {
        return refuse(413, `a share may hold ${shareLimitsOf(deps.config).shareMaxBytes} bytes`);
    }
    return { ok: { named, bytes } };
};

// Swaps the version in at once: the share's row, the named blobs live, every earlier blob it does not name deleted and
// recorded for purging. Lock before checking the list so a sweep cannot drop a pending blob during a commit.
const swapVersion = (deps: ShareDeps, share: Share, body: ShareCommitBody): Promise<Outcome<true>> =>
    deps.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT id FROM "share" WHERE id = ${share.id} FOR UPDATE`;
        const blobs = await namedBlobs(tx, deps, share, body);
        if (!(`ok` in blobs)) {
            return blobs;
        }
        const { named, bytes } = blobs.ok;
        const data: Prisma.ShareUpdateManyMutationInput = { version: body.version, manifestBlobId: body.manifest, bytes, state: `live` };
        if (body.access !== undefined) {
            Object.assign(data, accessData(body.access));
        }
        const moved = await tx.share.updateMany({ where: writable(share, deps.now()), data });
        if (moved.count === 0) {
            return refuse(409, `the share changed while this commit was made`);
        }
        await tx.shareBlob.updateMany({ where: { shareId: share.id, blobId: { in: named } }, data: { live: true } });
        // A blob uploaded for a later version stays.
        await letBlobsGo(tx, share.id, { blobId: { notIn: named }, version: { lte: body.version } });
        if (body.access !== undefined) {
            // A code mailed to an address no longer invited opens nothing.
            await tx.shareSignInCode.deleteMany({ where: { shareId: share.id, email: { notIn: accessData(body.access).invitees } } });
        }
        return { ok: true };
    });

export const commitShare = async (deps: ShareDeps, share: Share, body: ShareCommitBody): Promise<Outcome<ShareStatus>> => {
    const swapped = await swapVersion(deps, share, body);
    if (!(`ok` in swapped)) {
        return swapped;
    }
    purgeLater(deps, share.id);
    return { ok: await statusOf(deps, share.id) };
};

/* Settings, removal, the list. */

export const changeSettings = async (deps: ShareDeps, share: Share, body: ShareSettingsBody): Promise<Outcome<ShareStatus>> => {
    if (body.access !== undefined && accessChangeRekeys(share, body.access)) {
        return refuse(409, `a password set, changed or dropped changes the key: commit it with blobs sealed under the new one`);
    }
    if (body.expiresAt !== undefined && body.expiresAt !== null && body.expiresAt <= deps.now().getTime()) {
        return refuse(400, `expiresAt is past`);
    }
    const data: Prisma.ShareUpdateManyMutationInput = {};
    if (body.access !== undefined) {
        const { accessKind, invitees } = accessData(body.access);
        Object.assign(data, { accessKind, invitees });
    }
    if (body.expiresAt !== undefined) {
        data.expiresAt = body.expiresAt === null ? null : new Date(body.expiresAt);
    }
    if (body.notifyLabel !== undefined) {
        data.notifyLabel = body.notifyLabel;
    }
    const changed = await deps.prisma.$transaction(async (tx) => {
        // A held share takes no content, but who may open it and until when stay its owner's to change.
        const open = { ...writable(share, deps.now()), state: { in: [...HOLDING_STATES, `held`] } };
        const updated = await tx.share.updateMany({ where: { ...open, accessKind: share.accessKind }, data });
        if (updated.count !== 1) {
            return false;
        }
        if (body.access !== undefined) {
            await tx.shareSignInCode.deleteMany({ where: { shareId: share.id, email: { notIn: accessData(body.access).invitees } } });
        }
        return true;
    });
    if (!changed) {
        return refuse(409, `the share changed while its settings were being saved`);
    }
    return { ok: await statusOf(deps, share.id) };
};

// Takes a share down and lets its blobs go; one already expired is marked removed all the same, its owner's word last.
export const removeShare = async (deps: ShareDeps, share: Share): Promise<void> => {
    const at = deps.now();
    await deps.prisma.$transaction(async (tx) => {
        if (!(await endShare(tx, share.id, `removed`, at)) && share.state === `expired`) {
            await tx.share.updateMany({ where: { id: share.id, state: `expired` }, data: { state: `removed`, endedAt: at } });
        }
    });
    purgeLater(deps, share.id);
};

// The caller's shares (all, or the ids named, or none for `[]`), any past their expiry expired on the way.
export const listShares = async (deps: ShareDeps, caller: Caller, ids: readonly string[] | undefined): Promise<ShareStatus[]> => {
    if (ids !== undefined && ids.length === 0) {
        return [];
    }
    const where: Prisma.ShareWhereInput = { sandboxId: caller.id };
    if (ids !== undefined) {
        where.id = { in: [...ids] };
    }
    const found = await deps.prisma.share.findMany({ where, orderBy: { createdAt: `desc` } });
    const due = found.filter((row) => row.state !== `expired` && shareStateAt(row, deps.now()) === `expired`);
    if (due.length === 0) {
        return statusesOf(deps, found);
    }
    await expireDueShares(deps.prisma, deps.now(), due.map((row) => row.id));
    for (const row of due) {
        purgeLater(deps, row.id);
    }
    return statusesOf(deps, await deps.prisma.share.findMany({ where: { id: { in: found.map((row) => row.id) } }, orderBy: { createdAt: `desc` } }));
};
