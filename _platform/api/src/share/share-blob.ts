import type { Prisma } from "@intentic/prisma";
import type { ShareDeps } from "./share-context.js";
import type { ByteRange } from "./share-store.js";
import { countOpen } from "./share-views.js";
import type { ViewerOutcome } from "./share-viewer.js";

/* A BLOB'S CIPHERTEXT, as a viewer reads it: whole, or the one range a chunk sits in (ishareChunkSpan), always
 * `application/octet-stream`. A link can become gated, held or removed without changing its blob URLs. Every read
 * therefore checks access at the origin. Fetching the manifest counts an open (share-views.ts). */

// What a Range header asks of a blob of `size` bytes: the whole (undefined, also for a header this does not read, as
// RFC 9110 lets a server do), one range, or one that lies outside it.
const rangeOf = (header: string | undefined, size: number): ByteRange | `unsatisfiable` | undefined => {
    const match = /^bytes=(\d*)-(\d*)$/u.exec(header?.trim() ?? ``);
    if (match === null || (match[1] === `` && match[2] === ``)) {
        return undefined;
    }
    const [, first = ``, last = ``] = match;
    if (first === ``) {
        const suffix = Number(last);
        return suffix === 0 || size === 0 ? `unsatisfiable` : { start: Math.max(0, size - suffix), end: size };
    }
    const start = Number(first);
    if (start >= size || (last !== `` && Number(last) < start)) {
        return `unsatisfiable`;
    }
    return { start, end: last === `` ? size : Math.min(Number(last) + 1, size) };
};

interface Opened {
    readonly share: { readonly id: string; readonly version: number; readonly accessKind: string; readonly manifestBlobId: string | null; readonly notifyLabel: string | null; readonly owner: { readonly email: string } };
    readonly email: string | null;
}

export const serveBlob = async (
    deps: ShareDeps,
    opened: Opened,
    blobId: string,
    request: { readonly range: string | undefined; readonly ip: string | undefined; readonly userAgent: string | undefined },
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
        return { status: 404, body: { error: `not-found` } };
    }
    const size = Number(blob.size);
    const range = rangeOf(request.range, size);
    const cache = `private, no-store`;
    if (range === `unsatisfiable`) {
        return { ok: new Response(null, { status: 416, headers: { "content-range": `bytes */${size}`, "cache-control": cache } }) };
    }
    const body = await deps.store.read(blob.storageKey, range);
    if (body === undefined) {
        deps.logger.error({ shareId: share.id, blobId }, `shared links: a live blob is missing from the store`);
        return { status: 404, body: { error: `not-found` } };
    }
    if (blobId === share.manifestBlobId) {
        await countOpen(deps, { id: share.id, notifyLabel: share.notifyLabel, ownerEmail: share.owner.email }, { email: opened.email, ...request }).catch((error: Error) =>
            deps.logger.warn({ err: error, shareId: share.id }, `shared links: an open could not be counted`),
        );
    }
    const headers = new Headers({ "content-type": `application/octet-stream`, "accept-ranges": `bytes`, "cache-control": cache });
    if (range === undefined) {
        headers.set(`content-length`, String(size));
        return { ok: new Response(body, { status: 200, headers }) };
    }
    headers.set(`content-length`, String(range.end - range.start));
    headers.set(`content-range`, `bytes ${range.start}-${range.end - 1}/${size}`);
    return { ok: new Response(body, { status: 206, headers }) };
};
