import { createReadStream } from "node:fs";
import { mkdir, open, readFile, readdir, rm, stat } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { SHARE_ACCOUNT_MAX_BYTES, SHARE_FILE_MAX_BYTES, SHARE_MAX_BYTES, type ShareAccess } from "@intentic/api-contract/ingress";
import {
    accessColumnsOf,
    anonymousVisitorKey,
    blobAnswer,
    blobVersionOf,
    clientKeyOf,
    gateOf,
    mintSharePass,
    openSharePass,
    passwordOpens,
    refuse,
    SHARE_UNLOCK_LIMITS,
    SHARE_VIEW_EVERY_MS,
    type ShareKeeper,
    shareStateAt,
    shareStatusOf,
    type ShareStatusRow,
    type ViewerOutcome,
    type ViewerRequest,
    viewerStatusOf,
} from "@intentic/api-contract/share-host";
import { clientNetwork } from "@intentic/base/client-network";
import { undefinedIfMissing } from "@intentic/base/errors";
import { webStream } from "@intentic/base/web-stream";
import { ishareManifestBlobId } from "@intentic/sandbox-contract/crypto";
import { z } from "zod";
import { remoteIpOf } from "../http/remote-ip.js";
import { contentTypeOf } from "../public/public-files.js";
import { defineDocument } from "../store/evolution/documents.js";
import { openDocument } from "../store/open-document.js";
import { rateWindow } from "../store/rate-window.js";
import { type LinkKeeper, LinkKeeperError } from "./link-keeper.js";

// THIS SANDBOX AS A LINK'S KEEPER: the same sealed blobs the platform would hold, on the history volume, opened at this
// sandbox's own public address (bootstrap/netd-door.ts) by the same viewer, under the same rules
// (@intentic/api-contract/share-host). It holds what the platform holds and no more: ciphertext, who may open it as a
// password's check digest, and counts; the keys stay in the auth root (share-links-store.ts). What needs the platform is
// refused rather than half done: it cannot tell an invited address from another, mail its owner, or take a report.

const CopySchema = z.object({
    id: z.string(),
    access: z.discriminatedUnion("kind", [z.object({ kind: z.literal("link") }), z.object({ kind: z.literal("password"), salt: z.string(), checkDigest: z.string() })]),
    // A removed copy stays as this line alone, so its link says it was taken down rather than that there never was one.
    state: z.enum(["draft", "live", "expired", "removed"]),
    createdAt: z.number(),
    updatedAt: z.number(),
    expiresAt: z.number().nullable(),
    version: z.number().int().nonnegative(),
    bytes: z.number(),
    views: z.number().int().nonnegative(),
    lastViewedAt: z.number().nullable(),
});
type Copy = z.infer<typeof CopySchema>;

export const shareCopiesDocument = defineDocument({
    root: "history",
    path: "share-copies.json",
    portability: "identity",
    note: "Share again what this sandbox served from its own address: those links open there and nowhere else.",
    schema: z.object({ copies: z.array(CopySchema) }),
});

export interface SandboxKeeper extends LinkKeeper {
    // What its links' visitors are answered (shareHostApp).
    readonly visitors: ShareKeeper;
}

export interface SandboxKeeperDeps {
    readonly historyRoot: string;
    // The address its links are made on; absent on a sandbox with none.
    readonly origin: string | undefined;
    readonly now?: () => number;
}

const LIMITS = { fileMaxBytes: SHARE_FILE_MAX_BYTES, shareMaxBytes: SHARE_MAX_BYTES, accountMaxBytes: SHARE_ACCOUNT_MAX_BYTES };

type Row = ShareStatusRow & { readonly manifestBlobId: string | null };

// A copy in the columns the shared rules read.
const rowOf = (copy: Copy): Row => ({
    ...accessColumnsOf(copy.access),
    id: copy.id,
    state: copy.state,
    createdAt: new Date(copy.createdAt),
    updatedAt: new Date(copy.updatedAt),
    expiresAt: copy.expiresAt === null ? null : new Date(copy.expiresAt),
    version: copy.version,
    bytes: BigInt(copy.bytes),
    notifyLabel: null,
    views: copy.views,
    lastViewedAt: copy.lastViewedAt === null ? null : new Date(copy.lastViewedAt),
    manifestBlobId: copy.version === 0 ? null : ishareManifestBlobId(copy.version),
});

const enforceable = (access: ShareAccess, notifyLabel: string | null | undefined): Copy["access"] => {
    if (access.kind === "invite") {
        throw new LinkKeeperError("refused", "a link this sandbox serves itself cannot be kept to invited people: only the platform can check who they are");
    }
    if (typeof notifyLabel === "string") {
        throw new LinkKeeperError("refused", "a link this sandbox serves itself cannot email you when it is opened: only the platform can");
    }
    return access;
};

export const sandboxKeeper = ({ historyRoot, origin, now = Date.now }: SandboxKeeperDeps): SandboxKeeper => {
    const file = openDocument(shareCopiesDocument, join(historyRoot, shareCopiesDocument.path), { fallback: () => ({ copies: [] }) });
    const blobsRoot = join(historyRoot, "share-copies");
    const dirOf = (id: string): string => join(blobsRoot, id);

    const find = async (id: string): Promise<Copy | undefined> => (await file.read()).copies.find((copy) => copy.id === id);
    const patch = (id: string, change: (copy: Copy) => Copy): Promise<unknown> =>
        file.update((current) => ({ copies: current.copies.map((copy) => (copy.id === id ? change(copy) : copy)) }));
    const letGo = async (id: string, state: "expired" | "removed"): Promise<void> => {
        await patch(id, (copy) => ({ ...copy, state, bytes: 0 }));
        await rm(dirOf(id), { recursive: true, force: true });
    };
    // Every copy as it stands now, the blobs of one past its date deleted on the way.
    const standing = async (): Promise<Copy[]> => {
        const at = new Date(now());
        for (const copy of (await file.read()).copies) {
            if (copy.state !== "expired" && shareStateAt(rowOf(copy), at) === "expired") {
                await letGo(copy.id, "expired");
            }
        }
        return (await file.read()).copies;
    };
    const statusOf = (copy: Copy) => shareStatusOf(rowOf(copy), [], new Date(now()));
    // A copy its owner can still change, or why not.
    const kept = async (id: string): Promise<Copy> => {
        const copy = (await standing()).find((entry) => entry.id === id);
        if (copy === undefined) {
            throw new LinkKeeperError("unknown", "this sandbox no longer keeps this link");
        }
        if (copy.state === "expired" || copy.state === "removed") {
            throw new LinkKeeperError("gone", "this link has expired or was taken down");
        }
        return copy;
    };
    const changed = async (id: string, change: (copy: Copy) => Copy) => {
        await patch(id, change);
        return statusOf((await find(id)) ?? (await kept(id)));
    };

    return {
        registered: () => origin !== undefined,
        list: async (ids) => {
            const copies = await standing();
            const named = ids === undefined ? copies : copies.filter((copy) => ids.includes(copy.id));
            const usedBytes = copies.reduce((sum, copy) => sum + copy.bytes, 0);
            return { origin: origin ?? "", limits: { ...LIMITS, usedBytes }, shares: named.map(statusOf) };
        },
        create: async ({ id, access, expiresAt, notifyLabel }) => {
            if (origin === undefined) {
                throw new LinkKeeperError("unreachable", "this sandbox has no public address to serve a shared link from");
            }
            const at = now();
            const copy: Copy = { id, access: enforceable(access, notifyLabel), state: "draft", createdAt: at, updatedAt: at, expiresAt, version: 0, bytes: 0, views: 0, lastViewedAt: null };
            await file.update((current) => ({ copies: [...current.copies, copy] }));
            return { id, origin };
        },
        blob: async (id, blobId, body) => {
            await kept(id);
            await mkdir(dirOf(id), { recursive: true });
            // Written once, as a blob is on the platform: a version never changes under a visitor.
            const handle = await open(join(dirOf(id), blobId), "wx", 0o600);
            try {
                await handle.writeFile(body.chunks);
            } finally {
                await handle.close();
            }
        },
        commit: async (id, { version, blobs, access }) => {
            const copy = await kept(id);
            const enforced = access === undefined ? copy.access : enforceable(access, undefined);
            const sizes = await Promise.all(blobs.map((blobId) => stat(join(dirOf(id), blobId)).then(({ size }) => size, undefinedIfMissing)));
            const present = sizes.filter((size) => size !== undefined);
            if (version <= copy.version || present.length < blobs.length) {
                throw new LinkKeeperError("refused", "part of the copy never arrived: share it again");
            }
            const bytes = present.reduce((sum, size) => sum + size, 0);
            const status = await changed(id, (current) => ({ ...current, access: enforced, state: "live", version, bytes, updatedAt: now() }));
            const named = new Set(blobs);
            for (const left of (await readdir(dirOf(id))).filter((name) => !named.has(name))) {
                await rm(join(dirOf(id), left), { force: true });
            }
            return status;
        },
        settings: async (id, { access, expiresAt, notifyLabel }) => {
            const copy = await kept(id);
            const enforced = enforceable(access ?? copy.access, notifyLabel);
            return changed(id, (current) => ({ ...current, access: enforced, expiresAt: expiresAt === undefined ? current.expiresAt : expiresAt }));
        },
        remove: (id) => letGo(id, "removed"),
        visitors: visitorsOf({ now, find, dirOf, patch }),
    };
};

interface Kept {
    readonly now: () => number;
    readonly find: (id: string) => Promise<Copy | undefined>;
    readonly dirOf: (id: string) => string;
    readonly patch: (id: string, change: (copy: Copy) => Copy) => Promise<unknown>;
}

// The viewer's build, resolved through its package's own export so it is found in a checkout and in the image alike.
const viewerDist = (): string | undefined => {
    try {
        return dirname(fileURLToPath(import.meta.resolve("@intentic/share-viewer/page")));
    } catch {
        // allow(silent-catch): an image without the viewer answers every link with a 503 that says so.
        return undefined;
    }
};

// What a link's visitor is answered. Its passes, the tries at a password and the visitors already counted this hour are
// this process's: a restart asks for the password again, and may count somebody twice.
const visitorsOf = ({ now, find, dirOf, patch }: Kept): ShareKeeper => {
    const passKey = randomBytes(32);
    const salt = randomBytes(32).toString("hex");
    const byClient = rateWindow(SHARE_UNLOCK_LIMITS.perClient.windowMs);
    const byShare = rateWindow(SHARE_UNLOCK_LIMITS.perShare.windowMs);
    const counted = rateWindow(SHARE_VIEW_EVERY_MS);

    // The copy a link opens, or why it opens none.
    const opened = async (id: string): Promise<ViewerOutcome<Row>> => {
        const copy = await find(id);
        if (copy === undefined || copy.state === "draft") {
            return refuse(404, "not-found");
        }
        const row = rowOf(copy);
        return shareStateAt(row, new Date(now())) === "live" ? { ok: row } : refuse(410, "gone");
    };
    const tooMany = (id: string, request: ViewerRequest): number | undefined => {
        if (
            byClient.limited(
                `${id}:${clientKeyOf(request.ip === undefined ? undefined : clientNetwork(request.ip))}`,
                SHARE_UNLOCK_LIMITS.perClient.max,
                now(),
            )
        ) {
            return SHARE_UNLOCK_LIMITS.perClient.windowMs;
        }
        return byShare.limited(id, SHARE_UNLOCK_LIMITS.perShare.max, now()) ? SHARE_UNLOCK_LIMITS.perShare.windowMs : undefined;
    };

    return {
        viewerDist,
        viewerFile: async (path) => {
            const body = await readFile(path).catch(undefinedIfMissing);
            return body === undefined ? undefined : { body, type: contentTypeOf(path).type };
        },
        ipOf: (headers) => remoteIpOf({ req: { header: (name) => headers.get(name) ?? undefined } }),
        status: async (id) => {
            const copy = await find(id);
            return viewerStatusOf(copy && rowOf(copy), { googleClientId: null, sender: { name: "", email: null }, reports: false }, new Date(now()));
        },
        unlock: async (id, check, request) => {
            const share = await opened(id);
            if (!("ok" in share)) {
                return share;
            }
            const row = share.ok;
            if (gateOf(row) !== "password") {
                return refuse(400, "bad-request");
            }
            const waitMs = tooMany(id, request);
            if (waitMs !== undefined) {
                return refuse(429, "too-many-attempts", waitMs / 1000);
            }
            return passwordOpens(row, check)
                ? { ok: { ...mintSharePass(passKey, row, undefined, new Date(now())), manifest: row.manifestBlobId ?? "" } }
                : refuse(403, "wrong-password");
        },
        blob: async (id, blobId, request) => {
            const share = await opened(id);
            if (!("ok" in share)) {
                return share;
            }
            const row = share.ok;
            if (gateOf(row) !== "none" && (request.pass === undefined || openSharePass(passKey, row, request.pass, new Date(now())) === undefined)) {
                return refuse(401, "pass-required");
            }
            // A blob of a version still on its way is not the link's yet.
            const version = blobVersionOf(blobId);
            const path = join(dirOf(id), blobId);
            const size = version === undefined || version > row.version ? undefined : (await stat(path).catch(undefinedIfMissing))?.size;
            const answer =
                size === undefined
                    ? undefined
                    : await blobAnswer(size, request.range, async (range) =>
                          webStream(Readable.toWeb(createReadStream(path, range === undefined ? {} : { start: range.start, end: range.end - 1 }))),
                      );
            if (answer === undefined) {
                return refuse(404, "not-found");
            }
            const visitor = `${id}:${anonymousVisitorKey(salt, request.ip, request.userAgent)}`;
            if (blobId === row.manifestBlobId && answer.status !== 416 && !counted.limited(visitor, 1, now())) {
                await patch(id, (copy) => ({ ...copy, views: copy.views + 1, lastViewedAt: now() }));
            }
            return { ok: answer };
        },
    };
};
