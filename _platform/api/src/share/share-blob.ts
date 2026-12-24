import { blobAnswer, refuse, type ViewerOutcome, type ViewerRequest } from "@intentic/api-contract/share-host";
import type { Prisma } from "@intentic/prisma";
import type { ShareDeps } from "./share-context.js";
import { countOpen } from "./share-views.js";

/* A BLOB'S CIPHERTEXT, read from the store for a visitor its gate let through. Fetching the manifest counts an open
 * (share-views.ts). */

interface Opened {
    readonly share: { readonly id: string; readonly version: number; readonly accessKind: string; readonly manifestBlobId: string | null; readonly notifyLabel: string | null; readonly owner: { readonly email: string } };
    readonly email: string | null;
}

export const serveBlob = async (
    deps: ShareDeps,
    opened: Opened,
    blobId: string,
    request: ViewerRequest & { readonly range: string | undefined },
): Promise<ViewerOutcome<Response>> => {
    const { share } = opened;
    // A commit or a settings change between the gate and this read must not admit a visitor to a new version.
    const stillOpen: Prisma.ShareWhereInput = {
        state: `live`,
        version: share.version,
        accessKind: share.accessKind,
        OR: [{ expiresAt: null }, { expiresAt: { gt: deps.now() } }],
    };
    if (opened.email !== null) {
        stillOpen.invitees = { has: opened.email };
    }
    const blob = /^[A-Za-z0-9_-]{1,64}$/u.test(blobId)
        ? await deps.prisma.shareBlob.findUnique({ where: { shareId_blobId: { shareId: share.id, blobId }, share: stillOpen } })
        : null;
    if (blob === null || !blob.live || !blob.complete) {
        return refuse(404, `not-found`);
    }
    const answer = await blobAnswer(Number(blob.size), request.range, (range) => deps.store.read(blob.storageKey, range));
    if (answer === undefined) {
        deps.logger.error({ shareId: share.id, blobId }, `shared links: a live blob is missing from the store`);
        return refuse(404, `not-found`);
    }
    if (blobId === share.manifestBlobId && answer.status !== 416) {
        await countOpen(deps, { id: share.id, notifyLabel: share.notifyLabel, ownerEmail: share.owner.email }, { email: opened.email, ...request }).catch((error: Error) =>
            deps.logger.warn({ err: error, shareId: share.id }, `shared links: an open could not be counted`),
        );
    }
    return { ok: answer };
};
