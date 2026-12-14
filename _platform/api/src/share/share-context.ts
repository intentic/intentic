import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { PrismaClient } from "@intentic/prisma";
import { verifyGoogleIdToken } from "better-auth/social-providers";
import type { Logger } from "pino";
import { z } from "zod";
import type { Config } from "../config.js";
import { type Mail, type MailDelivery, sendMail } from "../mail.js";
import { type ShareStore, shareStoreOf } from "./share-store.js";

/* WHAT THE SHARED-LINK ROUTES WORK WITH: the database, the store, the clock, and the seams a suite replaces: mail,
 * Google's verdict on an ID token, where the viewer's build is, and the work that finishes after an answer. */

// Who a Google ID token says signed in, once its signature, audience, issuer and expiry were checked.
export interface GoogleIdentity {
    readonly email: string;
    readonly emailVerified: boolean;
}

const GoogleClaimsSchema = z.object({ email: z.string().optional(), email_verified: z.union([z.boolean(), z.string()]).optional() });

// Google's check, and the address its claims name with whether Google verified it; null for a failed check or no address.
const verifiedGoogleIdentity = async (token: string, audience: string): Promise<GoogleIdentity | null> => {
    const parsed = GoogleClaimsSchema.safeParse(await verifyGoogleIdToken({ token, audience }));
    if (!parsed.success || parsed.data.email === undefined) {
        return null;
    }
    const verified = parsed.data.email_verified;
    return { email: parsed.data.email.trim().toLowerCase(), emailVerified: verified === true || verified === `true` };
};

export interface ShareDeps {
    readonly prisma: PrismaClient;
    readonly config: Config;
    readonly logger: Logger;
    readonly store: ShareStore;
    readonly now: () => Date;
    readonly mail: (mail: Mail) => Promise<MailDelivery>;
    // Google's own check of an ID token (better-auth's, the one its One Tap sign-in uses): signature against Google's
    // keys, issuer, audience and expiry. Null for a token that fails any of them.
    readonly verifyGoogle: (token: string, audience: string) => Promise<GoogleIdentity | null>;
    // The viewer's built page directory (`@intentic/share-viewer`'s dist), or undefined while there is none.
    readonly viewerDist: () => string | undefined;
    // Work that may finish after the answer (a mail, a purge): logged when it fails, never the visitor's to wait on.
    readonly later: (what: string, work: () => Promise<void>) => void;
}

// The viewer's dist, resolved through the package's own export at request time, so a platform whose image lacks the
// build answers 503 for pages rather than failing to boot. A hit is kept; a miss is asked again.
let viewerRoot: string | undefined;
const resolveViewerDist = (): string | undefined => {
    if (viewerRoot !== undefined) {
        return viewerRoot;
    }
    try {
        const page = fileURLToPath(import.meta.resolve(`@intentic/share-viewer/page`));
        if (existsSync(page)) {
            viewerRoot = dirname(page);
        }
    } catch {
        // allow(silent-catch): a package not installed is a viewer not built; pages answer 503 until it is.
        return undefined;
    }
    return viewerRoot;
};

export const shareDepsOf = (config: Config, prisma: PrismaClient, logger: Logger, store: ShareStore = shareStoreOf(config)): ShareDeps => ({
    prisma,
    config,
    logger,
    store,
    now: () => new Date(),
    mail: (mail) => sendMail(config, logger, mail),
    verifyGoogle: verifiedGoogleIdentity,
    viewerDist: resolveViewerDist,
    later: (what, work) => {
        work().catch((error: Error) => logger.error({ err: error }, `shared links: ${what} failed`));
    },
});
