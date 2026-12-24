import { createPrivateKey, hkdfSync } from "node:crypto";
import type { SignInMethod, SignInOptions } from "@intentic/api-contract";
import type { PrismaClient } from "@intentic/prisma";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { publicKeyPemOf } from "@intentic/sandbox-contract/owner-ticket";
import { returnPath, topPath } from "@intentic/sandbox-contract/app-routes";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import type { Logger } from "pino";
import { z } from "zod";
import type { Config } from "./config.js";
import { sendMail, signInCodeEmail } from "./mail.js";
import { reviewCodeFor } from "./sign-in/review-code.js";

// Sign-in besides Google: a code mailed to the address (Better Auth emailOTP, auth.ts), and the identity assertion that
// carries an email account's sign-in on to its sandboxes (sandbox.identityAssertion, sandbox-contract
// policy/identity-assertion.ts).

// How long a code works and how many wrong tries it takes before it stops: five guesses at a million codes, and a few
// codes an hour per address (below), is nothing worth guessing at.
export const SIGN_IN_CODE_TTL_SECONDS = 10 * 60;
export const SIGN_IN_CODE_ATTEMPTS = 5;

const mailConfigured = (config: Config): boolean => config.email.apiKey !== `` && config.email.from !== ``;

// Whether this platform offers email-code sign-in. Off in production while mail is unconfigured: the code would only
// reach the server log, a door nobody can use and anybody reading logs could. In development the log is how a developer
// reads the code.
export const emailSignInEnabled = (config: Config, env: NodeJS.ProcessEnv = process.env): boolean =>
    config.signIn.email && (mailConfigured(config) || env[`NODE_ENV`] !== `production`);

export const signInOptionsOf = (config: Config): SignInOptions => ({
    google: config.google.clientId !== ``,
    email: emailSignInEnabled(config),
});

// The page the mail's link opens: it shows the address and asks for a Confirm press before it spends the code
// (the editor's `loginConfirm` page), so a scanner that opens every link in a mail signs nobody in. It carries on to
// where the code was asked for (an invite, a desktop app's sign-in with its state and challenge), as a typed code
// would: a path on the editor's own origin, by the editor's own rule (`returnPath`), or nothing.
// (2026-11-23) Without it a followed link landed on `/`, so an invitee was sent to make a workspace of their own and a
// desktop app's sign-in never reached its handoff.
export const signInCodeLink = (config: Config, email: string, code: string, returnTo?: string): string => {
    const destination = returnPath(returnTo);
    return new URL(topPath(`loginConfirm`, {}, { email, code, returnTo: destination === `/` ? undefined : destination }), config.webOrigin).toString();
};

// The query parameter the editor names a code's destination by on the send request (useAuth's sendEmailCode). On the
// query, not the body: Better Auth's send endpoint parses its body with a schema that keeps only `email` and `type`.
const RETURN_TO_PARAM = `returnTo`;

// The destination a send request named, or nothing; `returnPath` is still the one that decides whether it is one.
export const returnToOf = (request: Request | undefined): string | undefined =>
    request === undefined || !URL.canParse(request.url) ? undefined : (new URL(request.url).searchParams.get(RETURN_TO_PARAM) ?? undefined);

// At most one code a minute and five an hour per address, whoever asks and from wherever: the per-IP limit Better Auth
// keeps is per address of the asker, and this is the one that keeps a stranger's inbox from filling up.
const CODE_WINDOWS = [
    { name: `minute`, ms: 60_000, max: 1 },
    { name: `hour`, ms: 60 * 60_000, max: 5 },
] as const;

type CodeWindow = { readonly name: string; readonly ms: number; readonly max: number };

// The store reviewer's address (review-code.ts) has no inbox to fill, and several reviewers sign in close together, so
// only the hour counts for it. With SIGN_IN_CODE_ATTEMPTS tries a code, that is 50 guesses an hour at a million.
const REVIEW_CODE_WINDOWS: readonly CodeWindow[] = [{ name: `hour`, ms: 60 * 60_000, max: 10 }];

// What a spent allowance says: when the window that refused it ends.
export type Allowance = { readonly allowed: true } | { readonly allowed: false; readonly retryAt: Date };

// The allowance table, as the limits use it.
export interface CodeAllowances {
    // Takes one from `key`'s window if it has one left, opening the window when none is open.
    readonly take: (key: string, window: Pick<CodeWindow, "ms" | "max">, now: Date) => Promise<Allowance>;
    // One taken for something that then did not happen, put back; never below none.
    readonly giveBack: (key: string) => Promise<void>;
}

// (2026-12-24) Every write here carries its own condition, so Postgres decides who takes the last one. Reading the count
// first and writing after let any number of requests sent at once read the same count: a hundred codes in one minute to
// one inbox, a hundred tries at a share's password.
export const prismaCodeAllowances = (prisma: Pick<PrismaClient, "signInCodeAllowance">): CodeAllowances => {
    const table = prisma.signInCodeAllowance;
    return {
        take: async (key, { ms, max }, now) => {
            const ended = new Date(now.getTime() - ms);
            const row = await table.findUnique({ where: { key }, select: { windowStart: true } });
            if (row === null) {
                const opened = await table.createMany({ data: [{ key, count: 1, windowStart: now }], skipDuplicates: true });
                if (opened.count > 0) {
                    return { allowed: true };
                }
            } else if (row.windowStart <= ended) {
                const reopened = await table.updateMany({ where: { key, windowStart: { lte: ended } }, data: { count: 1, windowStart: now } });
                if (reopened.count > 0) {
                    return { allowed: true };
                }
            }
            // A window is open, this one's or one another request opened just now.
            const taken = await table.updateMany({
                where: { key, windowStart: { gt: ended }, count: { lt: max } },
                data: { count: { increment: 1 } },
            });
            if (taken.count > 0) {
                return { allowed: true };
            }
            const since = row === null || row.windowStart <= ended ? now : row.windowStart;
            return { allowed: false, retryAt: new Date(since.getTime() + ms) };
        },
        giveBack: async (key) => {
            await table.updateMany({ where: { key, count: { gt: 0 } }, data: { count: { decrement: 1 } } });
        },
    };
};

// One address's rows, one a window: keyed by a digest, so the table holds nobody's address.
const allowanceKeys = (email: string, windows: readonly CodeWindow[]): string[] => {
    const address = sha256Hex(email.trim().toLowerCase());
    return windows.map((window) => `${window.name}:${address}`);
};

export const takeCodeAllowance = async (
    allowances: CodeAllowances,
    email: string,
    now = new Date(),
    windows: readonly CodeWindow[] = CODE_WINDOWS,
): Promise<boolean> => {
    // All of them or none: what the windows before the one that refused gave is put back.
    const taken: string[] = [];
    for (const [index, key] of allowanceKeys(email, windows).entries()) {
        const window = windows[index];
        if (window !== undefined && !(await allowances.take(key, window, now)).allowed) {
            await Promise.all(taken.map((given) => allowances.giveBack(given)));
            return false;
        }
        taken.push(key);
    }
    return true;
};

// Rows whose every window has passed, for the retention sweep.
export const sweepCodeAllowances = (prisma: PrismaClient, now = new Date()): Promise<{ count: number }> =>
    prisma.signInCodeAllowance.deleteMany({ where: { windowStart: { lt: new Date(now.getTime() - Math.max(...CODE_WINDOWS.map((window) => window.ms))) } } });

const windowsFor = (config: Config, email: string): readonly CodeWindow[] =>
    reviewCodeFor(config, email) === undefined ? CODE_WINDOWS : REVIEW_CODE_WINDOWS;

type CodeDeps = { readonly config: Config; readonly allowances: CodeAllowances; readonly logger: Logger };

// Whether a code may be minted for this address at all, decided BEFORE Better Auth mints one: not for the canary's
// address (which nobody may sign in as), nor for one already sent its share of codes. A yes takes one from the
// allowance, so it is asked exactly once per code that goes out.
// (2026-11-21) Decided here, ahead of the code, rather than in `sendVerificationOTP`: Better Auth's send endpoint stores
// the new code first and only then asks the sender to mail it, so a send skipped for the allowance used to replace the
// code with one that was never mailed, and the code in the earlier mail stopped working (a reader who reloaded and
// pressed again within the minute was left with no code that signed in). Switching to `resendStrategy: "reuse"` was
// passed over: it needs the stored codes encrypted rather than hashed.
export const maySendSignInCode = async (deps: CodeDeps, rawEmail: string): Promise<boolean> => {
    const email = rawEmail.trim().toLowerCase();
    const address = sha256Hex(email).slice(0, 12);
    const canary = deps.config.hosted.canaryEmail.trim().toLowerCase();
    if (canary !== `` && email === canary) {
        deps.logger.warn({ address }, `sign-in code: refused for the canary's address, which nobody signs in as`);
        return false;
    }
    if (!(await takeCodeAllowance(deps.allowances, email, new Date(), windowsFor(deps.config, email)))) {
        deps.logger.warn({ address }, `sign-in code: this address was sent its share of codes for now; not minting another`);
        return false;
    }
    return true;
};

export const SEND_CODE_PATH = `/email-otp/send-verification-otp`;

// A send the endpoint would mail, read as the endpoint reads it (lowercased, then checked as an address, untrimmed), so
// the gate takes no allowance for a request the endpoint goes on to refuse. Password and change-of-address codes are
// never mailed here, so they pass through untaken.
const SendCodeBodySchema = z.object({ email: z.string().toLowerCase().pipe(z.email()), type: z.enum([`sign-in`, `email-verification`]) });

// THE SENDS WHOSE MAIL WAS REFUSED, by their request. Better Auth awaits the sender but only logs what it throws, and
// answers success: the form said a code was on its way, and asking again inside the minute said so once more and sent
// nothing, the allowance being spent (2026-12-24). The gate's `after` half reads this and answers for the mail instead.
const unmailed = new WeakSet<Request>();
export const noteUnmailed = (request: Request | undefined): void => {
    if (request !== undefined) {
        unmailed.add(request);
    }
};

// The gate in front of Better Auth's send endpoint: a refused address gets the answer a sent code gets (so the form says
// nothing about which addresses exist or were asked for), and no code is minted, so the one already mailed still works.
export const signInCodeGate = (deps: CodeDeps) =>
    ({
        id: `intentic-sign-in-code-gate`,
        hooks: {
            before: [
                {
                    matcher: (context) => context.path === SEND_CODE_PATH,
                    handler: createAuthMiddleware(async (ctx) => {
                        const body = SendCodeBodySchema.safeParse(ctx.body);
                        if (!body.success || (await maySendSignInCode(deps, body.data.email))) {
                            return;
                        }
                        return ctx.json({ success: true });
                    }),
                },
            ],
            // The same answer whoever holds the address, so it still says nothing about which exist.
            after: [
                {
                    matcher: (context) => context.path === SEND_CODE_PATH && context.request !== undefined && unmailed.has(context.request),
                    handler: createAuthMiddleware(async (ctx) => {
                        const body = SendCodeBodySchema.safeParse(ctx.body);
                        if (body.success) {
                            const email = body.data.email.trim().toLowerCase();
                            await Promise.all(allowanceKeys(email, windowsFor(deps.config, email)).map((key) => deps.allowances.giveBack(key)));
                        }
                        throw new APIError(`BAD_GATEWAY`, { code: `CODE_NOT_MAILED`, message: `The code could not be mailed.` });
                    }),
                },
            ],
        },
    }) satisfies BetterAuthPlugin;

// Mails a code the gate above let through. The canary is checked again in case a send ever reaches here another way;
// the allowance is not, since the gate already took it for this code.
export const sendSignInCode = async (
    deps: Omit<CodeDeps, `allowances`>,
    request: { readonly email: string; readonly code: string; readonly returnTo?: string | undefined },
): Promise<void> => {
    const email = request.email.trim().toLowerCase();
    const address = sha256Hex(email).slice(0, 12);
    const canary = deps.config.hosted.canaryEmail.trim().toLowerCase();
    if (canary !== `` && email === canary) {
        deps.logger.warn({ address }, `sign-in code: refused for the canary's address, which nobody signs in as`);
        return;
    }
    if (reviewCodeFor(deps.config, email) !== undefined) {
        deps.logger.info({ address }, `sign-in code: the review account's, which never changes and is not mailed`);
        return;
    }
    const link = signInCodeLink(deps.config, email, request.code, request.returnTo);
    const delivery = await sendMail(deps.config, deps.logger, {
        to: email,
        subject: `Your intentic sign-in code`,
        link,
        html: signInCodeEmail({ code: request.code, link, minutes: SIGN_IN_CODE_TTL_SECONDS / 60 }),
        forThisMachine: true,
    });
    if (delivery !== `sent`) {
        deps.logger.warn({ address, delivery }, `sign-in code: not mailed (development: the link above carries the code)`);
    }
};

export const hasGoogleAccount = async (prisma: Pick<PrismaClient, "account">, userId: string): Promise<boolean> =>
    (await prisma.account.count({ where: { userId, providerId: `google` } })) > 0;

// How this account can prove its address: Google when a Google account is linked to it, and email wherever this platform
// mails codes (any account may sign in with a code for its own address).
export const signInMethodsOf = (hasGoogle: boolean, config: Config): SignInMethod[] => {
    const methods: SignInMethod[] = [];
    if (hasGoogle) {
        methods.push(`google`);
    }
    if (emailSignInEnabled(config)) {
        methods.push(`email`);
    }
    return methods;
};

/* THE IDENTITY KEY: what the platform signs identity assertions with (sandbox.identityAssertion), and its public half,
answered to every announce so each sandbox can verify them. IDENTITY_SIGNING_KEY when it is set; otherwise a key derived
from BETTER_AUTH_SECRET with HKDF and a fixed label, as the hosted-standing hash key is, so a deployment that
leaves it unset still lets the people it signs in by email into their sandboxes. (2026-10-26: production ran without
one, and every member who signed in with a code met "try again in a moment" on every press, for good.) Rotating
BETTER_AUTH_SECRET rotates a derived key; sandboxes learn the new public half at their next announce. */

const IDENTITY_KEY_LABEL = `intentic identity assertion signing key v1`;
// An Ed25519 private key in PKCS8 DER is this prefix and then its 32-byte seed (RFC 8410).
const ED25519_PKCS8_PREFIX = Buffer.from(`302e020100300506032b657004220420`, `hex`);

let derivedFor: string | undefined;
let derivedKey: string | undefined;
const derivedSigningKey = (secret: string): string => {
    if (derivedFor !== secret || derivedKey === undefined) {
        const seed = Buffer.from(hkdfSync(`sha256`, secret, ``, IDENTITY_KEY_LABEL, 32));
        derivedKey = createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]), format: `der`, type: `pkcs8` })
            .export({ format: `pem`, type: `pkcs8` })
            .toString();
        derivedFor = secret;
    }
    return derivedKey;
};

// The private half, Ed25519 in PKCS8 PEM: the configured key, else the derived one.
export const identitySigningKeyOf = (config: Config): string =>
    config.identity.signingKey === `` ? derivedSigningKey(config.betterAuth.secret) : config.identity.signingKey;

// Its public half; derived rather than configured, so the two halves cannot drift.
let publicFrom: string | undefined;
let publicKey: string | undefined;
export const identityKeyOf = (config: Config): string => {
    const signingKey = identitySigningKeyOf(config);
    if (publicFrom !== signingKey || publicKey === undefined) {
        publicKey = publicKeyPemOf(signingKey);
        publicFrom = signingKey;
    }
    return publicKey;
};
