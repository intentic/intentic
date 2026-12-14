import { randomInt, timingSafeEqual } from "node:crypto";
import type { ShareReportBody, ShareViewerError, ShareViewerStatus, SharePass } from "@intentic/api-contract/ingress";
import { base64UrlToBytes, isharePasswordCheckDigest } from "@intentic/sandbox-contract/crypto";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { takeWindowAllowance } from "../directory/hourly-allowance.js";
import { HOUR_MS, MINUTE_MS } from "../durations.js";
import { prismaCodeAllowances } from "../sign-in.js";
import type { ShareDeps } from "./share-context.js";
import { expireDueShares, runSharePurges } from "./share-lifecycle.js";
import { mailShareCode, mailShareReport } from "./share-mail.js";
import { clientKeyOf, mintSharePass, openSharePass, sameHex, shareCodeHash, sharePassKeyOf } from "./share-pass.js";
import { gateOf, isInvited, shareOriginOf, shareStateAt } from "./share-rules.js";

/* WHAT A RECIPIENT'S BROWSER IS ANSWERED on the share origin (SHARE_VIEWER_PATHS; share-host.ts serves it): what a share
 * needs, its gate, and its ciphertext. A share that does not open says only which of expired, removed, held or unknown
 * it is (a draft is unknown: it never opened). Every refusal is a code the page words (ShareViewerErrorSchema). Every
 * gate is rate-limited per share and client, and per share, in the allowance table (directory/hourly-allowance.ts). */

export interface ViewerRefusal {
    readonly status: ContentfulStatusCode;
    readonly body: ShareViewerError;
}

export type ViewerOutcome<T> = { readonly ok: T } | ViewerRefusal;

const refuse = (status: ContentfulStatusCode, error: ShareViewerError[`error`], retryAfter?: number): ViewerRefusal => ({
    status,
    body: retryAfter === undefined ? { error } : { error, retryAfter },
});

const SHARE_CODE_MINUTES = 10;
const CODE_TRIES = 5;

interface Window {
    readonly max: number;
    readonly windowMs: number;
}

// How often each gate may be tried.
const SHARE_VIEWER_LIMITS = {
    unlockPerClient: { max: 10, windowMs: 15 * MINUTE_MS },
    unlockPerShare: { max: 100, windowMs: HOUR_MS },
    codePerAddressMinute: { max: 1, windowMs: MINUTE_MS },
    codePerAddressHour: { max: 5, windowMs: HOUR_MS },
    codePerShare: { max: 30, windowMs: HOUR_MS },
    signInPerClient: { max: 10, windowMs: 15 * MINUTE_MS },
    reportPerClient: { max: 5, windowMs: HOUR_MS },
    reportPerShare: { max: 20, windowMs: HOUR_MS },
} as const satisfies Record<string, Window>;

// What a request brings besides its body.
export interface ViewerRequest {
    readonly ip: string | undefined;
    readonly userAgent: string | undefined;
}

// Takes one try from each window in turn; the first that is spent refuses, saying when it opens again.
// Serialize this share's read/check/write across API replicas, including a window's first request.
const tryWithin = (deps: ShareDeps, id: string, windows: readonly (readonly [string, Window])[]): Promise<ViewerRefusal | undefined> =>
    deps.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('share-gate'), hashtext(${id}))`;
        const allowances = prismaCodeAllowances(tx);
        const now = deps.now();
        for (const [key, window] of windows) {
            const taken = await takeWindowAllowance(allowances, key, window.max, window.windowMs, now);
            if (!taken.allowed) {
                return refuse(429, `too-many-attempts`, Math.max(1, Math.ceil((taken.retryAt.getTime() - now.getTime()) / 1000)));
            }
        }
        return undefined;
    });

const ID = /^[A-Za-z0-9_-]{16,64}$/u;

const findShare = (deps: ShareDeps, id: string) =>
    ID.test(id) ? deps.prisma.share.findUnique({ where: { id }, include: { owner: { select: { name: true, email: true } } } }) : Promise.resolve(null);
type FoundShare = NonNullable<Awaited<ReturnType<typeof findShare>>>;

// A share that opens, or why not: unknown (never committed or never made) 404, ended or held 410. One found past its
// expiry is expired on the way, its blobs let go after the answer.
const openShare = async (deps: ShareDeps, id: string): Promise<ViewerOutcome<FoundShare>> => {
    const share = await findShare(deps, id);
    if (share === null || share.state === `draft`) {
        return refuse(404, `not-found`);
    }
    const state = shareStateAt(share, deps.now());
    if (state === `expired` && share.state !== `expired`) {
        await expireDueShares(deps.prisma, deps.now(), [share.id]);
        deps.later(`purge`, async () => void (await runSharePurges(deps.prisma, deps.store, deps.logger, { shareId: share.id })));
    }
    return state === `live` ? { ok: share } : refuse(410, `gone`);
};

export const viewerStatus = async (deps: ShareDeps, id: string): Promise<ShareViewerStatus> => {
    const opened = await openShare(deps, id);
    if (!(`ok` in opened)) {
        const share = opened.status === 404 ? null : await findShare(deps, id);
        const state = share === null ? `unknown` : shareStateAt(share, deps.now());
        return { state: state === `expired` || state === `removed` || state === `held` ? state : `unknown` };
    }
    const share = opened.ok;
    const gate = gateOf(share);
    return {
        state: `live`,
        id: share.id,
        suite: `ishare/1`,
        version: share.version,
        gate,
        manifest: gate === `none` ? share.manifestBlobId : null,
        passwordSalt: gate === `password` ? share.passwordSalt : null,
        googleClientId: gate === `sign-in` && deps.config.share.googleClientId !== `` ? deps.config.share.googleClientId : null,
        sender: { name: share.owner.name, email: share.owner.email },
        updatedAt: share.updatedAt.getTime(),
        expiresAt: share.expiresAt?.getTime() ?? null,
    };
};

const passFor = (deps: ShareDeps, share: FoundShare, email: string | undefined): SharePass => {
    const minted = mintSharePass(sharePassKeyOf(deps.config), share, email, deps.now());
    return { pass: minted.pass, manifest: share.manifestBlobId ?? ``, expiresAt: minted.expiresAt };
};

// A share that opens and has the gate asked for, or the refusal.
const gatedShare = async (deps: ShareDeps, id: string, kind: `password` | `invite`): Promise<ViewerOutcome<FoundShare>> => {
    const opened = await openShare(deps, id);
    if (!(`ok` in opened)) {
        return opened;
    }
    return opened.ok.accessKind === kind ? opened : refuse(400, `bad-request`);
};

/* The password gate: SHA-256 of the presented check against the stored digest, compared in constant time. */
export const unlock = async (deps: ShareDeps, id: string, check: string, request: ViewerRequest): Promise<ViewerOutcome<SharePass>> => {
    const opened = await gatedShare(deps, id, `password`);
    if (!(`ok` in opened)) {
        return opened;
    }
    const share = opened.ok;
    const limited = await tryWithin(deps, id, [
        [`share-unlock:${share.id}:${clientKeyOf(request.ip)}`, SHARE_VIEWER_LIMITS.unlockPerClient],
        [`share-unlock:${share.id}`, SHARE_VIEWER_LIMITS.unlockPerShare],
    ]);
    if (limited !== undefined) {
        return limited;
    }
    const presented = base64UrlToBytes(check);
    const stored = Buffer.from(share.passwordDigest ?? ``, `hex`);
    const digest = presented === undefined ? new Uint8Array(32) : isharePasswordCheckDigest(presented);
    const matches = presented !== undefined && stored.length === digest.length && timingSafeEqual(stored, digest);
    return matches ? { ok: passFor(deps, share, undefined) } : refuse(403, `wrong-password`);
};

/* The invite gate, by a code mailed to the address: answered the same whether or not it is invited, mailed only when it
 * is, and the allowance is taken for every address alike, so neither the answer nor its limits tell the two apart. */
export const mailCode = async (deps: ShareDeps, id: string, email: string): Promise<ViewerOutcome<true>> => {
    const opened = await gatedShare(deps, id, `invite`);
    if (!(`ok` in opened)) {
        return opened;
    }
    const share = opened.ok;
    const address = clientKeyOf(email);
    const limited = await tryWithin(deps, id, [
        [`share-code-minute:${share.id}:${address}`, SHARE_VIEWER_LIMITS.codePerAddressMinute],
        [`share-code-hour:${share.id}:${address}`, SHARE_VIEWER_LIMITS.codePerAddressHour],
        [`share-code:${share.id}`, SHARE_VIEWER_LIMITS.codePerShare],
    ]);
    if (limited !== undefined) {
        return limited;
    }
    const origin = shareOriginOf(deps.config);
    if (isInvited(share, email) && origin !== undefined) {
        // After the answer, so the time it takes to mail does not tell an invited address from another.
        deps.later(`code mail`, async () => {
            const code = randomInt(0, 1_000_000).toString().padStart(6, `0`);
            const row = {
                codeHash: shareCodeHash(sharePassKeyOf(deps.config), share.id, email, code),
                attempts: 0,
                expiresAt: new Date(deps.now().getTime() + SHARE_CODE_MINUTES * MINUTE_MS),
            };
            await deps.prisma.shareSignInCode.upsert({ where: { shareId_email: { shareId: share.id, email } }, create: { shareId: share.id, email, ...row }, update: row });
            await mailShareCode(deps, { id: share.id, senderName: share.owner.name }, email, code, origin, SHARE_CODE_MINUTES);
        });
    }
    return { ok: true };
};

export const verifyCode = async (deps: ShareDeps, id: string, email: string, code: string, request: ViewerRequest): Promise<ViewerOutcome<SharePass>> => {
    const opened = await gatedShare(deps, id, `invite`);
    if (!(`ok` in opened)) {
        return opened;
    }
    const share = opened.ok;
    const limited = await tryWithin(deps, id, [[`share-verify:${share.id}:${clientKeyOf(request.ip)}`, SHARE_VIEWER_LIMITS.signInPerClient]]);
    if (limited !== undefined) {
        return limited;
    }
    const held = await deps.prisma.shareSignInCode.findUnique({ where: { shareId_email: { shareId: share.id, email } } });
    // Claim a try on this exact code before comparing. Run the same queries for an unknown address.
    const claimed = await deps.prisma.shareSignInCode.updateMany({
        where: { shareId: share.id, email, codeHash: held?.codeHash ?? ``, expiresAt: { gt: deps.now() }, attempts: { lt: CODE_TRIES } },
        data: { attempts: { increment: 1 } },
    });
    if (held === null || claimed.count !== 1 || !isInvited(share, email) || !sameHex(held.codeHash, shareCodeHash(sharePassKeyOf(deps.config), share.id, email, code))) {
        return refuse(403, `wrong-code`);
    }
    // Single use: of two presenting it at once, only the one whose delete takes the row is let in.
    const spent = await deps.prisma.shareSignInCode.deleteMany({ where: { shareId: share.id, email, codeHash: held.codeHash } });
    return spent.count === 1 ? { ok: passFor(deps, share, email) } : refuse(403, `wrong-code`);
};

/* The invite gate, by Google: its ID token checked (signature, issuer, audience = SHARE_GOOGLE_CLIENT_ID, expiry), the
 * address one Google verified, and invited. */
export const googleSignIn = async (deps: ShareDeps, id: string, credential: string, request: ViewerRequest): Promise<ViewerOutcome<SharePass>> => {
    const opened = await gatedShare(deps, id, `invite`);
    if (!(`ok` in opened)) {
        return opened;
    }
    const share = opened.ok;
    const audience = deps.config.share.googleClientId;
    if (audience === ``) {
        return refuse(400, `bad-request`);
    }
    const limited = await tryWithin(deps, id, [[`share-google:${share.id}:${clientKeyOf(request.ip)}`, SHARE_VIEWER_LIMITS.signInPerClient]]);
    if (limited !== undefined) {
        return limited;
    }
    const identity = await deps.verifyGoogle(credential, audience);
    if (identity === null || !identity.emailVerified) {
        return refuse(400, `bad-request`);
    }
    return isInvited(share, identity.email) ? { ok: passFor(deps, share, identity.email) } : refuse(403, `not-invited`);
};

/* A blob's gate: none for a link share; a pass for this share as it stands otherwise. Answers the address a pass was won
 * with (null without one). */
export const blobGate = async (deps: ShareDeps, id: string, bearer: string | undefined): Promise<ViewerOutcome<{ share: FoundShare; email: string | null }>> => {
    const opened = await openShare(deps, id);
    if (!(`ok` in opened)) {
        return opened;
    }
    const share = opened.ok;
    if (gateOf(share) === `none`) {
        return { ok: { share, email: null } };
    }
    const pass = bearer === undefined ? undefined : openSharePass(sharePassKeyOf(deps.config), share, bearer, deps.now());
    if (pass === undefined || (share.accessKind === `invite` && (pass.email === null || !isInvited(share, pass.email)))) {
        return refuse(401, `pass-required`);
    }
    return { ok: { share, email: pass.email } };
};

/* A report, kept for the platform's people and mailed to its operators. */
export const report = async (deps: ShareDeps, id: string, body: ShareReportBody, request: ViewerRequest): Promise<ViewerOutcome<true>> => {
    const share = await findShare(deps, id);
    if (share === null || share.state === `draft`) {
        return refuse(404, `not-found`);
    }
    const state = shareStateAt(share, deps.now());
    if (state !== `live` && state !== `held`) {
        return refuse(410, `gone`);
    }
    const limited = await tryWithin(deps, id, [
        [`share-report:${share.id}:${clientKeyOf(request.ip)}`, SHARE_VIEWER_LIMITS.reportPerClient],
        [`share-report:${share.id}`, SHARE_VIEWER_LIMITS.reportPerShare],
    ]);
    if (limited !== undefined) {
        return limited;
    }
    await deps.prisma.shareReport.create({
        data: { shareId: share.id, reason: body.reason, details: body.details ?? null, secret: body.secret ?? null, email: body.email ?? null },
    });
    const sandbox = await deps.prisma.sandbox.findUnique({ where: { id: share.sandboxId }, select: { name: true } });
    const origin = shareOriginOf(deps.config) ?? ``;
    deps.later(`report mail`, () =>
        mailShareReport(deps, { id: share.id, ownerEmail: share.owner.email, sandboxName: sandbox?.name ?? ``, bytes: share.bytes, createdAt: share.createdAt }, body, origin),
    );
    return { ok: true };
};
