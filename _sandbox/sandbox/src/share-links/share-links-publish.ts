import { bytesToBase64Url, ishareManifestBlobId, newContentKey, type RandomSource } from "@intentic/sandbox-contract/crypto";
import type { ShareLinkKeeper, ShareLinkSource, ShareManifestFile } from "@intentic/sandbox-contract/schemas/share-link";
import { errorMessage } from "@intentic/base/errors";
import { opt } from "../opt.js";
import { type LinkKeeper, LinkKeeperError } from "./link-keeper.js";
import type { AccessKeys } from "./share-links-keys.js";
import { masterOf } from "./share-links-keys.js";
import { LimitRefusal, manifestOf } from "./share-links-limits.js";
import { type SealTarget, uploadBytes, uploadFile } from "./share-links-seal.js";
import { type Snapshot, SnapshotRefusal } from "./share-links-snapshot.js";
import type { ShareLinkStore, StoredLink } from "./share-links-store.js";
import { withStatus } from "./share-links-view.js";

// PUTTING A VERSION UP. Every version of a link's copy is new blobs, `f<version>-<index>` sealed under a content key of
// its own and the version's manifest (carrying that key) sealed under the link's master, made the link's content by one
// commit, so a viewer never reads half of an update. A failed upload leaves the link
// `failed` with a sentence, still opening its last committed copy if it had one; Update tries again under a version never
// used before, since a keeper writes a blob id once.

export type ShareLinkErrorCode = "BAD_REQUEST" | "NOT_FOUND" | "CONFLICT" | "PAYLOAD_TOO_LARGE" | "SERVICE_UNAVAILABLE";

// A refusal the routes answer as it is, in a sentence.
export class ShareLinkError extends Error {
    constructor(
        readonly code: ShareLinkErrorCode,
        message: string,
    ) {
        super(message);
        this.name = "ShareLinkError";
    }
}

const keeperRefusal = (error: LinkKeeperError): ShareLinkError => {
    if (error.failure === "no-platform" || error.failure === "not-offered" || error.failure === "unreachable") {
        return new ShareLinkError("SERVICE_UNAVAILABLE", error.message);
    }
    if (error.status === 413) {
        return new ShareLinkError("PAYLOAD_TOO_LARGE", error.message);
    }
    return new ShareLinkError(error.failure === "unknown" ? "NOT_FOUND" : "CONFLICT", error.message);
};

// A failure on the way, as the refusal a route answers; anything not worded here goes on as the fault it is.
const refusalOf = (error: Error): Error => {
    if (error instanceof LinkKeeperError) {
        return keeperRefusal(error);
    }
    if (error instanceof SnapshotRefusal) {
        return new ShareLinkError(error.missing ? "NOT_FOUND" : "BAD_REQUEST", error.message);
    }
    if (error instanceof LimitRefusal) {
        return new ShareLinkError("PAYLOAD_TOO_LARGE", error.message);
    }
    return error;
};

// The work, its failures worded for the route.
export const refusing = <T>(work: () => Promise<T>): Promise<T> =>
    work().catch((error: Error) => {
        throw refusalOf(error);
    });

export interface LinkContext {
    readonly store: ShareLinkStore;
    readonly keepers: Readonly<Record<ShareLinkKeeper, LinkKeeper>>;
    readonly snapshot: (source: ShareLinkSource, title: string, now: number) => Promise<Snapshot>;
    readonly now: () => number;
    readonly random: RandomSource | undefined;
}

export const keeperOf = (context: Pick<LinkContext, "keepers">, link: Pick<StoredLink, "keptBy">): LinkKeeper => context.keepers[link.keptBy ?? "platform"];

// The next version a link may take, recorded as taken before any blob goes, so a crash mid-upload never reuses its ids.
const nextVersion = async (context: LinkContext, link: StoredLink): Promise<number> => {
    const version = Math.max(link.version, link.attempted) + 1;
    await context.store.patch(link.id, (current) => ({ ...current, attempted: Math.max(current.attempted, version) }));
    return version;
};

const targetOf = (context: LinkContext, link: StoredLink, key: Uint8Array): SealTarget => ({ keeper: keeperOf(context, link), id: link.id, key, random: context.random });

// Save the candidate before committing, including a re-key's new master. A lost commit response can then be
// recovered from a subsequent list, without guessing which version or key to use for the next update.
const commit = async (context: LinkContext, link: StoredLink, next: NonNullable<StoredLink["pending"]>, rekey?: AccessKeys): Promise<StoredLink> => {
    const { version } = next;
    const manifest = ishareManifestBlobId(version);
    const blobs = [...next.manifest.files.map((file) => file.blob), manifest];
    await context.store.patch(link.id, (current) => ({ ...current, pending: next }));
    const status = await keeperOf(context, link).commit(link.id, { version, manifest, blobs, ...opt("access", rekey?.enforced) });
    return (await context.store.patch(link.id, (current) => withStatus(current, status))) ?? link;
};

// Uploads a snapshot as the link's next version and commits it, with the new access on a re-key. A failure marks the
// link failed, except a re-key's, which leaves the link as it was (its old key and copy still open) and throws.
export const publish = async (context: LinkContext, link: StoredLink, snapshot: Snapshot, master: Uint8Array, rekey?: AccessKeys): Promise<StoredLink> => {
    const version = await nextVersion(context, link);
    const content = newContentKey(context.random);
    const key = bytesToBase64Url(content);
    const taken = context.now();
    try {
        const files: ShareManifestFile[] = [];
        for (const [index, file] of snapshot.files.entries()) {
            const blob = `f${String(version)}-${String(index)}`;
            files.push({ path: file.path, type: file.type, size: await uploadFile(targetOf(context, link, content), blob, file), blob });
        }
        const manifest = ishareManifestBlobId(version);
        const parts = { version, title: link.title, kind: snapshot.kind, entry: snapshot.entry, key, files, createdAt: link.createdAt, updatedAt: taken };
        await uploadBytes(targetOf(context, link, master), manifest, Buffer.from(JSON.stringify(manifestOf(parts))));
        return await commit(context, link, {
            version,
            title: link.title,
            updatedAt: taken,
            manifest: { kind: snapshot.kind, entry: snapshot.entry, key, files },
            access: rekey?.stored ?? link.access,
            ...opt("masterKey", rekey === undefined ? link.masterKey : rekey.masterKey),
        }, rekey);
    } catch (error) {
        if (rekey !== undefined || !(error instanceof Error)) {
            throw error;
        }
        const sentence = errorMessage(error);
        return (await context.store.patch(link.id, (current) => ({ ...current, state: "failed", error: sentence }))) ?? link;
    }
};

// A new manifest over the files the link already holds, for a title change or, with `rekey`, a new password (a new
// master): no file's blob is sent again, so what the link opens stays exactly what was shared. A re-key that fails leaves
// the link as it was and throws.
export const resealManifest = async (context: LinkContext, link: StoredLink, title: string, rekey?: AccessKeys): Promise<StoredLink> => {
    const held = link.manifest;
    if (held === undefined || link.version === 0) {
        return link;
    }
    const version = await nextVersion(context, link);
    const manifest = ishareManifestBlobId(version);
    const parts = { version, title, kind: held.kind, entry: held.entry, key: held.key, files: held.files, createdAt: link.createdAt, updatedAt: link.updatedAt };
    await uploadBytes(targetOf(context, link, rekey?.master ?? masterOf(link)), manifest, Buffer.from(JSON.stringify(manifestOf(parts))));
    const masterKey = rekey === undefined ? link.masterKey : rekey.masterKey;
    return commit(context, link, { version, title, updatedAt: link.updatedAt, manifest: held, access: rekey?.stored ?? link.access, ...opt("masterKey", masterKey) }, rekey);
};

