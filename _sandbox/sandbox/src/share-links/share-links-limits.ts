import type { ShareLimits } from "@intentic/api-contract/ingress";
import { ISHARE_SUITE, ishareBlobSize } from "@intentic/sandbox-contract/crypto";
import { ShareManifestSchema, type ShareLinkExpiry, type ShareManifest, type ShareManifestFile } from "@intentic/sandbox-contract/schemas/share-link";
import { megabytes } from "./share-links-seal.js";
import { type Snapshot, sizeOf } from "./share-links-snapshot.js";

// The keeper's limits, held before anything is uploaded so a copy it would refuse is refused here with the limit named:
// a file past the per-file limit (its plaintext), a copy past the per-link one (what it stores sealed, carried-over blobs
// included), or one the account's links have no room left for (everything stored, the version an update replaces included
// until the commit deletes it). The platform holds them again on every upload and commit; for a link this sandbox keeps
// itself they are what its own links may hold together.

const DAY_MS = 24 * 60 * 60 * 1000;
const EXPIRY_DAYS = { "7d": 7, "30d": 30, "90d": 90 } as const;

// When a link chosen to last this long from now stops opening; null for never.
export const expiresAtOf = (expiry: ShareLinkExpiry, now: number): number | null => (expiry === "never" ? null : now + EXPIRY_DAYS[expiry] * DAY_MS);

export interface ManifestParts {
    readonly version: number;
    readonly title: string;
    readonly kind: ShareManifest["kind"];
    readonly entry: string;
    // The version's content key, base64url.
    readonly key: string;
    readonly files: readonly ShareManifestFile[];
    readonly createdAt: number;
    readonly updatedAt: number;
}

export const manifestOf = (parts: ManifestParts): ShareManifest => ({
    suite: ISHARE_SUITE,
    version: parts.version,
    kind: parts.kind,
    title: parts.title,
    createdAt: parts.createdAt,
    updatedAt: parts.updatedAt,
    entry: parts.entry,
    key: parts.key,
    files: [...parts.files],
});

// What a snapshot's manifest will run to, from the sizes it was taken with.
const plannedManifestBytes = (title: string, snapshot: Snapshot, now: number): number => {
    const files = snapshot.files.map((file, index) => ({ path: file.path, type: file.type, size: sizeOf(file), blob: `f9999-${String(index)}` }));
    const key = "A".repeat(43);
    const manifest = manifestOf({ version: 9999, title, kind: snapshot.kind, entry: snapshot.entry, key, files, createdAt: now, updatedAt: now });
    if (!ShareManifestSchema.safeParse(manifest).success) {
        throw new LimitRefusal("this copy has too many files or a path too long for a shared link");
    }
    return Buffer.byteLength(JSON.stringify(manifest));
};

// Refuses, in a sentence naming the limit, a copy its keeper would refuse.
export const checkLimits = (limits: ShareLimits, snapshot: Snapshot, title: string, now: number): void => {
    for (const file of snapshot.files) {
        if (sizeOf(file) > limits.fileMaxBytes) {
            throw new LimitRefusal(`"${file.path}" is ${megabytes(sizeOf(file))}; a shared file may be at most ${megabytes(limits.fileMaxBytes)}`);
        }
    }
    const stored = snapshot.files.reduce((sum, file) => sum + ishareBlobSize(sizeOf(file)), ishareBlobSize(plannedManifestBytes(title, snapshot, now)));
    if (stored > limits.shareMaxBytes) {
        throw new LimitRefusal(`this copy would be ${megabytes(stored)}; a shared link may hold at most ${megabytes(limits.shareMaxBytes)}`);
    }
    if (limits.usedBytes + stored > limits.accountMaxBytes) {
        throw new LimitRefusal(
            `this copy would take ${megabytes(stored)}, and the shared links it would join already hold ${megabytes(limits.usedBytes)} of the ${megabytes(limits.accountMaxBytes)} they may: stop sharing a link that is no longer needed, or share less`,
        );
    }
};

export class LimitRefusal extends Error {
    constructor(message: string) {
        super(message);
        this.name = "LimitRefusal";
    }
}
