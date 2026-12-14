import type { ShareAccess, ShareAccessSummary, ShareGate, ShareState, ShareStatus, ShareViewer } from "@intentic/api-contract/ingress";
import { ishareBlobSize } from "@intentic/sandbox-contract/crypto";
import type { Config } from "../config.js";

/* THE RULES A SHARED LINK IS HELD TO, apart from where its rows and bytes live: which origin links are made on, which
 * blob ids a version may carry, what state a share is in at a moment, how its access maps to its row, and what the
 * sandbox reads back. */

/* The origin. */

const hostOf = (url: string): string | undefined => (URL.canParse(url) ? new URL(url).host.toLowerCase() : undefined);

// Why SHARE_ORIGIN cannot be served, or undefined when it can (or is unset, which is no shares at all).
export const shareOriginRefusal = (config: Pick<Config, "share" | "webOrigin" | "api">): string | undefined => {
    const raw = config.share.origin.trim();
    if (raw === ``) {
        return undefined;
    }
    if (!URL.canParse(raw)) {
        return `SHARE_ORIGIN is not a URL`;
    }
    const url = new URL(raw);
    const local = [`localhost`, `127.0.0.1`, `[::1]`].includes(url.hostname) || url.hostname.endsWith(`.localhost`);
    if (url.protocol !== `https:` && !(local && url.protocol === `http:`)) {
        return `SHARE_ORIGIN must serve the viewer over HTTPS except on localhost`;
    }
    if (url.username !== `` || url.password !== `` || url.pathname !== `/` || url.search !== `` || url.hash !== ``) {
        return `SHARE_ORIGIN must be an origin (https://host), with no credentials or path`;
    }
    const host = url.host.toLowerCase();
    // A viewer page on the editor's or the api's host would share their origin, and the host routing would swallow theirs.
    if (host === hostOf(config.webOrigin) || host === hostOf(config.api.url)) {
        return `SHARE_ORIGIN must be a host of its own, not the editor's or the api's`;
    }
    return undefined;
};

// The origin links are made on, or undefined where this platform keeps no shares.
export const shareOriginOf = (config: Pick<Config, "share" | "webOrigin" | "api">): string | undefined =>
    config.share.origin.trim() === `` || shareOriginRefusal(config) !== undefined ? undefined : new URL(config.share.origin.trim()).origin;

// The host the viewer is served on: the origin's, lowercased, port included when it is not the scheme's own.
export const shareHostOf = (config: Pick<Config, "share" | "webOrigin" | "api">): string | undefined => {
    const origin = shareOriginOf(config);
    return origin === undefined ? undefined : new URL(origin).host.toLowerCase();
};

/* Blob ids. A version's files are `f<version>-<index>`, its manifest `manifest-<version>` (ishareManifestBlobId). */

const FILE_BLOB = /^f([1-9]\d{0,8})-(?:0|[1-9]\d{0,8})$/u;
const MANIFEST_BLOB = /^manifest-([1-9]\d{0,8})$/u;

// The version a blob id names, or undefined when it is not one a version carries.
export const blobVersionOf = (blobId: string): number | undefined => {
    const match = FILE_BLOB.exec(blobId) ?? MANIFEST_BLOB.exec(blobId);
    return match?.[1] === undefined ? undefined : Number(match[1]);
};

/* Limits, on stored (sealed) bytes. A file's limit is on its plaintext, so a blob may carry the seal's header and tags
 * on top; a share's and an account's are on what the store holds. */

export interface ShareLimitsInForce {
    readonly blobMaxBytes: number;
    readonly fileMaxBytes: number;
    readonly shareMaxBytes: number;
    readonly accountMaxBytes: number;
}

export const shareLimitsOf = (config: Pick<Config, "share">): ShareLimitsInForce => ({
    blobMaxBytes: ishareBlobSize(config.share.fileMaxBytes),
    fileMaxBytes: config.share.fileMaxBytes,
    shareMaxBytes: config.share.maxBytes,
    accountMaxBytes: config.share.accountMaxBytes,
});

/* State. */

// The columns a share's state is read from.
export interface ShareStateColumns {
    readonly state: string;
    readonly expiresAt: Date | null;
}

const STATES: readonly ShareState[] = [`draft`, `live`, `expired`, `removed`, `held`];
const asState = (state: string): ShareState => STATES.find((known) => known === state) ?? `removed`;

// What a share is at `now`: one past its expiry is expired at once, whatever the sweep has got round to.
export const shareStateAt = (row: ShareStateColumns, now: Date): ShareState => {
    const state = asState(row.state);
    const open = state === `draft` || state === `live` || state === `held`;
    return open && row.expiresAt !== null && row.expiresAt.getTime() <= now.getTime() ? `expired` : state;
};

/* Access. */

// The columns access is kept in.
export interface ShareAccessColumns {
    readonly accessKind: string;
    readonly passwordSalt: string | null;
    readonly passwordDigest: string | null;
    readonly invitees: readonly string[];
}

export const accessColumnsOf = (access: ShareAccess): ShareAccessColumns => {
    switch (access.kind) {
        case `password`:
            return { accessKind: `password`, passwordSalt: access.salt, passwordDigest: access.checkDigest, invitees: [] };
        case `invite`:
            return { accessKind: `invite`, passwordSalt: null, passwordDigest: null, invitees: [...new Set(access.emails)] };
        default:
            return { accessKind: `link`, passwordSalt: null, passwordDigest: null, invitees: [] };
    }
};

const accessSummaryOf = (row: ShareAccessColumns): ShareAccessSummary => {
    switch (row.accessKind) {
        case `password`:
            return { kind: `password` };
        case `invite`:
            return { kind: `invite`, emails: [...row.invitees] };
        default:
            return { kind: `link` };
    }
};

// Whether moving from the row's access to `next` changes the key: into, out of or within password access. Only a commit,
// which brings blobs sealed under the new key, may.
export const accessChangeRekeys = (row: Pick<ShareAccessColumns, "accessKind">, next: ShareAccess): boolean =>
    row.accessKind === `password` || next.kind === `password`;

export const gateOf = (row: Pick<ShareAccessColumns, "accessKind">): ShareGate => {
    switch (row.accessKind) {
        case `password`:
            return `password`;
        case `invite`:
            return `sign-in`;
        default:
            return `none`;
    }
};

export const isInvited = (row: Pick<ShareAccessColumns, "accessKind" | "invitees">, email: string): boolean =>
    row.accessKind === `invite` && row.invitees.includes(email.trim().toLowerCase());

/* What the sandbox reads back. */

export interface ShareStatusRow extends ShareStateColumns, ShareAccessColumns {
    readonly id: string;
    readonly createdAt: Date;
    readonly updatedAt: Date;
    readonly version: number;
    readonly bytes: bigint;
    readonly notifyLabel: string | null;
    readonly views: number;
    readonly lastViewedAt: Date | null;
}

export interface ShareViewerRow {
    readonly email: string | null;
    readonly views: number;
    readonly firstAt: Date;
    readonly lastAt: Date;
}

export const shareStatusOf = (row: ShareStatusRow, viewers: readonly ShareViewerRow[], now: Date): ShareStatus => ({
    id: row.id,
    state: shareStateAt(row, now),
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
    version: row.version,
    bytes: Number(row.bytes),
    expiresAt: row.expiresAt?.getTime() ?? null,
    access: accessSummaryOf(row),
    notifyLabel: row.notifyLabel,
    views: row.views,
    lastViewedAt: row.lastViewedAt?.getTime() ?? null,
    viewers:
        row.accessKind === `invite`
            ? viewers.flatMap((viewer): ShareViewer[] =>
                  viewer.email === null ? [] : [{ email: viewer.email, views: viewer.views, firstAt: viewer.firstAt.getTime(), lastAt: viewer.lastAt.getTime() }],
              )
            : [],
});
