import {
    type ShareAccess,
    type ShareLimits,
    type ShareListAnswer,
    SharePassSchema,
    type ShareStatus,
    SHARE_VIEWER_PATHS,
    ShareViewerErrorSchema,
    shareViewerPath,
    ShareViewerStatusSchema,
} from "@intentic/api-contract/ingress";
import { shareHostApp } from "@intentic/api-contract/share-host";
import {
    base64UrlToBytes,
    bytesToBase64Url,
    contentKeyFromText,
    ishareManifestBlobId,
    ishareMasterKey,
    ishareOpen,
    isharePasswordCheck,
    isharePasswordCheckDigest,
    isharePasswordKey,
    linkSecretFromText,
} from "@intentic/sandbox-contract/crypto";
import { type ShareManifest, ShareManifestSchema } from "@intentic/sandbox-contract/schemas/share-link";
import { opt } from "../opt.js";
import { type LinkKeeper, LinkKeeperError } from "./link-keeper.js";
import type { SandboxKeeper } from "./sandbox-keeper.js";
import type { ShareLinkStore, StoredLink } from "./share-links-store.js";

// A platform held in memory for the suites: it keeps blobs as they arrive, commits as the real one does (a version past
// the last, every named blob uploaded, the older blobs it does not name deleted) and answers its counts.

interface FakeShare {
    readonly id: string;
    access: ShareAccess;
    expiresAt: number | null;
    notifyLabel: string | null;
    version: number;
    manifest: string | undefined;
    named: string[];
    state: ShareStatus["state"];
    views: number;
}

export interface FakePlatform extends LinkKeeper {
    readonly shares: Map<string, FakeShare>;
    readonly blobs: Map<string, Uint8Array>;
    readonly uploads: string[];
    readonly commits: { readonly id: string; readonly version: number; readonly blobs: readonly string[]; readonly access?: ShareAccess }[];
    limits: ShareLimits;
    // What it answers: as itself, as a platform that keeps no shares, or as one that cannot be reached.
    mode: "ok" | "not-offered" | "unreachable";
    isRegistered: boolean;
    // The next blob upload whose id this names fails, as a dropped connection would.
    failBlob: string | undefined;
    loseCommitAnswer: boolean;
}

const key = (id: string, blobId: string): string => `${id}/${blobId}`;

const collect = async (chunks: AsyncIterable<Uint8Array>): Promise<Uint8Array> => {
    const parts: Uint8Array[] = [];
    for await (const chunk of chunks) {
        parts.push(chunk);
    }
    return Buffer.concat(parts);
};

export const fakePlatform = (): FakePlatform => {
    const shares = new Map<string, FakeShare>();
    const blobs = new Map<string, Uint8Array>();
    const uploads: string[] = [];
    const commits: FakePlatform["commits"] = [];
    const stored = (id: string): number =>
        [...blobs].filter(([name]) => name.startsWith(`${id}/`)).reduce((sum, [, bytes]) => sum + bytes.length, 0);
    const statusOf = (share: FakeShare): ShareStatus => ({
        id: share.id,
        state: share.state,
        createdAt: 1,
        updatedAt: 1,
        version: share.version,
        bytes: stored(share.id),
        expiresAt: share.expiresAt,
        access: share.access.kind === "invite" ? { kind: "invite", emails: share.access.emails } : { kind: share.access.kind },
        notifyLabel: share.notifyLabel,
        views: share.views,
        lastViewedAt: share.views > 0 ? 5 : null,
        viewers: [],
    });
    const reachable = (): void => {
        if (!fake.isRegistered) {
            throw new LinkKeeperError("no-platform", "this sandbox is not registered with a platform");
        }
        if (fake.mode === "unreachable") {
            throw new LinkKeeperError("unreachable", "the platform could not be reached (connect ECONNREFUSED)");
        }
        if (fake.mode === "not-offered") {
            throw new LinkKeeperError("not-offered", "the platform this sandbox is registered with does not keep shared links", 503);
        }
    };
    const shareOf = (id: string): FakeShare => {
        reachable();
        const share = shares.get(id);
        if (share === undefined) {
            throw new LinkKeeperError("unknown", "the platform no longer knows this link", 404);
        }
        return share;
    };
    const fake: FakePlatform = {
        shares,
        blobs,
        uploads,
        commits,
        limits: { fileMaxBytes: 100 * 2 ** 20, shareMaxBytes: 250 * 2 ** 20, accountMaxBytes: 2 * 2 ** 30, usedBytes: 0 },
        mode: "ok",
        isRegistered: true,
        failBlob: undefined,
        loseCommitAnswer: false,
        registered: () => fake.isRegistered,
        list: async (ids): Promise<ShareListAnswer> => {
            reachable();
            const named = ids === undefined ? [...shares.values()] : ids.flatMap((id) => shares.get(id) ?? []);
            return { origin: "https://share.example", limits: { ...fake.limits }, shares: named.map(statusOf) };
        },
        create: async (body) => {
            reachable();
            shares.set(body.id, {
                id: body.id,
                access: body.access,
                expiresAt: body.expiresAt,
                notifyLabel: body.notifyLabel,
                version: 0,
                manifest: undefined,
                named: [],
                state: "draft",
                views: 0,
            });
            return { id: body.id, origin: "https://share.example" };
        },
        blob: async (id, blobId, body) => {
            shareOf(id);
            if (blobs.has(key(id, blobId))) {
                throw new LinkKeeperError("refused", "the platform refused: blob already written", 409);
            }
            if (fake.failBlob === blobId) {
                fake.failBlob = undefined;
                throw new LinkKeeperError("unreachable", "the platform could not be reached (socket hang up)");
            }
            const bytes = await collect(body.chunks);
            if (bytes.length !== body.length) {
                throw new Error(`blob ${blobId}: said ${String(body.length)} bytes, sent ${String(bytes.length)}`);
            }
            blobs.set(key(id, blobId), bytes);
            uploads.push(blobId);
        },
        commit: async (id, body) => {
            const share = shareOf(id);
            if (body.version <= share.version || body.blobs.some((blob) => !blobs.has(key(id, blob)))) {
                throw new LinkKeeperError("refused", "the platform refused: bad commit", 409);
            }
            for (const name of share.named.filter((blob) => !body.blobs.includes(blob))) {
                blobs.delete(key(id, name));
            }
            share.version = body.version;
            share.manifest = body.manifest;
            share.named = [...body.blobs];
            share.state = "live";
            if (body.access !== undefined) {
                share.access = body.access;
            }
            commits.push({ id, version: body.version, blobs: [...body.blobs], ...opt("access", body.access) });
            if (fake.loseCommitAnswer) {
                fake.loseCommitAnswer = false;
                throw new LinkKeeperError("unreachable", "lost commit response");
            }
            return statusOf(share);
        },
        settings: async (id, body) => {
            const share = shareOf(id);
            if (body.access !== undefined) {
                share.access = body.access;
            }
            if (body.expiresAt !== undefined) {
                share.expiresAt = body.expiresAt;
            }
            if (body.notifyLabel !== undefined) {
                share.notifyLabel = body.notifyLabel;
            }
            return statusOf(share);
        },
        remove: async (id) => {
            const share = shareOf(id);
            for (const name of share.named) {
                blobs.delete(key(id, name));
            }
            shares.delete(id);
        },
    };
    return fake;
};

export interface Opened {
    readonly manifest: ShareManifest;
    readonly files: ReadonlyMap<string, Uint8Array>;
}

const idAndSecretOf = (url: string): { readonly id: string; readonly secret: Uint8Array } => {
    const { pathname, hash } = new URL(url);
    const secret = linkSecretFromText(hash);
    if (secret === undefined) {
        throw new Error(`${url} carries no key`);
    }
    return { id: pathname.split("/").at(-1) ?? "", secret };
};

// The manifest and every file, opened with a link's master from the blobs its keeper hands out. Undefined when the key
// does not open them.
const opened = async (master: Uint8Array, manifestId: string, read: (blobId: string) => Promise<Uint8Array | undefined>): Promise<Opened | undefined> => {
    const blob = async (sealedUnder: Uint8Array, blobId: string): Promise<Uint8Array | undefined> => {
        const bytes = await read(blobId);
        return bytes === undefined ? undefined : ishareOpen(sealedUnder, blobId, bytes);
    };
    const manifestBytes = await blob(master, manifestId);
    if (manifestBytes === undefined) {
        return undefined;
    }
    const manifest = ShareManifestSchema.parse(JSON.parse(Buffer.from(manifestBytes).toString("utf8")));
    const content = contentKeyFromText(manifest.key);
    const files = new Map<string, Uint8Array>();
    for (const file of manifest.files) {
        const bytes = content === undefined ? undefined : await blob(content, file.blob);
        if (bytes === undefined) {
            return undefined;
        }
        files.set(file.path, bytes);
    }
    return { manifest, files };
};

// A link opened as a recipient's browser would: the key from its fragment (and the password), the manifest, every file.
export const openLink = async (fake: FakePlatform, url: string, password?: string): Promise<Opened | undefined> => {
    const { id, secret } = idAndSecretOf(url);
    const share = fake.shares.get(id);
    if (share === undefined || share.manifest !== ishareManifestBlobId(share.version)) {
        return undefined;
    }
    let passwordKey: Uint8Array | undefined;
    if (share.access.kind === "password" && password !== undefined) {
        passwordKey = await isharePasswordKey({ id, password, salt: base64UrlToBytes(share.access.salt) ?? new Uint8Array() });
        if (Buffer.from(isharePasswordCheckDigest(isharePasswordCheck(id, passwordKey))).toString("hex") !== share.access.checkDigest) {
            return undefined;
        }
    }
    const master = ishareMasterKey(passwordKey === undefined ? { id, secret } : { id, secret, passwordKey });
    return opened(master, share.manifest, async (blobId) => fake.blobs.get(key(id, blobId)));
};

// The same for a link this sandbox keeps, over the routes its visitors reach; what stopped it, when it does not open.
export const openHere = async (keeper: Pick<SandboxKeeper, "visitors">, url: string, password?: string, headers: Record<string, string> = {}): Promise<Opened | string> => {
    const { id, secret } = idAndSecretOf(url);
    const app = shareHostApp(keeper.visitors);
    const status = ShareViewerStatusSchema.parse(await (await app.request(shareViewerPath(SHARE_VIEWER_PATHS.status, { id }))).json());
    if (status.state !== "live") {
        return status.state;
    }
    let { manifest } = status;
    let master = ishareMasterKey({ id, secret });
    const sent: Record<string, string> = { ...headers };
    if (status.gate === "password") {
        const passwordKey = await isharePasswordKey({ id, password: password ?? "", salt: base64UrlToBytes(status.passwordSalt ?? "") ?? new Uint8Array() });
        const answer = await app.request(shareViewerPath(SHARE_VIEWER_PATHS.unlock, { id }), {
            method: "POST",
            headers: { "content-type": "application/json", ...headers },
            body: JSON.stringify({ check: bytesToBase64Url(isharePasswordCheck(id, passwordKey)) }),
        });
        if (answer.status !== 200) {
            return ShareViewerErrorSchema.parse(await answer.json()).error;
        }
        const pass = SharePassSchema.parse(await answer.json());
        ({ manifest } = pass);
        sent["authorization"] = `Bearer ${pass.pass}`;
        master = ishareMasterKey({ id, secret, passwordKey });
    }
    const read = async (blobId: string): Promise<Uint8Array | undefined> => {
        const answer = await app.request(shareViewerPath(SHARE_VIEWER_PATHS.blob, { id, blobId }), { headers: sent });
        return answer.status === 200 ? new Uint8Array(await answer.arrayBuffer()) : undefined;
    };
    return (await opened(master, manifest ?? "", read)) ?? "sealed";
};

// The store in memory, its raw contents readable for what must never leave it.
export const memoryShareLinkStore = (): ShareLinkStore & { readonly raw: () => StoredLink[] } => {
    let links: StoredLink[] = [];
    const patch: ShareLinkStore["patch"] = async (id, change) => {
        let changed: StoredLink | undefined;
        links = links.map((link) => {
            if (link.id !== id) {
                return link;
            }
            changed = change(link);
            return changed;
        });
        return changed;
    };
    return {
        raw: () => links,
        all: async () => links.toSorted((left, right) => right.createdAt - left.createdAt),
        get: async (id) => links.find((link) => link.id === id),
        put: async (link) => {
            links = [...links.filter((entry) => entry.id !== link.id), link];
        },
        patch,
        remove: async (id) => {
            links = links.filter((link) => link.id !== id);
        },
    };
};
