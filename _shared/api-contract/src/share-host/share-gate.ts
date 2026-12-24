import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { base64UrlToBytes, isharePasswordCheckDigest } from "@intentic/sandbox-contract/crypto";
import { z } from "zod";
import type { ShareAccess, ShareAccessSummary, ShareGate, ShareState, ShareStatus, ShareViewer, ShareViewerStatus } from "../ingress/share-schemas.js";

/* THE RULES A SHARED LINK IS HELD TO, wherever its copy is kept: the platform (_platform/api/src/share) or the sandbox
 * that made it (_sandbox/sandbox/src/share-links/sandbox-keeper.ts). Which blob ids a version may carry, what state a
 * share is in at a moment, how its access maps to its row, what a pass proves, and what is read back of it. A keeper
 * brings its own rows, bytes and clock; nothing here reads any of them. */

const HOUR_MS = 60 * 60 * 1000;

/* Blob ids. A version's files are `f<version>-<index>`, its manifest `manifest-<version>` (ishareManifestBlobId). */

const FILE_BLOB = /^f([1-9]\d{0,8})-(?:0|[1-9]\d{0,8})$/u;
const MANIFEST_BLOB = /^manifest-([1-9]\d{0,8})$/u;

// The version a blob id names, or undefined when it is not one a version carries.
export const blobVersionOf = (blobId: string): number | undefined => {
    const match = FILE_BLOB.exec(blobId) ?? MANIFEST_BLOB.exec(blobId);
    return match?.[1] === undefined ? undefined : Number(match[1]);
};

/* State. */

// The columns a share's state is read from.
export interface ShareStateColumns {
    readonly state: string;
    readonly expiresAt: Date | null;
}

const STATES: readonly ShareState[] = ["draft", "live", "expired", "removed", "held"];
const asState = (state: string): ShareState => STATES.find((known) => known === state) ?? "removed";

// What a share is at `now`: one past its expiry is expired at once, whatever the sweep has got round to.
export const shareStateAt = (row: ShareStateColumns, now: Date): ShareState => {
    const state = asState(row.state);
    const open = state === "draft" || state === "live" || state === "held";
    return open && row.expiresAt !== null && row.expiresAt.getTime() <= now.getTime() ? "expired" : state;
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
        case "password":
            return { accessKind: "password", passwordSalt: access.salt, passwordDigest: access.checkDigest, invitees: [] };
        case "invite":
            return { accessKind: "invite", passwordSalt: null, passwordDigest: null, invitees: [...new Set(access.emails)] };
        default:
            return { accessKind: "link", passwordSalt: null, passwordDigest: null, invitees: [] };
    }
};

const accessSummaryOf = (row: ShareAccessColumns): ShareAccessSummary => {
    switch (row.accessKind) {
        case "password":
            return { kind: "password" };
        case "invite":
            return { kind: "invite", emails: [...row.invitees] };
        default:
            return { kind: "link" };
    }
};

// Whether moving from the row's access to `next` changes the key: into, out of or within password access. Only a commit,
// which brings blobs sealed under the new key, may.
export const accessChangeRekeys = (row: Pick<ShareAccessColumns, "accessKind">, next: ShareAccess): boolean =>
    row.accessKind === "password" || next.kind === "password";

export const gateOf = (row: Pick<ShareAccessColumns, "accessKind">): ShareGate => {
    switch (row.accessKind) {
        case "password":
            return "password";
        case "invite":
            return "sign-in";
        default:
            return "none";
    }
};

export const isInvited = (row: Pick<ShareAccessColumns, "accessKind" | "invitees">, email: string): boolean =>
    row.accessKind === "invite" && row.invitees.includes(email.trim().toLowerCase());

/* The password gate: SHA-256 of the presented check against the stored digest, compared in constant time. */

export const sameHex = (left: string, right: string): boolean => {
    const a = Buffer.from(left, "hex");
    const b = Buffer.from(right, "hex");
    return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
};

export const passwordOpens = (row: Pick<ShareAccessColumns, "passwordDigest">, check: string): boolean => {
    const presented = base64UrlToBytes(check);
    return presented !== undefined && sameHex(row.passwordDigest ?? "", Buffer.from(isharePasswordCheckDigest(presented)).toString("hex"));
};

// How often a password may be tried: by one client, and on one share by everyone together.
export const SHARE_UNLOCK_LIMITS = {
    perClient: { max: 10, windowMs: HOUR_MS / 4 },
    perShare: { max: 100, windowMs: HOUR_MS },
} as const;

/* WHAT A GATED SHARE'S BLOBS ARE FETCHED WITH: a pass its keeper signed once a visitor passed the gate (the password's
 * check, or a sign-in as an invited address), good for one share and twelve hours. HMAC-SHA256 under the keeper's own pass
 * key. A pass names what it was won against: a password share's pass carries a prefix of the check's digest, so a new
 * password ends every pass made under the old one; an invite share's carries the address, which must still be invited
 * when it is used.
 *
 *   isp1.<base64url JSON { s: share id, t: digest prefix | "invite", e?: address, x: expiry ms }>.<base64url HMAC> */

const SHARE_PASS_TTL_MS = 12 * HOUR_MS;

const PREFIX = "isp1";

const ClaimSchema = z.object({ s: z.string(), t: z.string(), e: z.string().optional(), x: z.number().int() });
type PassClaim = z.infer<typeof ClaimSchema>;

const mac = (key: Buffer, text: string): Buffer => createHmac("sha256", key).update(text).digest();

// What a share's passes are bound to besides its id.
type PassBinding = Pick<ShareAccessColumns, "accessKind" | "passwordDigest"> & { readonly id: string };

const tagOf = (share: PassBinding): string => (share.accessKind === "password" ? (share.passwordDigest ?? "").slice(0, 16) : share.accessKind);

// A minted pass and when it stops opening.
export interface MintedPass {
    readonly pass: string;
    readonly expiresAt: number;
}

export const mintSharePass = (key: Buffer, share: PassBinding, email: string | undefined, now: Date): MintedPass => {
    const claim: PassClaim = { s: share.id, t: tagOf(share), x: now.getTime() + SHARE_PASS_TTL_MS };
    if (email !== undefined) {
        claim.e = email;
    }
    const body = `${PREFIX}.${Buffer.from(JSON.stringify(claim)).toString("base64url")}`;
    return { pass: `${body}.${mac(key, body).toString("base64url")}`, expiresAt: claim.x };
};

// What a pass presented for `share` proves: the address it was won with (or null for a password pass), or undefined
// when it is not a live pass for this share as it stands.
export interface OpenedPass {
    readonly email: string | null;
}

export const openSharePass = (key: Buffer, share: PassBinding, pass: string, now: Date): OpenedPass | undefined => {
    const parts = pass.split(".");
    if (parts.length !== 3 || parts[0] !== PREFIX) {
        return undefined;
    }
    const body = `${parts[0]}.${parts[1]}`;
    const presented = Buffer.from(parts[2] ?? "", "base64url");
    const expected = mac(key, body);
    if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) {
        return undefined;
    }
    let raw: unknown;
    try {
        raw = JSON.parse(Buffer.from(parts[1] ?? "", "base64url").toString("utf8"));
    } catch {
        // allow(silent-catch): a signed body that is not JSON was never minted here; the pass is refused.
        return undefined;
    }
    const claim = ClaimSchema.safeParse(raw);
    if (!claim.success || claim.data.s !== share.id || claim.data.t !== tagOf(share) || claim.data.x <= now.getTime()) {
        return undefined;
    }
    return { email: claim.data.e ?? null };
};

/* Visitors. */

// How long a visitor back on a share is still the same open.
export const SHARE_VIEW_EVERY_MS = HOUR_MS;

/* An anonymous visitor: a keyed hash of the client's address and user agent under a salt that does not last, never the
 * address. */
export const anonymousVisitorKey = (salt: string, ip: string | undefined, userAgent: string | undefined): string =>
    `v:${createHmac("sha256", salt)
        .update(`${ip ?? ""}\n${userAgent ?? ""}`)
        .digest("hex")
        .slice(0, 32)}`;

// A client, as the rate limits count it: a digest of its address, so an allowance table keeps none.
export const clientKeyOf = (ip: string | undefined): string => createHash("sha256").update(`share-client\0${ip ?? "unknown"}`).digest("hex").slice(0, 32);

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
        row.accessKind === "invite"
            ? viewers.flatMap((viewer): ShareViewer[] =>
                  viewer.email === null ? [] : [{ email: viewer.email, views: viewer.views, firstAt: viewer.firstAt.getTime(), lastAt: viewer.lastAt.getTime() }],
              )
            : [],
});

/* What a visitor is told a share needs, before its manifest: `more` is the keeper's to say. A share that does not open
 * says only which of expired, removed, held or unknown it is (a draft is unknown: it never opened). */
type LiveViewerStatus = Extract<ShareViewerStatus, { state: "live" }>;

export const viewerStatusOf = (
    row: (ShareStatusRow & { readonly manifestBlobId: string | null }) | undefined,
    more: Pick<LiveViewerStatus, "googleClientId" | "sender" | "reports">,
    now: Date,
): ShareViewerStatus => {
    const state = row === undefined ? "draft" : shareStateAt(row, now);
    if (row === undefined || state === "draft") {
        return { state: "unknown" };
    }
    if (state !== "live") {
        return { state };
    }
    const gate = gateOf(row);
    return {
        state,
        id: row.id,
        suite: "ishare/1",
        version: row.version,
        gate,
        manifest: gate === "none" ? row.manifestBlobId : null,
        passwordSalt: gate === "password" ? row.passwordSalt : null,
        ...more,
        googleClientId: gate === "sign-in" ? more.googleClientId : null,
        updatedAt: row.updatedAt.getTime(),
        expiresAt: row.expiresAt?.getTime() ?? null,
    };
};
